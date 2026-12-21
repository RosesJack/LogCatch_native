// 按需从 Windows 系统目录加载解压组件。只读取普通文件，不让包内路径参与目录创建。
#pragma once
#include "common.h"
#include <functional>

namespace archives {
inline bool supported(const fs::path& path) {
    auto ext = path.extension().wstring();
    for (auto suffix : {L".zip", L".7z", L".rar", L".tar", L".gz", L".tgz", L".xz", L".bz2", L".zst"})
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

// 同一次导入共享预算，包括中间嵌套包。分块写盘，避免把整个文件读进内存。
struct Batch {
    const fs::path project;
    const std::atomic<bool>& closing;
    std::function<void(size_t)> progress;
    Json& failures;
    bool english;
    string source;

    // 失败只记录用于展示的原始路径，缓存编号不暴露给用户。
    void fail(const string& member, const string& reason) {
        failures.push_back(source + (member.empty() ? "" : " › " + member) + " — " + reason);
    }

    string reason(const string& error) const {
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

    void unpack(const fs::path& file, const fs::path& root, unsigned depth, std::vector<wstring>& output,
                const string& prefix = {}) {
        static ReaderApi api;
        require(depth <= 8 && remaining && entries < 50000, "Archive limit exceeded");
        std::unique_ptr<void, ReaderApi::Op> reader(api.create(), api.release);
        auto ar = reader.get();
        require(ar != nullptr, "Archive unavailable");
        api.filters(ar);
        api.formats(ar);
        auto ext = file.extension().wstring();
        // 未标记 UTF-8 的旧 ZIP 通常按本机代码页保存文件名，显式 UTF-8 标记仍优先。
        if (!_wcsicmp(ext.c_str(), L".zip") && GetACP() != CP_UTF8) {
            using Option = int (*)(void*, const char*, const char*, const char*);
            auto option = GetProcAddress(api.module, "archive_read_set_format_option");
            auto charset = "CP" + std::to_string(GetACP());
            if (option)
                reinterpret_cast<Option>(option)(ar, "zip", "hdrcharset", charset.c_str());
        }
        const bool stream = !_wcsicmp(ext.c_str(), L".gz") || !_wcsicmp(ext.c_str(), L".xz") ||
                            !_wcsicmp(ext.c_str(), L".bz2") || !_wcsicmp(ext.c_str(), L".zst");
        if (stream)
            api.raw(ar);
        require(api.open(ar, file.c_str(), 65536) == 0, "Cannot open archive");
        void* entry = nullptr;
        auto buffer = std::make_unique<char[]>(131072);
        for (;;) {
            int status = api.next(ar, &entry);
            if (status == 1)
                break;
            // 目录头损坏后无法安全定位下一项，仅终止这一层，保留已完成成员。
            if (closing)
                return;
            if (status != 0 || ++entries > 50000) {
                fail(prefix.empty() ? "" : prefix.substr(0, prefix.rfind(" › ")),
                     reason(status ? "Invalid archive" : "limit"));
                return;
            }
            if (api.type(entry) != 0100000)
                continue;
            auto raw = api.name(entry);
            auto display = prefix + (raw ? utf8(raw) : "#" + std::to_string(entries));
            auto dir = root / std::to_wstring(entries);
            bool created = false, consumed = false;
            try {
                require(raw != nullptr, "Invalid archive filename");
                auto leaf = fs::path(raw).filename().wstring();
                if (stream && api.format(ar) == 0x90000) { // ARCHIVE_FORMAT_RAW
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
                auto target = dir / leaf;
                HANDLE handle = CreateFileW(target.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_NEW,
                                            FILE_ATTRIBUTE_NORMAL, nullptr);
                require(handle != INVALID_HANDLE_VALUE, "Cannot cache file");
                std::unique_ptr<void, decltype(&CloseHandle)> writer(handle, CloseHandle);
                require(GetFileType(handle) == FILE_TYPE_DISK, "Invalid filename");
                for (;;) {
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
                if (supported(target)) {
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
                string detail = api.error(ar) ? api.error(ar) : "";
                auto why = reason(error.what());
                if (detail.find("assphrase") != string::npos || detail.find("ncrypt") != string::npos)
                    why = english ? "Password protected" : "文件已加密，需要密码";
                fail(display, why);
                // 内层压缩包失败时外层已读完该成员，不能再跳一次。
                if (!consumed && api.skip(ar) < 0) {
                    fail(prefix.empty() ? "" : prefix.substr(0, prefix.rfind(" › ")),
                         english ? "Cannot continue reading remaining entries" : "无法继续读取剩余条目");
                    return;
                }
            }
        }
    }

    std::vector<wstring> extract(const fs::path& file) {
        source = pathText(file);
        auto root = project / ("archive-" + uuid());
        require(fs::create_directory(root), "Cannot create archive cache");
        roots.push_back(root);
        try {
            writeJson(root / "origin.json", {{"path", pathText(fs::absolute(file))}});
            std::vector<wstring> output;
            members.clear();
            unpack(file, root, 1, output);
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
