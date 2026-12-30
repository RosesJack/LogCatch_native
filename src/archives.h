// 按需从 Windows 系统目录加载解压组件。只读取普通文件，不让包内路径参与目录创建。
#pragma once
#include "rar-reader.h"
#include <functional>
#include <set>

namespace archives {
inline bool supported(const fs::path& path) {
    auto ext = path.extension().wstring();
    for (auto suffix :
         {L".zip", L".7z", L".rar", L".tar", L".gz", L".tgz", L".xz", L".bz2", L".zst", L".zstd"})
        if (!_wcsicmp(ext.c_str(), suffix))
            return true;
    return false;
}

// 只允许回到本项目已解压文件关联的最外层压缩包。
inline fs::path original(const fs::path& project, const fs::path& source) {
    auto root = source.parent_path().parent_path();
    if (root.parent_path() != project || !root.filename().wstring().starts_with(L"archive-"))
        return {};
    auto path = fs::path(wide(str(readJson(root / "origin.json"), "path")));
    return path.is_absolute() && supported(path) ? path : fs::path{};
}

struct ReaderApi {
    HMODULE module = LoadLibraryExW(L"archiveint.dll", nullptr, LOAD_LIBRARY_SEARCH_SYSTEM32);

    template <class T> T symbol(const char* name) {
        auto ptr = module ? GetProcAddress(module, name) : nullptr;
        if (!ptr)
            throw std::runtime_error("Windows archive reader unavailable");
        return reinterpret_cast<T>(ptr);
    }

    using Handle = void*;
    using Op = int (*)(Handle);
    Handle (*create)() = symbol<Handle (*)()>("archive_read_new");

    // 仅使用内置解码器，跳过需要启动外部工具的过滤器。
    void filters(Handle ar) {
        for (auto name : {"archive_read_support_filter_gzip", "archive_read_support_filter_xz",
                          "archive_read_support_filter_bzip2", "archive_read_support_filter_zstd"}) {
            if (auto proc = GetProcAddress(module, name))
                reinterpret_cast<Op>(proc)(ar);
        }
    }

    Op formats = symbol<Op>("archive_read_support_format_all");
    Op tar = symbol<Op>("archive_read_support_format_tar");
    Op raw = symbol<Op>("archive_read_support_format_raw");
    int (*format)(Handle) = symbol<decltype(format)>("archive_format");
    Op count = symbol<Op>("archive_filter_count");
    Op skip = symbol<Op>("archive_read_data_skip");
    const char* (*error)(Handle) = symbol<decltype(error)>("archive_error_string");
    Op release = symbol<Op>("archive_read_free");
    int (*open)(Handle, const wchar_t*, size_t) = symbol<decltype(open)>("archive_read_open_filename_w");
    int (*next)(Handle, Handle*) = symbol<decltype(next)>("archive_read_next_header");
    const wchar_t* (*name)(Handle) = symbol<decltype(name)>("archive_entry_pathname_w");
    int (*type)(Handle) = symbol<decltype(type)>("archive_entry_filetype");
    intptr_t (*read)(Handle, void*, size_t) = symbol<decltype(read)>("archive_read_data");
};

// 同一物理目录或同一归档层内的原始目录才允许配对。只接受 SDK 轮转命名。
inline bool dictionaryName(const fs::path& file) {
    auto name = file.filename().wstring();
    if (!name.starts_with(L"hilog_dict.") || !name.ends_with(L".zip"))
        return false;
    auto stamp = name.substr(11, name.size() - 15);
    if (stamp.size() != 8 && !(stamp.size() == 15 && stamp[8] == L'-'))
        return false;
    for (size_t i = 0; i < stamp.size(); ++i)
        if (i != 8 && (stamp[i] < L'0' || stamp[i] > L'9'))
            return false;
    return true;
}

inline bool logName(const fs::path& file) {
    auto name = file.filename().wstring();
    if (!name.ends_with(L".gz") || name.starts_with(L"kmsg"))
        return false;
    name.resize(name.size() - 3);
    auto dot = name.rfind(L'.');
    if (dot == wstring::npos)
        return false;
    auto tail = name.substr(dot + 1);
    if (tail.size() == 15 && tail[8] == L'-') {
        for (size_t i = 0; i < tail.size(); ++i)
            if (i != 8 && (tail[i] < L'0' || tail[i] > L'9'))
                return false;
        name.resize(dot);
        dot = name.rfind(L'.');
    } else if (!name.starts_with(L"hilog."))
        return false;
    return dot != wstring::npos && dot > 0 && name.size() == dot + 4 &&
           name.find_first_not_of(L"0123456789", dot + 1) == wstring::npos;
}

inline bool dictionary(const fs::path& path) {
    if (!dictionaryName(path))
        return false;
    char magic[4]{};
    std::ifstream(path, std::ios::binary).read(magic, 4);
    return std::string_view(magic, 4) == "PK\x03\x04";
}

// 只探测少量解压内容。普通明文 gzip 和 tar.gz 仍由通用解压器处理。
inline bool binaryLog(const fs::path& path) {
    static ReaderApi api;
    std::unique_ptr<void, ReaderApi::Op> ar(api.create(), api.release);
    if (!ar)
        return false;
    api.filters(ar.get());
    api.tar(ar.get());
    api.raw(ar.get());
    void* entry = nullptr;
    if (api.open(ar.get(), path.c_str(), 65536) != 0 || api.next(ar.get(), &entry) != 0 ||
        api.format(ar.get()) != 0x90000 || api.count(ar.get()) <= 1)
        return false;
    char data[4096];
    auto n = api.read(ar.get(), data, sizeof(data));
    if (n <= 0)
        return false;
    if (n >= 2 && ((unsigned char)data[0] == 255 || (unsigned char)data[0] == 254))
        return false;
    size_t controls = 0;
    for (intptr_t i = 0; i < n; ++i) {
        unsigned char c = data[i];
        if (!c)
            return true;
        if (c < 32 && c != 9 && c != 10 && c != 13 && c != 27)
            ++controls;
    }
    return controls > size_t(n) / 32;
}

// 同一次导入共享预算，包括中间嵌套包。分块写盘，避免把整个文件读进内存。
struct Batch {
    const fs::path project;
    const std::atomic<bool>& closing;
    std::function<void(size_t)> progress;
    Json& failures;
    bool english;
    string source;
    // Progress reports sample this name at most every 100 ms, never the file contents.
    string currentMember;

