// 管理项目目录的独占访问、窗口恢复、跨进程打开请求和缓存清理。
#include "project.h"
#include "engine.h"
#include <shellapi.h>
#include <set>

namespace {
bool valid(const string& id) {
    return id.size() == 36 && id.find_first_not_of("0123456789ABCDEFabcdef-") == string::npos;
}

// 以零共享模式持有锁文件，进程退出后系统自动关闭句柄。不能仅靠文件是否存在判断占用。
HANDLE acquire(const fs::path& dir) {
    return CreateFileW((dir / L"session.lock").c_str(), GENERIC_WRITE | DELETE, 0, nullptr, OPEN_ALWAYS,
                       FILE_ATTRIBUTE_TEMPORARY | FILE_FLAG_DELETE_ON_CLOSE, nullptr);
}

bool active(const fs::path& dir) {
    auto file = dir / L"session.lock";
    HANDLE handle = CreateFileW(file.c_str(), GENERIC_READ, 0, nullptr, OPEN_EXISTING, 0, nullptr);
    if (handle == INVALID_HANDLE_VALUE)
        return GetLastError() != ERROR_FILE_NOT_FOUND;
    CloseHandle(handle);
    return false;
}

uint64_t diskUsage(const fs::path& dir, Json* breakdown = nullptr) {
    uint64_t bytes = 0;
    WIN32_FIND_DATAW entry;
    HANDLE search =
        FindFirstFileExW((dir / L"*").c_str(), FindExInfoBasic, &entry, FindExSearchNameMatch, nullptr, 0);
    if (search == INVALID_HANDLE_VALUE)
        return 0;
    do {
        if (entry.dwFileAttributes & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT))
            continue;
        if (!wcscmp(entry.cFileName, L"session.lock"))
            continue;
        uint64_t size = (uint64_t(entry.nFileSizeHigh) << 32) | entry.nFileSizeLow;
        // 稀疏文件逻辑长度包含已回收的历史区间。
        if (entry.dwFileAttributes & FILE_ATTRIBUTE_SPARSE_FILE) {
            DWORD high = 0;
            DWORD low = GetCompressedFileSizeW((dir / entry.cFileName).c_str(), &high);
            if (low != INVALID_FILE_SIZE || GetLastError() == NO_ERROR)
                size = (uint64_t(high) << 32) | low;
        }
        bytes += size;
        if (breakdown)
            breakdown->push_back({{"name", utf8(entry.cFileName)}, {"bytes", size}});
    } while (FindNextFileW(search, &entry));
    FindClose(search);
    return bytes;
}

// 同卷重命名后交给同一队列。只回收专用目录下带前缀的 UUID，不遍历联接点。
Queue& recycler() {
    static Queue worker;
    return worker;
}
fs::path trashRoot(const fs::path& cache) {
    auto path = cache / L".logcatch-trash";
    fs::create_directory(path);
    auto flags = GetFileAttributesW(path.c_str());
    require(flags != INVALID_FILE_ATTRIBUTES && !(flags & FILE_ATTRIBUTE_REPARSE_POINT), "text0259");
    return path;
}
void discard(const fs::path& p) {
    auto name = pathText(p.filename());
    if (!name.starts_with("gc-") || !valid(name.substr(3))) return;
    std::error_code ec;
    fs::remove_all(p, ec);
}
void retire(const fs::path& p) {
    if (!fs::exists(p)) return;
    auto destination = trashRoot(p.parent_path().parent_path()) / wide("gc-" + uuid());
    fs::rename(p, destination);
    recycler().post([destination]{discard(destination);});
}
void retireFiles(const fs::path& dir) {
    for (auto name : {L"logs.bin", L"lines.idx", L"hits.idx", L"annotations.json"}) {
        retire(dir/name);
        retire(dir/(wstring(name)+L".part"));
    }
    retire(dir/L"notifications.json");
}
// 仅处理由本程序生成的项目子目录，不跟随链接或联接点。
bool archiveDirectory(const fs::path& path) {
    auto name = pathText(path.filename());
    if (!name.starts_with("archive-") || !valid(name.substr(8)))
        return false;
    auto attrs = GetFileAttributesW(path.c_str());
    return attrs != INVALID_FILE_ATTRIBUTES && (attrs & FILE_ATTRIBUTE_DIRECTORY) &&
           !(attrs & FILE_ATTRIBUTE_REPARSE_POINT) && fs::is_regular_file(path / "origin.json");
}

