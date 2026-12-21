// 文件夹与拖入文件共用导入流程。目录遍历和原生确认放在对话框队列，采集、限额检查与阅读继续工作。
#include "app.h"
#include "archives.h"
#include "dialogs.h"
#include <array>
#include <future>
#include <set>

namespace {
struct PathLess {
    bool operator()(const wstring& a, const wstring& b) const {
        return CompareStringOrdinal(a.c_str(), -1, b.c_str(), -1, TRUE) == CSTR_LESS_THAN;
    }
};

using Paths = std::set<wstring, PathLess>;

struct Search {
    HANDLE h;

    ~Search() {
        if (h != INVALID_HANDLE_VALUE)
            FindClose(h);
    }
};

// 按文件夹内路径稳定排序。不要进入联接点，以免形成循环或意外越出选中的目录。
template <class Report>
void collect(const fs::path& root, Paths& files, Json& skipped, const std::atomic<bool>& closing,
             Report&& report) {
    auto attrs = GetFileAttributesW(root.c_str());
    if (attrs == INVALID_FILE_ATTRIBUTES) {
        skipped.push_back(pathText(root));
        return;
    }
    if (!(attrs & FILE_ATTRIBUTE_DIRECTORY)) {
        files.insert(root.native());
        return;
    }
    std::vector<fs::path> dirs{root};
    while (!dirs.empty() && !closing) {
        auto dir = std::move(dirs.back());
        dirs.pop_back();
        WIN32_FIND_DATAW entry{};
        Search search{FindFirstFileExW((dir / L"*").c_str(), FindExInfoBasic, &entry, FindExSearchNameMatch,
                                       nullptr, FIND_FIRST_EX_LARGE_FETCH)};
        if (search.h == INVALID_HANDLE_VALUE) {
            if (GetLastError() != ERROR_FILE_NOT_FOUND)
                skipped.push_back(pathText(dir));
            continue;
        }
        do {
            if (closing)
                return;
            if (!wcscmp(entry.cFileName, L".") || !wcscmp(entry.cFileName, L".."))
                continue;
            report();
            auto path = dir / entry.cFileName;
            if (entry.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) {
                skipped.push_back(pathText(path));
            } else if (entry.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY)
                dirs.push_back(std::move(path));
            else
                files.insert(path.native());
        } while (FindNextFileW(search.h, &entry));
        if (GetLastError() != ERROR_NO_MORE_FILES)
            skipped.push_back(pathText(dir));
    }
}

// 仅取首块用于判断。常用扩展名的纯文本、滚动日志、带时间或日志级别的未知扩展名均可直接载入。
// 可疑文件由用户决定，不做硬性排除，确认前不交给引擎，也不写入项目元数据。
enum class Kind { log, other, unreadable };

Kind classify(const fs::path& path) {
    HANDLE h = CreateFileW(path.c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                           nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (h == INVALID_HANDLE_VALUE)
        return Kind::unreadable;
    std::array<char, 4096> buffer;
    DWORD n = 0;
    const bool ok = GetFileType(h) == FILE_TYPE_DISK &&
                    ReadFile(h, buffer.data(), DWORD(buffer.size()), &n, nullptr) != FALSE;
    CloseHandle(h);
    if (!ok)
        return Kind::unreadable;
    std::string_view sample(buffer.data(), n);
    if (sample.find('\0') != sample.npos || sample.starts_with("%PDF-") || sample.starts_with("PK\x03\x04") ||
        sample.starts_with("\x1f\x8b") || sample.starts_with("\x89PNG") || sample.starts_with("\xff\xd8\xff"))
        return Kind::other;
    size_t controls = 0;
    for (unsigned char c : sample)
        if (c < 32 && c != '\t' && c != '\n' && c != '\r' && c != 27 && ++controls > n / 32)
            return Kind::other;
    auto ext = path.extension().wstring();
    for (auto known : {L".log", L".trace", L".logcat", L".hilog", L".logs", L".err"})
        if (!_wcsicmp(ext.c_str(), known))
            return Kind::log;
    if (ext.size() > 1 && ext.find_first_not_of(L"0123456789", 1) == wstring::npos &&
        !_wcsicmp(path.stem().extension().c_str(), L".log"))
        return Kind::log;
    auto digits = [](char c) { return c >= '0' && c <= '9'; };
    for (size_t i = 0; i + 7 < sample.size(); ++i)
        if (sample[i + 2] == ':' && sample[i + 5] == ':' && digits(sample[i]) && digits(sample[i + 1]) &&
            digits(sample[i + 3]) && digits(sample[i + 4]) && digits(sample[i + 6]) && digits(sample[i + 7]))
            return Kind::log;
    for (auto level : {"[DEBUG]", "[INFO]", "[WARNING]", "[WARN]", "[ERROR]", "[FATAL]", "[TRACE]"})
        if (sample.find(level) != sample.npos)
            return Kind::log;
    if (sample.size() > 2 && sample[1] == '/' && std::string_view("VDIWEFA").find(sample[0]) != sample.npos &&
        sample.find(':') != sample.npos)
        return Kind::log;
    return Kind::other;
}

} // namespace

Json Workbench::askUser(Json options) {
    auto token = uuid();
    std::unique_lock lock(promptLock);
    if (closing)
        return object;
    auto answer = prompts[token].get_future();
    options["token"] = token;
    lock.unlock();
    send("question", options);
    return answer.get();
}

Json mergePaths(const Json& current, const Json& added) {
    Json result = array;
    Paths seen;
    for (auto* list : {&current, &added})
        for (const auto& item : *list)
            if (seen.insert(fs::path(wide(item.get_ref<const string&>())).lexically_normal().native()).second)
                result.push_back(item);
    return result;
}

void Workbench::selectImport(const string& id, Json paths) {
    const bool en = english;
    // 从控制队列取得最新设置和来源，无需在用户思考期间占用队列或持有引擎锁。
    auto snapshot = std::make_shared<std::packaged_task<Json()>>([this] {
        Json prefs = settings.handle("preferences", object);
        auto stats = engine ? engine->call("stats") : object;
        prefs["hdc"] = str(settings.data, "hdc");
        prefs["running"] = devices.running();
        prefs["occupied"] = !engine || devices.running() || !project.meta["files"].empty() ||
                            stats.value("total", uint64_t{}) != 0 || flag(stats, "scanning");
        return prefs;
    });
    auto complete = snapshot->get_future();
    control.post([snapshot] { (*snapshot)(); });
    auto context = complete.get();
    if (closing)
        return;
    auto choose = [&](const string& key, const wstring& details) {
        string policy = str(context, key.c_str(), "ask");
        if (policy != "ask")
            return policy;
        auto answer = askUser({{"kind", key}, {"details", utf8(details)}});
        auto value = str(answer, "value");
        if (value.empty())
            return string{};
        if (flag(answer, "remember"))
            control.post([this, key, choice = value, en] {
                try {
                    settings.handle("preferences", {{key, choice}});
                    send("import-notice", en ? "Choice saved. You can reset it in Preferences."
                                             : "已记住本次选择，可在偏好设置中重置。");
                } catch (const std::exception& e) {
                    send("import-notice", localize(en, e.what()));
                }
            });
        return value;
    };

    string action;
    if (flag(context, "occupied")) {
        auto details = flag(context, "running")
                           ? (en ? L"Appending stops capture and combines captured logs with the selected "
                                   L"files in time order."
                                 : L"追加将停止实时采集，已采集的日志会保留，并与所选文件按时间合并。")
                           : (en ? L"Appending keeps existing logs and orders files by their first timestamp."
                                 : L"追加会保留当前日志，并按各文件的起始时间合并显示。");
        action = choose("importPolicy", details);
        if (action.empty())
            return result(id, nullptr);
    }

    // 新项目接收原始路径，在自己的窗口完成遍历、格式确认和索引。
    if (action == "new") {
        control.post([this, id, paths = std::move(paths)] {
            if (closing)
                return;
            try {
                project.launch(paths);
                result(id, nullptr);
            } catch (const std::exception& e) {
                failure(id, e);
            }
        });
        return;
    }
    Paths found;
    size_t unknown = 0, unpacked = 0, pending = 0;
    Json skipped = array;
    string archive;
    // 遍历时总数未知，格式识别时按实际文件数推进。限频以免大量小文件挤占界面线程。
    ULONGLONG nextUpdate = GetTickCount64() + 100;
    size_t checked = 0;
    auto report = [&](bool checking = false, bool force = false) {
        const auto now = GetTickCount64();
        if (!force && now < nextUpdate)
            return;
        nextUpdate = now + 100;
        send("project-load", {{"loading", true},
                              {"shellScan", true},
                              {"found", found.size()},
                              {"archive", archive},
                              {"unpacked", unpacked + pending},
                              {"checked", checked},
                              {"checking", checking}});
    };
    report(false, true);
    for (const auto& item : paths) {
        if (closing)
            return;
        collect(fs::path(wide(item.get_ref<const string&>())).lexically_normal(), found, skipped, closing,
                report);
        report();
    }
    // 已同意一并加载时跳过文件样本读取。
    const bool trusted = str(context, "nonLogPolicy") == "include";
    Json selected = array, failed = array;
    // 外壳、拖入和应用内选择共用递归解包与非日志确认。
    archives::Batch batch{project.dir, closing,
                          [&](size_t count) {
                              pending = count;
                              report();
                          },
                          failed, en};
    Json tools = {{"hdc", context["hdc"]},
                  {"hilogTool", context["exportPaths"]["hilogTool"]},
                  {"language", en ? "en" : "zh-CN"}};
    batch.parse = [&](const fs::path& input, const fs::path& dict, const fs::path& out) {
        archive = "HiLog · " + pathText(input.filename());
        report(false, true);
        devices.call("parse-hilog",
                     {{"input", pathText(input)}, {"dict", pathText(dict)}, {"output", pathText(out)}}, tools,
                     &closing);
    };
    // 只在用户选中的集合中匹配，单独选文件时不扫描同目录的其他内容。
    std::map<fs::path, fs::path> dictionaries, pairs;
    for (const auto& path : found) {
        fs::path file(path);
        if (archives::dictionary(file)) {
            auto& best = dictionaries[file.parent_path()];
            if (best.filename() < file.filename())
                best = file;
        }
    }
    if (!dictionaries.empty())
        for (const auto& path : found) {
            fs::path file(path);
            auto it = dictionaries.find(file.parent_path());
            if (it != dictionaries.end() && archives::logName(file) && archives::binaryLog(file))
                pairs[file] = it->second;
        }
    for (const auto& [file, dict] : pairs)
        found.erase(dict.native());
    std::vector<wstring> expanded;
    for (auto it = found.begin(); it != found.end();) {
        if (!archives::supported(*it)) {
            ++it;
            continue;
        }
        if (closing)
            return;
        try {
            pending = 0;
            archive = pathText(fs::path(*it).filename());
            auto pair = pairs.find(*it);
            auto members = batch.extract(*it, pair == pairs.end() ? fs::path{} : pair->second);
            unpacked += members.size();
            expanded.insert(expanded.end(), members.begin(), members.end());
        } catch (const std::exception& error) {
            batch.fail("", batch.reason(error.what()));
        }
        it = found.erase(it);
    }
    pending = 0;
    archive.clear();
    found.insert(expanded.begin(), expanded.end());
    std::vector<std::pair<string, Kind>> candidates;
    wstring examples;
    if (!trusted)
        report(true, true);
    for (const auto& path : found) {
        if (closing)
            return;
        if (trusted) {
            selected.push_back(utf8(path));
            report();
            continue;
        }
        const auto kind = classify(path);
        ++checked;
        report(true);
        if (kind == Kind::unreadable) {
            failed.push_back(utf8(path));
            continue;
        }
        if (kind == Kind::other && ++unknown <= 5) {
            auto file = fs::path(path).filename().wstring();
            examples += L"\n• " + (file.size() > 72 ? file.substr(0, 69) + L"…" : file);
        }
        candidates.emplace_back(utf8(path), kind);
    }
    if (closing)
        return;
    if (!trusted)
        report(true, true);
    if (candidates.empty() && selected.empty() && failed.empty() && skipped.empty())
        throw std::runtime_error(en ? "No files found. Check the folder and read permissions."
                                    : "没有找到可读取的文件，请检查文件夹是否为空或缺少读取权限。");
    if (!skipped.empty())
        send("import-notice", en ? "Skipped unreadable files or links: " + std::to_string(skipped.size())
                                 : "已跳过 " + std::to_string(skipped.size()) + " 个不可读文件或链接。");

    bool includeOthers = false;
    if (unknown) {
        auto count = std::to_wstring(unknown);
        auto details = en ? count + L" files have an unrecognized format or may contain binary data."
                          : L"有 " + count + L" 个文件格式未知或可能含有二进制数据。";
        auto answer = choose("nonLogPolicy", details + examples + (unknown > 5 ? L"\n…" : L""));
        if (answer.empty()) {
            send("project-load", {{"scanEnded", true}});
            return result(id, nullptr);
        }
        includeOthers = answer == "include";
        // 沿用已保存的跳过策略时不会弹窗，即使所有文件都被跳过也要给出反馈。
        if (!includeOthers && str(context, "nonLogPolicy") == "skip") {
            auto n = std::to_string(unknown);
            send("import-notice",
                 en ? "Skipped " + n + " suspected non-log file(s). Change this in Preferences."
                    : "已按偏好设置跳过 " + n + " 个疑似非日志文件，可在偏好设置中更改。");
        }
    }
    // 只在跳过时解析归档清单，避免明细暴露无意义的缓存编号。
    Json names = object, origins = object;
    for (auto& [path, kind] : candidates)
        if (kind == Kind::log || includeOthers)
            selected.push_back(std::move(path));
        else {
            auto member = fs::path(wide(path)).parent_path();
            auto dir = member.parent_path();
            if (dir.parent_path() == project.dir && dir.filename().wstring().starts_with(L"archive-")) {
                auto key = pathText(dir);
                if (!names.contains(key)) {
                    names[key] = readJson(dir / "members.json");
                    origins[key] = pathText(archives::original(project.dir, wide(path)));
                }
                // 仅删除本批解出的跳过项，不触碰用户直接选中的原文件。
                if (std::find(batch.roots.begin(), batch.roots.end(), dir) != batch.roots.end()) {
                    std::error_code ec;
                    fs::remove(wide(path), ec);
                    fs::remove(member, ec);
                }
                path = origins[key].get<string>() + " › " +
                       str(names[key], pathText(member.filename()).c_str(), path);
            }
            skipped.push_back(std::move(path));
        }
    // 记录本次未送入引擎的项目。空导入也可查看原因，保留已有项目。
    send("project-load", {{"importPlan", true},
                          {"found", selected.size() + skipped.size() + failed.size()},
                          {"skipped", std::move(skipped)},
                          {"unpacked", unpacked},
                          {"append", action == "append"},
                          {"requested", selected.size()},
                          {"failed", failed}});
    if (selected.empty()) {
        send("project-load", {{"scanEnded", true}});
        if (!failed.empty())
            send("import-failures", failed);
        return result(id, nullptr);
    }

    batch.committed = true;
    control.post([this, id, action, failed = std::move(failed), selected = std::move(selected)]() mutable {
        if (closing)
            return;
        try {
            require(engine != nullptr, lastError);
            // 等待扫描时若用户开始了采集，也不能覆盖新到达的日志。
            if (action.empty() && (devices.running() || !project.meta["files"].empty() ||
                                   engine->call("stats").value("total", uint64_t{}) != 0))
                action = "append";
            result(id, openFiles(selected, action == "append", false, std::move(failed)));
        } catch (const std::exception& e) {
            send("project-load", {{"scanEnded", true}});
            failure(id, e);
        }
    });
}