    // 失败只记录用于展示的原始路径，缓存编号不暴露给用户。
    void fail(const string& member, const string& reason) {
        failures.push_back(source + (member.empty() ? "" : " › " + member) + " — " + reason);
    }

    string reason(const string& error) const {
        if (error == "Dictionary limit")
            return english ? "RAR dictionary exceeds memory budget" : "RAR 解压字典超出内存预算";
        if (error.find("limit") != string::npos)
            return english ? "Extraction limit reached" : "超过解压限制";
        if (error.find("filename") != string::npos)
            return english ? "Invalid filename" : "文件名无效";
        if (error.find("cache") != string::npos)
            return english ? "Cannot write cache" : "无法写入缓存，请检查权限或磁盘空间";
        if (error.find("unavailable") != string::npos)
            return english ? "Archive component unavailable" : "系统解压组件不可用";
        return english ? "Damaged or unsupported archive" : "压缩包损坏或格式不支持";
    }

    uint64_t remaining = 8ull << 30;
    size_t entries = 0;
    std::vector<fs::path> roots;
    bool committed = false;
    // 仅作显示，包内路径绝不用于写盘。编号与解压目录一一对应。
    Json members = object;

    ~Batch() {
        if (!committed)
            for (const auto& dir : roots) {
                std::error_code ec;
                fs::remove_all(dir, ec);
            }
    }

    std::function<void(const fs::path&, const fs::path&, const fs::path&)> parse;

    // SDK 每次只接收一个已配对的文件。只将验证过的明文移入项目，失败不回退到二进制导入。
    void decode(const fs::path& file, const fs::path& dict, const fs::path& root, const string& display,
                std::vector<wstring>& output) {
        auto tmp = root / uuid();
        try {
            require(fs::create_directory(tmp), "Cannot create output folder");
            parse(file, dict, tmp);
            bool any = false;
            for (const auto& item : fs::recursive_directory_iterator(tmp)) {
                if (item.is_symlink() || !item.is_regular_file() || supported(item.path()))
                    continue;
                char sample[4096];
                std::ifstream in(item.path(), std::ios::binary);
                in.read(sample, sizeof(sample));
                if (!in.gcount() || std::memchr(sample, 0, in.gcount()))
                    continue;
                in.close();
                auto size = item.file_size();
                require(size <= remaining && ++entries <= 50000, "HiLog output limit");
                auto key = std::to_string(entries);
                auto target = root / key / (file.stem().wstring() + L".log");
                fs::create_directory(target.parent_path());
                fs::rename(item.path(), target);
                remaining -= size;
                members[key] = display;
                output.push_back(target.native());
                any = true;
            }
            require(any, english ? "No decoded text. Check SDK and dictionary."
                                 : "未解析出明文，请核对 SDK 和字典。");
        } catch (const std::exception& e) {
            fail(display, "HiLog · " + string(e.what()));
        }
        std::error_code ec;
        fs::remove_all(tmp, ec);
    }