// 在持有项目锁且尚未开始导入时回收异常退出留下的未引用目录。
void recoverArchives(const fs::path& project, const Json& files) {
    std::set<fs::path> used;
    for (const auto& file : files) {
        if (!file.is_string())
            return;
        auto parent = fs::path(wide(file.get_ref<const string&>())).parent_path();
        if (parent.parent_path().parent_path() == project)
            used.insert(parent.parent_path());
    }
    for (const auto& item : fs::directory_iterator(project)) {
        if (!used.contains(item.path()) && archiveDirectory(item.path())) {
            try { retire(item.path()); } catch (const std::exception&) {}
        }
    }
}

// 仅打开管理页时统计解压文件，避免主窗口定时轮询遍历成员。
uint64_t archiveUsage(const fs::path& project) {
    uint64_t total = 0;
    for (const auto& item : fs::directory_iterator(project)) {
        if (!archiveDirectory(item.path()))
            continue;
        total += diskUsage(item.path());
        for (const auto& child : fs::directory_iterator(item.path())) {
            auto attrs = GetFileAttributesW(child.path().c_str());
            if ((attrs & FILE_ATTRIBUTE_DIRECTORY) && !(attrs & FILE_ATTRIBUTE_REPARSE_POINT))
                total += diskUsage(child.path());
        }
    }
    return total;
}
} // namespace

fs::path Project::directory(const string& key) const {
    require(valid(key), "text0255");
    fs::path p = cache / key;
    auto attrs = GetFileAttributesW(p.c_str());
    require(attrs != INVALID_FILE_ATTRIBUTES && (attrs & FILE_ATTRIBUTE_DIRECTORY) &&
                !(attrs & FILE_ATTRIBUTE_REPARSE_POINT),
            "text0256");
    return p;
}

// 恢复项目时先取得独占权，读取失败就释放锁，避免无效项目阻塞其他窗口。
bool Project::claim(const string& key) {
    if (!valid(key))
        return false;
    fs::path p;
    try {
        p = directory(key);
    } catch (...) {
        return false;
    }
    auto h = acquire(p);
    if (h == INVALID_HANDLE_VALUE)
        return false;
    auto info = readJson(p / "project.json");
    if (str(info, "id") != key || flag(info, "cleared") || !info["files"].is_array()) {
        CloseHandle(h);
        return false;
    }
    lock = h;
    dir = p;
    id = key;
    meta = std::move(info);
    try {
        // 未勾选的压缩包成员仍属于项目，重启时保留对应缓存。
        auto retained = meta.at("files");
        if (meta.contains("inactiveFiles"))
            for (const auto& file : meta.at("inactiveFiles"))
                retained.push_back(file);
        recoverArchives(dir, retained);
    } catch (const std::exception&) { /* 清理失败不能阻止项目恢复。 */
    }
    return true;
}

Project::Project(const Launch& args) : root(args.root) {
    // 缓存目录按窗口固定，路径变更仅影响之后打开的项目。
    cache = wide(str(readJson(root / "cache-location.json"), "path"));
    // 从旧窗口的管理列表打开时，仍使用该列表所属的目录。
    if (!args.reopen.empty() && args.reopenCache.is_absolute())
        cache = args.reopenCache;
    if (!cache.is_absolute())
        cache = root / "projects";
    fs::create_directories(cache);
    recycler().post([path=cache]{
        auto trash = path / L".logcatch-trash";
        if (fs::exists(trash))
            for (const auto& item : fs::directory_iterator(trashRoot(path))) discard(item.path());
    });
    if (!args.reopen.empty())
        require(claim(args.reopen), "text0232");
    else if (!args.fresh && args.paths.empty()) {
        auto previous = str(readJson(root / "last-project.json"), "id");
        if (!claim(previous) && previous.empty()) {
            for (const auto& row : list(true))
                if (!flag(row, "active") && claim(str(row, "id")))
                    break;
        }
    }
    if (id.empty()) {
        id = uuid();
        dir = cache / id;
        require(fs::create_directory(dir), "text0232");
        lock = acquire(dir);
        require(lock != INVALID_HANDLE_VALUE, "text0254");
        meta = {{"id", id}, {"createdAt", isoTime()}, {"source", "LogCatch"}, {"files", array}};
    }
    meta["pid"] = GetCurrentProcessId();
    meta["window"] = 0;
    if (args.approved && !args.paths.empty())
        meta["files"] = args.paths;
    save();
}

