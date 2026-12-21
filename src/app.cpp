// 工作台业务入口。在一个窗口内协调项目、采集会话、日志引擎与偏好设置。
#include "app.h"
#include "archives.h"
#include "dialogs.h"
#include <psapi.h>
#include <shellapi.h>

Json Workbench::bootstrap(bool loading) {
    auto& s = settings.data;
    return {{"language", s["language"]},
            {"theme", s["theme"]},
            {"loadingFiles", loading},
            {"projectName", project.title()}};
}

void Workbench::updateTitle() {
    output({{"projectName", project.title()}});
}

Workbench::Workbench(HWND hwnd, const Launch& args, std::function<void(Json)> output)
    : hwnd(hwnd), output(std::move(output)), send([this](string event, Json value) {
          if (closing)
              return;
          bool changed = event == "query-state";
          this->output({{"event", std::move(event)}, {"value", std::move(value)}});
          if (changed)
              this->output({{"event", "changed"}});
      }),
      project(args), settings(args.root), english(settings.data["language"] == "en"),
      devices(send, [this](std::vector<string> lines) { engine->ingest(std::move(lines)); }),
      updates(args.root, hwnd, send) {
    updates.confirm = [this](const string& details) {
        return str(askUser({{"kind", "update"}, {"details", details}}), "value") == "yes";
    };
    if (!args.approved)
        externalPaths = args.paths;
    devices.language(english);
    settings.data.update(normalizeQuery(project.meta.value("query", object)));
    settings.data["pausedFilters"] = project.meta.value("pausedFilters", object);
    settings.data["processNames"] = project.meta.value("processNames", object);
    // 资源管理器入口在窗口首帧就显示加载状态，文件枚举仍在 ui-ready 之后执行。
    boot = bootstrap(!externalPaths.empty() || !project.meta["files"].empty());
    boot["shellScan"] = !externalPaths.empty();
    boot["capture"] = args.capture;
    control.post([this] {
        try {
            initEngine();
        } catch (const std::exception& e) {
            lastError = localize(english, e.what());
        }
    });
}

// 按依赖顺序关闭。先阻止新任务，再停止向引擎写入日志，等查找和导出都退出后才能释放引擎。
Workbench::~Workbench() {
    closing = true;
    {
        std::lock_guard lock(promptLock);
        for (auto& [token, reply] : prompts)
            reply.set_value(object);
        prompts.clear();
    }
    updates.cancel();
    dialogs.finish();
    control.finish();
    try {
        stop();
    } catch (...) {
    }
    if (engine)
        engine->cancel("all");
    findAll.finish();
    findHit.finish();
    marking.finish();
    exports.finish();
    discovery.finish();
    network.finish();
    engine.reset();
}

void Workbench::initEngine() {
    engine = std::make_unique<Engine>(project.dir, send);
    auto& s = settings.data;
    engine->call("language", {{"language", s["language"]}});
    if (s.contains("annotationDefault"))
        engine->call("annotation-default", s["annotationDefault"]);
    engine->call("rules", normalizeQuery(s));
    auto limits = pageLimits(engine->call("stats"));
    for (auto key : {"all", "hit"})
        if (s["pageSizes"][key] > limits["max"])
            s["pageSizes"][key] = limits["max"];
}

void Workbench::result(const string& id, Json value) {
    if (id.empty() || closing)
        return;
    if (id == "shell-import") {
        if (!value.is_null())
            send("external-files-opened", value);
        else
            send("project-load", {{"loading", false}});
        return;
    }
    Json message = object;
    message["id"] = id;
    message["value"] = std::move(value);
    output(std::move(message));
}

void Workbench::failure(const string& id, const std::exception& e) {
    auto error = localize(english, e.what());
    if (id == "shell-import") {
        send("project-load", {{"error", error}});
        return send("import-notice", error);
    }
    if (!id.empty() && !closing)
        output({{"id", id}, {"error", error.empty() ? "LogCatch" : error}});
}

void Workbench::stop() {
    devices.stop();
    if (started) {
        project.meta["captureElapsed"] = baseElapsed + GetTickCount64() - started;
        started = 0;
        project.save();
    }
}