    void unpack(const fs::path& file, const fs::path& root, unsigned depth, std::vector<wstring>& output,
                const string& prefix = {}) {
        static ReaderApi api;
        require(depth <= 8 && remaining && entries < 50000, "Archive limit exceeded");
        std::unique_ptr<void, ReaderApi::Op> reader(api.create(), api.release);
        auto ar = reader.get();
        require(ar != nullptr, "Archive unavailable");
        api.filters(ar);

        auto ext = file.extension().wstring();
        const bool stream = !_wcsicmp(ext.c_str(), L".gz") || !_wcsicmp(ext.c_str(), L".xz") ||
                            !_wcsicmp(ext.c_str(), L".bz2") || !_wcsicmp(ext.c_str(), L".zst") ||
                            !_wcsicmp(ext.c_str(), L".zstd");
        // 通用格式探测会将单词行误认成 mtree。压缩流只识别 TAR 和原始数据。
        if (stream) {
            api.tar(ar);
            api.raw(ar);
        } else
            api.formats(ar);
        // 未标记 UTF-8 的旧 ZIP 通常按本机代码页保存文件名，显式 UTF-8 标记仍优先。
        if (!_wcsicmp(ext.c_str(), L".zip") && GetACP() != CP_UTF8) {
            using Option = int (*)(void*, const char*, const char*, const char*);
            auto option = GetProcAddress(api.module, "archive_read_set_format_option");
            auto charset = "CP" + std::to_string(GetACP());
            if (option)
                reinterpret_cast<Option>(option)(ar, "zip", "hdrcharset", charset.c_str());
        }
        // RAR5 large dictionaries can desynchronize the Windows reader. Detect nested
        // members by signature too, and never retry damaged RAR data as another format.
        char magic[7]{};
        std::ifstream(file, std::ios::binary).read(magic, sizeof magic);
        const bool rar = !memcmp(magic, "Rar!\x1a\x07", 6) && (magic[6] == 0 || magic[6] == 1);
        RarReader rr;
        if (rar) rr.open(file, root);
        else require(api.open(ar, file.c_str(), 65536) == 0, "Cannot open archive");

        struct Candidate {
            fs::path file, original;
            string display;
        };

        std::vector<Candidate> pending;
        void* entry = nullptr;
        auto buffer = std::make_unique<char[]>(131072);
        // libarchive 的 WARN 仍可带有效条目，RETRY 允许重新读取。限制重试以免坏包死循环。
        constexpr int warning = -20, retry = -10;
        for (;;) {
            entry = nullptr;
            int status = rar ? rr.next() : api.next(ar, &entry);
            for (int attempt = 0; status == retry && attempt < 3 && !closing; ++attempt)
                status = api.next(ar, &entry);
            if (status == 1)
                break;
            // 目录头损坏后无法安全定位下一项，仅终止这一层，保留已完成成员。
            if (closing)
                return;
            if ((status != 0 && status != warning) || (!rar && !entry) || ++entries > 50000) {
                fail(prefix.empty() ? "" : prefix.substr(0, prefix.rfind(" › ")),
                     reason(entries > 50000 ? "limit" : "Invalid archive"));
                break;
            }
            if (status == warning && !api.name(entry)) {
                fail(prefix + "#" + std::to_string(entries), reason("Invalid filename"));
                continue;
            }
            if (!rar && api.type(entry) != 0100000)
                continue;
            auto raw = rar ? rr.header.FileNameW : api.name(entry);
            auto display = prefix + (raw ? utf8(raw) : "#" + std::to_string(entries));
            auto dir = root / std::to_wstring(entries);
            bool created = false, consumed = false;
            try {
                require(raw != nullptr, "Invalid archive filename");
                auto leaf = fs::path(raw).filename().wstring();
                if (!rar && stream && api.format(ar) == 0x90000) { // ARCHIVE_FORMAT_RAW
                    require(api.count(ar) > 1, "Invalid compressed stream");
                    leaf = file.stem().wstring();
                    display = prefix + utf8(leaf);
                }
                // 每个成员独立编号，避免同名覆盖、设备名、备用数据流和目录穿越。
                require(!leaf.empty() && leaf.find_first_of(L"\\/:*?\"<>|") == wstring::npos &&
                            leaf.back() != L'.' && leaf.back() != L' ',
                        "Invalid filename");
                created = fs::create_directory(dir);
                require(created, "Cannot create archive cache");
                currentMember = utf8(leaf);
                auto target = dir / leaf;
                HANDLE handle = CreateFileW(target.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_NEW,
                                            FILE_ATTRIBUTE_NORMAL, nullptr);
                require(handle != INVALID_HANDLE_VALUE, "Cannot cache file");
                std::unique_ptr<void, decltype(&CloseHandle)> writer(handle, CloseHandle);
                require(GetFileType(handle) == FILE_TYPE_DISK, "Invalid filename");
                if (rar) {
                    uint64_t left = (uint64_t(rr.header.UnpSizeHigh) << 32) | rr.header.UnpSize;
                    require(left <= remaining, "Archive size limit");
                    rr.sink = [&](void* data, DWORD n) {
                        DWORD written{};
                        if (closing || n > left || !WriteFile(handle, data, n, &written, nullptr) || written != n)
                            return false;
                        remaining -= n;
                        left -= n;
                        progress(output.size());
                        return true;
                    };
                    consumed = true;
                    int result = rr.process(rr.archive, RAR_TEST, nullptr, nullptr);
                    rr.sink = {};
                    require(result != ERAR_LARGE_DICT && result != ERAR_USER_LIMIT, "Dictionary limit");
                    require(!result && !left, "RAR read error");
                } else for (;;) {
                    auto n = api.read(ar, buffer.get(), 131072);
                    if (!n)
                        break;
                    require(!closing && n > 0, "Archive read error");
                    require(uint64_t(n) <= remaining, "Archive size limit");
                    remaining -= n;
                    DWORD written = 0;
                    require(WriteFile(handle, buffer.get(), DWORD(n), &written, nullptr) &&
                                written == DWORD(n),
                            "Cannot write archive cache");
                    progress(output.size());
                }
                writer.reset();
                consumed = true;
                if (parse && (logName(target) || dictionaryName(target))) {
                    pending.push_back({target, fs::path(raw), display});
                } else if (supported(target)) {
                    unpack(target, root, depth + 1, output, display + " › ");
                    std::error_code ec;
                    fs::remove(target, ec);
                    fs::remove(dir, ec);
                } else {
                    members[std::to_string(entries)] = display;
                    output.push_back(target.native());
                    progress(output.size());
                }
            } catch (const std::exception& error) {
                std::error_code ec;
                if (created)
                    fs::remove_all(dir, ec);
                if (closing)
                    return;
                string detail = rar ? ((rr.header.Flags & RHDF_ENCRYPTED) ? "encrypted" : "") : api.error(ar) ? api.error(ar) : "";
                auto why = reason(error.what());
                if (detail.find("assphrase") != string::npos || detail.find("ncrypt") != string::npos)
                    why = english ? "Password protected" : "文件已加密，需要密码";
                fail(display, why);
                // 内层压缩包失败时外层已读完该成员，不能再跳一次。
                if (!consumed && (rar ? rr.process(rr.archive, RAR_SKIP, nullptr, nullptr) != 0 : api.skip(ar) < warning)) {
                    fail(prefix.empty() ? "" : prefix.substr(0, prefix.rfind(" › ")),
                         english ? "Cannot continue reading remaining entries" : "无法继续读取剩余条目");
                    break;
                }
            }
        }
        // 归档条目无顺序保证。先收齐候选，再按本层的原始父目录配对，禁止跨包匹配。
        std::map<fs::path, fs::path> dictionaries;
        std::set<fs::path> paired;
        for (const auto& item : pending) {
            auto parent = item.original.parent_path();
            if (dictionary(item.file) && item.file.filename() > dictionaries[parent].filename())
                dictionaries[parent] = item.file;
        }
        for (const auto& item : pending) {
            auto it = dictionaries.find(item.original.parent_path());
            if (it != dictionaries.end() && logName(item.file) && binaryLog(item.file))
                paired.insert(item.file);
        }
        std::set<fs::path> used;
        for (const auto& item : pending) {
            if (closing)
                return;
            if (paired.contains(item.file)) {
                auto dict = dictionaries.at(item.original.parent_path());
                used.insert(dict);
                decode(item.file, dict, root, item.display, output);
            }
        }
        for (const auto& item : pending) {
            if (closing)
                return;
            if (!paired.contains(item.file) && !used.contains(item.file)) {
                try {
                    unpack(item.file, root, depth + 1, output, item.display + " › ");
                } catch (const std::exception& ex) {
                    fail(item.display, reason(ex.what()));
                }
            }
            std::error_code ec;
            fs::remove(item.file, ec);
            fs::remove(item.file.parent_path(), ec);
        }
    }

    std::vector<wstring> extract(const fs::path& file, const fs::path& dict = {}) {
        source = pathText(file);
        auto root = project / ("archive-" + uuid());
        require(fs::create_directory(root), "Cannot create archive cache");
        roots.push_back(root);
        try {
            writeJson(root / "origin.json", {{"path", pathText(fs::absolute(file))}});
            std::vector<wstring> output;
            members.clear();
            if (dict.empty())
                unpack(file, root, 1, output);
            else
                decode(file, dict, root, "", output);
            if (output.empty()) {
                fs::remove_all(root);
                return output;
            }
            writeJson(root / "members.json", members);
            return output;
        } catch (...) {
            std::error_code ec;
            fs::remove_all(root, ec);
            throw;
        }
    }
};
} // namespace archives