// 清空过的项目不再登记为上次项目，否则下次启动可能恢复到空目录。
Project::~Project() {
    bool cleared = flag(meta, "cleared");
    try {
        meta["pid"] = nullptr;
        meta["window"] = 0;
        save();
        if (!cleared)
            writeJson(root / "last-project.json", {{"id", id}, {"closedAt", isoTime()}});
        else
            DeleteFileW((dir / "project.json").c_str());
    } catch (...) {
    }
    CloseHandle(lock);
    if (cleared)
        RemoveDirectoryW(dir.c_str());
}

void Project::save() {
    writeJson(dir / "project.json", meta);
}

void Project::ready(HWND hwnd) {
    meta["window"] = reinterpret_cast<uintptr_t>(hwnd);
    meta["readyAt"] = isoTime();
    save();
}

string Project::title() const {
    const auto& paths = meta.at("files");
    // 自定义名称也适用于尚未导入文件的设备项目。
    auto name = str(readJson(root / "project-names.json"), id.c_str());
    if (!name.empty())
        return name;
    // 未命名项目沿用项目列表的文件名，避免暴露整个磁盘路径。
    for (size_t i = 0; i < std::min<size_t>(2, paths.size()); ++i) {
        if (!paths[i].is_string())
            continue;
        if (!name.empty())
            name += ", ";
        name += pathText(fs::path(wide(paths[i].get_ref<const string&>())).filename());
    }
    if (paths.size() > 2)
        name += " +" + std::to_string(paths.size() - 2);
    return name;
}

void Project::rename(const string& key, const string& name) {
    auto info = readJson(directory(key) / "project.json");
    require(str(info, "id") == key && (key == id || !flag(info, "cleared")), "text0232");
    {
        SettingsLock guard;
        auto file = root / "project-names.json";
        auto names = readJson(file);
        names[key] = name;
        writeJson(file, names);
    }
    // 清理后主动命名表示用户要保留这个空项目。
    if (key == id && flag(meta, "cleared")) {
        meta["cleared"] = false;
        save();
    }
    if (key != id)
        if (auto target = visible(key))
            PostMessageW(target, projectNameMessage, 0, 0);
}

void Project::launch(const Json& paths, const Json& capture) const {
    wstring args = L"--new-project --user-data-dir=\"" + root.wstring() + L"\"";
    fs::path manifest;
    if (!paths.empty() || !capture.empty()) {
        // 与资源管理器复用同一份清单协议，避免大量路径超出 Windows 命令行长度。
        manifest = fs::temp_directory_path() / (L"logcatch-native-files-" + wide(uuid()) + L".json");
        writeJson(manifest, capture.empty() ? paths : Json{{"capture", capture}});
        // 只有采集参数已经确认。原始文件或目录清单必须走标准导入流程。
        if (!capture.empty())
            args += L" --approved-files";
        args += L" --files-list=\"" + manifest.wstring() + L"\"";
    }
    if (INT_PTR(ShellExecuteW(nullptr, L"open", executable().c_str(), args.c_str(), nullptr,
                              SW_SHOWNORMAL)) <= 32) {
        if (!manifest.empty())
            DeleteFileW(manifest.c_str());
        throw std::runtime_error("text0233");
    }
}

uint64_t Project::bytes() const {
    return diskUsage(dir);
}

