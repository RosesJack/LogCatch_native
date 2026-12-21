// 将 WebView2 请求分发到相应队列，隔离慢速文件操作、设备探测和网络请求。
#include "app.h"
#include "dialogs.h"

void Workbench::select(const string& id, const string& name, Json data) {
    Json files = array;
    if (name == "drop-files" || name == "open-files") {
        if (name == "drop-files")
            files = std::move(data);
        else
            files = pickOpen(hwnd, name, data, english);
        if (files.empty())
            return result(id, nullptr);
        try {
            return selectImport(id, std::move(files));
        } catch (...) {
            send("project-load", {{"scanEnded", true}});
            throw;
        }
    }
    if (name == "choose-cache") {
        files = pickOpen(hwnd, name, data, english);
        return result(id, files.empty() ? Json(nullptr) : files[0]);
    }
    if (name == "clear-range") {
        if (str(askUser({{"kind", "clear"}, {"details", rangeMessage(data, english)}}), "value") != "yes")
            return result(id, nullptr);
    } else if (name == "export-all" && flag(data, "autoName")) {
        files = pickOpen(hwnd, name, data, english);
        if (files.empty())
            return result(id, nullptr);
        files[0] = pathText(fs::path(wide(files[0].get<string>())) / L"logcatch-export.log");
    } else if (name == "tool-path" || str(data, "type") == "import") {
        files = pickOpen(hwnd, name, data, english);
        if (files.empty())
            return result(id, nullptr);
        if (name == "favorites-share") {
            auto mode = str(askUser({{"kind", "favorites"}}), "value");
            if (mode != "append" && mode != "replace")
                return result(id, nullptr);
            data["replace"] = mode == "replace";
        }
    } else {
        auto filename = name == "favorites-share" ? L"logcatch-favorites.json"
                        : name == "theme-share"   ? L"logcatch-theme.json"
                        : flag(data, "filtered")  ? L"logcatch-matches-all.log"
                                                  : L"logcatch-all.log";
        auto path = pickSave(hwnd, filename);
        if (path.empty())
            return result(id, nullptr);
        files.push_back(pathText(path));
    }
    control.post([this, id, name, data = std::move(data), files = std::move(files)]() mutable {
        asyncDispatch(id, name, std::move(data), std::move(files));
    });
}

// Source mutations are serialized. The two panels can find independently and export
// from an immutable snapshot. Project cleanup waits for those snapshots to close.
void Workbench::asyncDispatch(const string& id, const string& name, Json data, Json files) {
    if (closing)
        return;
    try {
        if (name == "devices" || name == "processes" || name == "discover-tools") {
            auto& s = settings.data;
            Json config = {{"adb", s["adb"]}, {"hdc", s["hdc"]}, {"language", s["language"]}};
            discovery.post([this, id, name, data = std::move(data), config]() mutable {
                if (closing)
                    return;
                try {
                    auto previous = config;
                    auto value = devices.call(name, data, config);
                    // 探测可能晚于用户手动选路径。回到控制队列后只合并自探测开始以来未被修改的字段。
                    if (config != previous)
                        control.post([this, previous, config] {
                            Json changes = object;
                            for (auto key : {"adb", "hdc"})
                                if (previous[key] != config[key] && settings.data[key] == previous[key])
                                    changes[key] = config[key];
                            if (!changes.empty())
                                settings.save(changes);
                        });
                    result(id, std::move(value));
                } catch (const std::exception& e) {
                    failure(id, e);
                }
            });
            return;
        }
        if (name == "export-all" || name == "find-global" || name == "mark-favorites") {
            if (name == "mark-favorites") {
                require(engine != nullptr, lastError);
                // 在排队前分配序号，取消操作也能阻止尚未启动的扫描。
                data["ticket"] = engine->call("mark-ticket");
            }
            if (name == "export-all") {
                checkTarget(wide(files[0].get<string>()));
                data["destination"] = files[0];
                if (data.contains("phone")) {
                    require(!flag(data, "filtered") && flag(data, "autoName"), "text0216");
                    Json tools = {{"adb", settings.data["adb"]},
                                  {"hdc", settings.data["hdc"]},
                                  {"language", settings.data["language"]}};
                    tools["hilogTool"] = str(settings.data, "hilogTool");
                    exports.post([this, id, data, tools] {
                        try {
                            result(id, devices.exportLogs(data, tools, send, closing));
                        } catch (const std::exception& e) {
                            failure(id, e);
                        }
                    });
                    return;
                }
            }
            // 记录请求对应的引擎，执行时在共享锁下复核，避免把排队中的旧请求交给重建后的引擎。
            auto& queue = name == "mark-favorites"        ? marking
                          : name == "export-all"          ? exports
                          : str(data, "channel") == "hit" ? findHit
                                                          : findAll;
            queue.post([this, id, name, data = std::move(data), expected = engine.get()] {
                try {
                    std::shared_lock lock(lifetime);
                    require(!closing && engine && engine.get() == expected, "text0246");
                    result(id, engine->call(name, data));
                } catch (const std::exception& e) {
                    failure(id, e);
                }
            });
            return;
        }
        if (name == "clear-range" && flag(engine->call("stats"), "fileMode"))
            throw std::runtime_error("text0199");
        result(id, dispatch(name, data, files));
    } catch (const std::exception& e) {
        failure(id, e);
    }
}

void Workbench::request(string id, string name, Json data) {
    if (closing)
        return;
    if (name == "answer") {
        std::lock_guard lock(promptLock);
        auto item = prompts.find(str(data, "token"));
        if (item != prompts.end()) {
            item->second.set_value(data);
            prompts.erase(item);
        }
        return result(id, true);
    }
    if (name == "update-cancel") {
        updates.cancel();
        return result(id, true);
    }
    if (name.starts_with("update-")) {
        network.post([this, id, name, data = std::move(data)] {
            if (closing)
                return;
            try {
                result(id, updates.call(name, data.is_null() ? object : data, english));
            } catch (const std::exception& e) {
                failure(id, e);
            }
        });
    } else if (name == "open-files" || name == "drop-files" || name == "tool-path" || name == "theme-share" ||
               name == "favorites-share" || name == "export-all" || name == "choose-cache" ||
               name == "clear-range") {
        dialogs.post([this, id, name, data = std::move(data)]() mutable {
            if (closing)
                return;
            try {
                select(id, name, std::move(data));
            } catch (const std::exception& e) {
                failure(id, e);
            }
        });
    } else {
        control.post([this, id, name, data = std::move(data)]() mutable {
            asyncDispatch(id, name, std::move(data), array);
        });
    }
}