string Workbench::limitReason() const {
    auto& caps = settings.data.at("captureLimits");
    auto elapsed = baseElapsed + (started ? GetTickCount64() - started : 0);
    if (elapsed >= caps.value("hours", 2.) * 3600000.)
        return localize(english, "text0088");
    if (project.bytes() >= caps.value("gib", 10.) * 1073741824.)
        return localize(english, "text0089");
    return {};
}

void Workbench::timer() {
    control.post([this] {
        if (!started)
            return;
        lastError = limitReason();
        if (!lastError.empty() || !devices.running()) {
            stop();
            send("changed", nullptr);
        } else if (GetTickCount64() - checkpoint >= 5000) {
            checkpoint = GetTickCount64();
            project.meta["captureElapsed"] = baseElapsed + checkpoint - started;
            project.save();
        }
    });
}

Json Workbench::openFiles(const Json& paths, bool append, bool includeLive, Json failed) {
    send("project-load", {{"loading", true}});
    try {
        require(paths.is_array() && !paths.empty(), "text0216");
        // 单个路径失效不应中断整批导入。全部失效时保留正在采集的会话。
        Json sources = array;
        for (const auto& path : paths) {
            std::error_code ec;
            if (fs::is_regular_file(wide(path.get<string>()), ec))
                sources.push_back(path);
            else
                failed.push_back(path);
        }
        if (sources.empty()) {
            send("import-failures", failed);
            send("project-load", {{"loading", false}});
            return nullptr;
        }
        stop();
        lastError.clear();
        if (append) {
            // stop 已等待设备尾批入库。此时再快照，避免实时采集第一批恰在确认期间到达。
            auto stats = engine->call("stats");
            includeLive = flag(stats, "includeLive") || flag(project.meta, "includeLive");
            sources = mergePaths(stats.at("files"), sources);
        }
        auto response = engine->call("files", {{"paths", sources},
                                               {"failed", std::move(failed)},
                                               {"includeLive", includeLive},
                                               {"query", normalizeQuery(settings.data)}});
        project.meta["files"] = std::move(sources);
        project.meta["includeLive"] = includeLive;
        project.meta["source"] = localize(english, "text0167");
        project.meta["cleared"] = false;
        project.save();
        updateTitle();
        return response;
    } catch (const std::exception& e) {
        lastError = localize(english, e.what());
        send("project-load", {{"error", lastError}});
        throw;
    }
}

// 取消长任务后再申请独占锁，否则读者可能一直持有正在清理的文件映射。
void Workbench::clearCurrent() {
    stop();
    if (engine)
        engine->cancel("all");
    std::unique_lock lock(lifetime);
    engine.reset();
    try {
        project.erase(project.id);
        settings.data.update(normalizeQuery(object));
        settings.data["pausedFilters"] = object;
        settings.data["processNames"] = object;
        lastError.clear();
    } catch (...) {
        initEngine();
        throw;
    }
    initEngine();
    updateTitle();
    auto revision = engine->call("stats").at("revision");
    send("annotations-changed", nullptr);
    send("external-files-opened", {{"revision", revision}, {"cleared", true}});
    send("changed", nullptr);
}

// 导出前检查规范化路径，避免用户选择的目标覆盖日志源文件或项目内部数据。
void Workbench::checkTarget(const fs::path& path) {
    auto p = fs::weakly_canonical(path);
    auto same = [&](const fs::path& other) {
        return !_wcsicmp(p.c_str(), fs::weakly_canonical(other).c_str()) ||
               (fs::exists(p) && fs::exists(other) && fs::equivalent(p, other));
    };
    auto under = [&](const fs::path& dir) {
        auto prefix = fs::weakly_canonical(dir).wstring() + L"\\";
        return !_wcsnicmp(p.c_str(), prefix.c_str(), prefix.size());
    };
    auto& root = project.root;
    require(!same(executable()) && !same(root / "settings.json") && !same(root / "favorites.json") &&
                !same(root / "project-names.json") && !same(root / "last-project.json") &&
                !same(root / "cache-location.json") && !under(project.cache) && !under(root / "projects") &&
                !under(root / "updates"),
            "text0267");
    for (auto& file : project.meta["files"])
        require(!same(wide(file.get<string>())), "text0125");
}