Json Project::list(bool quick, bool sizesOnly) const {
    auto names = readJson(root / "project-names.json");
    auto result = array;
    for (const auto& folder : fs::directory_iterator(cache)) {
        auto key = pathText(folder.path().filename());
        if (!valid(key))
            continue;
        try {
            auto p = directory(key);
            auto info = sizesOnly ? Json{{"id", key}, {"files", array}} : readJson(p / "project.json");
            if (str(info, "id") != key || !info["files"].is_array() || flag(info, "cleared"))
                continue;
            if (!sizesOnly) {
                info["name"] = names.value(key, "");
                info["current"] = id == key;
                info["active"] = key == id || active(p);
            }
            info["breakdown"] = array;
            // 首屏与启动恢复只读取项目元数据，空间统计稍后按 ID 合并。
            if (quick) {
                info.erase("query");
                info.erase("inactiveFiles");
                result.push_back(std::move(info));
                continue;
            }
            uint64_t archiveBytes = 0;
            try {
                archiveBytes = archiveUsage(p);
            } catch (const fs::filesystem_error&) {
            }
            info["archiveBytes"] = archiveBytes;
            info["bytes"] = diskUsage(p, &info["breakdown"]) + archiveBytes;
            info.erase("query");
            result.push_back(std::move(info));
        } catch (...) {
        }
    }
    if (sizesOnly)
        return result;
    std::sort(result.begin(), result.end(),
              [](const Json& a, const Json& b) { return a.at("createdAt") > b.at("createdAt"); });
    return result;
}

HWND Project::visible(const string& key) const {
    auto info = readJson(directory(key) / "project.json");
    HWND hwnd = reinterpret_cast<HWND>(info.value("window", uintptr_t{}));
    DWORD pid = 0;
    wchar_t cls[64] = {};
    if (!hwnd || !IsWindowVisible(hwnd) || !GetWindowThreadProcessId(hwnd, &pid) || info["pid"] != pid ||
        !GetClassNameW(hwnd, cls, 64) || wcscmp(cls, windowClass))
        return nullptr;
    return hwnd;
}

Json Project::open(const string& key) {
    auto path = directory(key);
    require(str(readJson(path / "project.json"), "id") == key, "text0232");
    if (key == id)
        return {{"state", "current"}};
    if (!active(path)) {
        wstring args = L"--open-project=" + wide(key) + L" --user-data-dir=\"" + root.wstring() + L"\"";
        args += L" --reopen-cache=\"" + cache.wstring() + L"\"";
        require(INT_PTR(ShellExecuteW(nullptr, L"open", executable().c_str(), args.c_str(), nullptr,
                                      SW_SHOWNORMAL)) > 32,
                "text0233");
    }
    string token = uuid();
    requests[token] = {key, GetTickCount64()};
    return {{"state", "opening"}, {"requestId", token}};
}

// 新窗口启动和界面就绪是两个阶段。调用方用令牌轮询，避免阻塞当前窗口。
Json Project::poll(const string& token) {
    auto it = requests.find(token);
    require(it != requests.end(), "text0234");
    if (auto hwnd = visible(it->second.first)) {
        DWORD pid = 0;
        GetWindowThreadProcessId(hwnd, &pid);
        AllowSetForegroundWindow(pid);
        DWORD_PTR success = 0;
        if (SendMessageTimeoutW(hwnd, activateMessage, 0, 0, SMTO_ABORTIFHUNG, 300, &success) && success) {
            requests.erase(it);
            return {{"state", "ready"}};
        }
    }
    if (GetTickCount64() - it->second.second <= 15000)
        return {{"state", "opening"}};
    requests.erase(it);
    throw std::runtime_error("text0236");
}

// 清理项目时只删除本应用创建并带有来源记录的解压目录，保留外部原包。
static void clearArchives(const fs::path& dir) {
    for (const auto& item : fs::directory_iterator(dir)) {
        if (archiveDirectory(item.path()))
            retire(item.path());
    }
}

void Project::erase(const string& key) {
    auto p = directory(key);
    if (key == id) {

        clearArchives(dir);
        retireFiles(dir);
        meta["cleared"] = true;
        meta["captureElapsed"] = 0;
        meta["files"] = array;
        meta.erase("pausedFilters");
        meta.erase("processNames");
        meta.erase("inactiveFiles");
        meta.erase("includeLive");
        meta.erase("query");
        save();
        return;
    }
    HANDLE handle = acquire(p);
    require(handle != INVALID_HANDLE_VALUE, "text0260");
    try {
        require(str(readJson(p / "project.json"), "id") == key, "text0259");

        clearArchives(p);
        retireFiles(p);
        require(DeleteFileW((p / "project.json").c_str()), "text0259");
    } catch (...) {
        CloseHandle(handle);
        throw;
    }
    CloseHandle(handle);
    RemoveDirectoryW(p.c_str());
}