static Json enabled(const Json& rules) {
    Json result = array;
    for (auto& r : rules)
        if (!flag(r, "disabled"))
            result.push_back(r);
    return result;
}

Json Workbench::dispatch(const string& name, Json& input, const Json& files) {
    auto& s = settings.data;
    if (name == "ui-ready") {
        project.ready(hwnd);
        if (booting) {
            booting = false;
            if (!externalPaths.empty())
                request("shell-import", "drop-files", std::move(externalPaths));
            else if (engine && !project.meta["files"].empty()) {
                auto paths = project.meta["files"];
                try {
                    auto opened = openFiles(paths, false, flag(project.meta, "includeLive"));
                    if (!opened.is_null())
                        send("external-files-opened", opened);
                } catch (...) {
                }
            }
        }
        return true;
    }
    if (name == "project-new") {
        project.save();
        project.launch(array, input.is_object() ? input.value("capture", object) : object);
        return true;
    }
    if (name == "refresh-project-title") {
        updateTitle();
        return true;
    }
    if (name == "project-rename") {
        const auto key = flag(input, "current") ? project.id : str(input, "id");
        const auto title = str(input, "name");
        require(!title.empty() && wide(title).size() <= 100, "text0198");
        project.rename(key, title);
        if (key == project.id)
            updateTitle();
        return true;
    }
    if (name == "project-caches")
        return project.list();
    if (name == "project-open")
        return project.open(str(input, "id"));
    if (name == "project-window-state")
        return project.poll(str(input, "requestId"));
    if (name == "clear" || name == "project-cache-clear") {
        require(flag(input, "confirmed"), "text0237");
        Json ids = name == "clear" ? Json::array({project.id}) : input.at("ids");
        require(ids.is_array(), "text0255");
        for (auto& key : ids) {
            if (key == project.id)
                clearCurrent();
            else
                project.erase(key.get<string>());
        }
        return project.list();
    }
    if (name == "cache-location") {
        auto file = project.root / "cache-location.json";
        if (input.is_object()) {
            fs::path path = wide(str(input, "path"));
            if (path.empty())
                path = project.root / "projects";
            require(path.is_absolute() && path != path.root_path(), "text0216");
            path = fs::weakly_canonical(path);
            fs::create_directories(path);
            auto probe = path / wide(uuid());
            auto handle = CreateFileW(probe.c_str(), GENERIC_WRITE | DELETE, 0, nullptr, CREATE_NEW,
                                      FILE_FLAG_DELETE_ON_CLOSE, nullptr);
            require(handle != INVALID_HANDLE_VALUE, "text0216");
            CloseHandle(handle);
            writeJson(file, {{"path", pathText(path)}});
        }
        return readJson(file).value("path", pathText(project.cache));
    }
    if (name == "detach-source") {
        // 仅修改当前项目的来源清单。按原有导入逻辑重建行号和命中索引，不写原文件。
        const auto path = str(input, "path");
        Json remaining = project.meta.at("files");
        auto removePath = [&](Json& list) {
            list.erase(std::remove(list.begin(), list.end(), path), list.end());
        };
        removePath(remaining);
        require(remaining.size() < project.meta.at("files").size(), "text0143");
        Json query = normalizeQuery(s), paused = s.at("pausedFilters");
        removePath(query["sourceFiles"]);
        if (paused.contains("sourceFiles"))
            removePath(paused["sourceFiles"]);
        if (str(paused, "sourceFile") == path)
            paused.erase("sourceFile");
        const bool last = remaining.empty();
        Json result = last ? engine->call("live")
                           : engine->call("files", {{"paths", remaining},
                                                    {"includeLive", flag(project.meta, "includeLive")},
                                                    {"query", query}});
        s["sourceFiles"] = query["sourceFiles"];
        project.meta["query"] = std::move(query);
        s["pausedFilters"] = project.meta["pausedFilters"] = std::move(paused);
        project.meta["files"] = std::move(remaining);
        if (last) {
            project.meta.erase("includeLive");
            project.meta["source"] = "";
        }
        project.save();
        updateTitle();
        result["lastSource"] = last;
        return result;
    }
    if (name == "show-source-folder") {
        // 仅允许打开当前项目已加载文件的父目录，不能执行任意路径。
        const auto path = str(input, "path");
        const auto& sources = project.meta.at("files");
        require(std::find(sources.begin(), sources.end(), path) != sources.end(), "text0143");
        auto original = archives::original(project.dir, wide(path));
        if (!original.empty()) {
            require(fs::is_regular_file(original) && INT_PTR(ShellExecuteW(hwnd, L"open", original.c_str(),
                    nullptr, nullptr, SW_SHOWNORMAL)) > 32, english ? "Cannot open archive." : "无法打开原压缩包。");
            return true;
        }
        auto folder = fs::path(wide(path)).parent_path();
        require(fs::is_directory(folder) && INT_PTR(ShellExecuteW(hwnd, L"open", folder.c_str(), nullptr,
                                                                  nullptr, SW_SHOWNORMAL)) > 32,
                english ? "Cannot open the containing folder." : "无法打开文件所在目录。");
        return true;
    }
    if (name == "settings")
        return s;
    // 缓存不可读时不能向原文件追加。让界面提供新项目入口，保留原始文件供恢复。
    if (!engine && name == "start")
        return {{"projectUnavailable", true}, {"reason", lastError}};
    // 工具和偏好设置独立于项目日志，缓存加载失败时仍允许查看、调整配置。
    if (name == "capture-limits")
        return settings.handle(name, input);
    if (name == "feedback") {
        require(INT_PTR(ShellExecuteW(nullptr, L"open",
                                      L"https://github.com/RosesJack/LogCatch_native/issues/new", nullptr,
                                      nullptr, SW_SHOWNORMAL)) > 32,
                "text0130");
        return true;
    }
    if (name == "copy-text") {
        copyText(hwnd, input);
        return true;
    }
    if (name == "inspect-line" || name == "mark-cancel") {
        require(engine != nullptr, lastError);
        return engine->call(name, input);
    }
    if (name == "copy-range") {
        require(engine != nullptr, lastError);
        auto value = engine->call("copy-range", input);
        if (value.is_string()) {
            copyText(hwnd, value);
            return true;
        }
        return value;
    }
    if (name == "preferences") {
        auto value = settings.handle(name, input);
        bool en = value["language"] == "en";
        if (en != english) {
            english = en;
            devices.language(en);
            if (engine)
                engine->call("language", value);
            output({{"reload", bootstrap(false)}});
        }
        return value;
    }
    if (name == "theme") {
        auto value = settings.handle(name, input);
        output({{"theme", value}});
        return value;
    }
    require(engine != nullptr, lastError);
    if (name == "open-files")
        return openFiles(files, flag(input, "append"));
    if (name == "tool-path" || name == "favorites-share" || name == "theme-share") {
        fs::path file = wide(files[0].get<string>());
        if (str(input, "type") == "export")
            checkTarget(file);
        return settings.handle(name, input, file);
    }
    if (name == "import-details") {
        auto counts = engine->call(name);
        Json manifests = object;
        // 每个压缩包只读取一次成员清单，兼容没有清单的旧缓存。
        for (auto it = counts.begin(); it != counts.end(); ++it) {
            auto dir = fs::path(wide(it.key())).parent_path().parent_path();
            if (dir.parent_path() != project.dir || !dir.filename().wstring().starts_with(L"archive-"))
                continue;
            auto key = pathText(dir);
            if (!manifests.contains(key))
                manifests[key] = {{"path", str(readJson(dir / "origin.json"), "path")},
                                  {"members", readJson(dir / "members.json")}};
        }
        return {{"counts", std::move(counts)}, {"archives", std::move(manifests)}};
    }
    if (name == "stats") {
        Json stats = engine->call(name);
        auto state = devices.stats();
        if (flag(stats, "fileMode")) {
            state["source"] = localize(english, "text0168") + std::to_string(stats.at("files").size()) +
                              localize(english, "text0169");
            state["error"] = "";
        }
        auto error = str(stats, "error");
        stats.update(state);
        stats["error"] = !error.empty()       ? localize(english, error)
                         : !lastError.empty() ? lastError
                                              : localize(english, str(state, "error"));
        stats["captureReason"] = lastError;
        stats["captureLimits"] = s["captureLimits"];
        stats["projectBytes"] = project.bytes();
        PROCESS_MEMORY_COUNTERS memory{sizeof(memory)};
        GetProcessMemoryInfo(GetCurrentProcess(), &memory, sizeof(memory));
        stats["memory"] = (memory.WorkingSetSize + 524288) >> 20;
        return stats;
    }
    if (name == "start") {
        stop();
        baseElapsed = project.meta.value("captureElapsed", uint64_t{});
        // 同一轮内暂停、重启仍累计计时。达到上限后由用户主动开始下一轮，
        // 不删除旧日志，不绕过项目空间限制，也不在设备启动失败时写回计时。
        if (baseElapsed >= s["captureLimits"].value("hours", 2.) * 3600000.)
            baseElapsed = 0;
        auto reason = limitReason();
        if (!reason.empty())
            return {{"storageFull", true}};
        engine->call("live");
        s["sourceFiles"] = array;
        for (auto key : {"query", "pausedFilters"})
            if (project.meta.contains(key) && project.meta[key].is_object()) {
                project.meta[key].erase("sourceFile");
                project.meta[key].erase("sourceFiles");
            }
        s["pausedFilters"].erase("sourceFile");
        s["pausedFilters"].erase("sourceFiles");
        lastError.clear();
        devices.call(name, input, s);
        project.meta["captureElapsed"] = baseElapsed;
        project.meta["files"] = array;
        project.meta.erase("includeLive");
        project.meta["cleared"] = false;
        project.meta["source"] = str(input, "kind") == "demo"
                                     ? localize(english, "text0222")
                                     : localize(english, "text0223") + str(input, "label", str(input, "id"));
        started = checkpoint = GetTickCount64();
        project.save();
        updateTitle();
        return true;
    }
    if (name == "stop") {
        stop();
        return engine->call("cancel-files");
    }
    if (name == "page-limits" || name == "page-size") {
        auto limits = pageLimits(engine->call("stats"));
        if (name == "page-limits")
            return limits;
        auto panel = str(input, "panel");
        auto size = input.at("size");
        require((panel == "all" || panel == "hit") && size.is_number_integer() && size >= limits["min"] &&
                    size <= limits["max"],
                localize(english, "text0192") + "50–" + dump(limits["max"]) + localize(english, "text0193"));
        Json sizes = s["pageSizes"];
        sizes[panel] = size;
        settings.save({{"pageSizes", sizes}});
        return sizes;
    }
    if (name == "rules" || name == "rule-state") {
        auto query = normalizeQuery(input);
        Json response = true;
        if (name == "rules")
            response = engine->call(name, query);
        else {
            require(enabled(s["rules"]) == enabled(query["rules"]), "text0231");
            auto rules = query["rules"];
            query = normalizeQuery(s);
            query["rules"] = rules;
        }
        if (name == "rules" && input.contains("processNames") && input["processNames"].is_object()) {
            s["pausedFilters"] = project.meta["pausedFilters"] = input.value("pausedFilters", object);
            query["processNames"] = input["processNames"];
            project.meta["processNames"] = input["processNames"];
        }
        s.update(query);
        project.meta["query"] = std::move(query);
        project.save();
        return response;
    }
    if (name == "page" || name == "locate" || name == "clear-range") {
        input["size"] = 200;
        return engine->call(name, input);
    }
    if (name == "annotations" || name == "annotation-style" || name == "annotation-list" ||
        name == "annotation-delete" || name == "annotation-jump" || name == "cancel-query" ||
        name == "find-cancel" || name == "find-page") {
        auto response = engine->call(name, input.is_null() ? object : input);
        if (name == "annotation-style" && input.is_object() && input.contains("value") &&
            !flag(input, "positionOnly"))
            settings.save({{"annotationDefault", engine->call("annotation-default")}});
        if (name == "annotation-jump" && response.contains("openFile")) {
            response = openFiles(Json::array({response["openFile"]}));
            response["opened"] = true;
        }
        return response;
    }
    return settings.handle(name, input);
}
