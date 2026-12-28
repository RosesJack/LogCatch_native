// 校验搜索条件和采集限制，合并多窗口设置，并处理收藏与主题的导入导出。
#include "settings.h"
#include "query.h"
#include <algorithm>
#include <set>

namespace {
bool color(const string& s) {
    return s.size() == 7 && s.front() == '#' &&
           s.find_first_not_of("0123456789abcdefABCDEF", 1) == string::npos;
}

string cut(const string& text, size_t max) {
    auto s = wide(text);
    constexpr wchar_t ws[] = L" \t\r\n\v\f\u00A0\u3000\uFEFF";
    auto begin = s.find_first_not_of(ws);
    if (begin == wstring::npos)
        return {};
    s = s.substr(begin, std::min(max, s.find_last_not_of(ws) - begin + 1));
    if (!s.empty() && IS_HIGH_SURROGATE(s.back()))
        s.pop_back();
    return utf8(s);
}

Json limits(const Json& input) {
    auto number = [&](const char* key, double fallback, double max) {
        if (!input.contains(key) || !input[key].is_number())
            return fallback;
        double n = input[key].get<double>();
        return n >= .01 && n <= max ? n : fallback;
    };
    return {{"hours", number("hours", 2, 168)}, {"gib", number("gib", 10, 1024)},
            {"rolling", flag(input, "rolling")}, {"keep", number("keep", 3, 1024)}};
}

string nonLogChoice(const Json& settings) {
    constexpr auto key = "nonLogPolicy";
    // 仅缺省时直接加载，显式选择的 ask 和 skip 继续有效。
    if (!settings.contains(key))
        return "include";
    const auto choice = str(settings, key);
    return choice == "include" || choice == "skip" ? choice : "ask";
}
} // namespace

Json pageLimits(const Json& stats) {
    MEMORYSTATUSEX memory = {sizeof(memory)};
    GlobalMemoryStatusEx(&memory);
    auto budget = std::min(256.0 * 1048576, memory.ullAvailPhys * .06);
    auto avg = stats.value("bytes", 0.) / std::max(1., stats.value("total", 0.));
    auto max = std::clamp(int(budget / (2 * std::max(4096., avg * 8))), 50, 20000);
    return {{"min", 50},
            {"max", max},
            {"freeMiB", memory.ullAvailPhys >> 20},
            {"budgetMiB", int(budget / 1048576)}};
}

Json normalizeQuery(const Json& input) {
    auto rows = input.value("rules", array);
    require(rows.is_array() && rows.size() <= 30, "text0123");
    auto rules = array;
    for (const auto& row : rows) {
        require(wide(str(row, "text")).size() <= 65536, "text0152");
        string text = cut(str(row, "text"), 65536), c = str(row, "color"), join = str(row, "join");
        if (text.empty())
            continue;
        Json rule = {{"text", text},
                     {"color", color(c) ? c : "#ff0000"},
                     {"disabled", flag(row, "disabled")},
                     {"negate", flag(row, "negate")}};
        // 旧项目只存全局选项。逐项检查字段是否存在，保留新规则显式设置的 false。
        for (auto key : {"regex", "wholeWord", "sensitive"})
            rule[key] = flag(row.contains(key) ? row : input, key);
        if (join == "all" || join == "any")
            rule["join"] = join;
        rules.push_back(std::move(rule));
    }
    // 兼容旧项目保存的单文件筛选。
    Json sources = input.value("sourceFiles", Json::array());
    if (!input.contains("sourceFiles") && !str(input, "sourceFile").empty())
        sources.push_back(str(input, "sourceFile"));
    // 旧项目的字段编号不再参与查询或缓存键，进程选择器独立保留。
    const auto range = input.value("fields", Json::object());
    Json fields = {{"from", str(range, "from")}, {"until", str(range, "until")}};
    auto pids = Query::processIds(input);
    auto level = str(input, "level");
    if (level.size() != 1 || level.find_first_not_of("VDIWEF") != string::npos)
        level.clear();
    return {{"rules", std::move(rules)},
            {"mode", str(input, "mode") == "all" ? "all" : "any"},
            {"level", level},
            {"fields", std::move(fields)},
            {"sourceFiles", std::move(sources)},
            {"pid", pids.size() == 1 ? pids.front() : ""},
            {"pids", std::move(pids)},
            {"regex", flag(input, "regex")},
            {"wholeWord", flag(input, "wholeWord")},
            {"countKeywords", flag(input, "countKeywords")},
            {"sensitive", flag(input, "sensitive")}};
}

Settings::Settings(const fs::path& root) : root(root) {
    data = {
        {"language", "zh-CN"},   {"adb", "adb"},        {"hdc", "hdc"},          {"theme", object},
        {"display", object},     {"shortcuts", object}, {"manualSearch", false}, {"queryColor", "#ff0000"},
        {"searchHistory", array}};
    auto stored = readJson(root / "settings.json");
    data.update(stored);
    data.erase("importPolicy"); // 忽略旧版本保存的项目打开方式。
    data["nonLogPolicy"] = nonLogChoice(data);
    // 旧版本只有手动选色才会将 queryColor 写入共享配置。
    if (!data.contains("randomColor"))
        data["randomColor"] = !stored.contains("queryColor");
    data["captureLimits"] = limits(data["captureLimits"]);
    for (auto key : {"all", "hit"}) {
        auto& size = data["pageSizes"][key];
        if (!size.is_number_integer() || size < 50 || size > 20000)
            size = 200;
    }
}

// 其他窗口可能刚写入设置。在跨进程锁内重新读取并只合并本次改动，避免覆盖无关字段。
void Settings::save(const Json& changes) {
    SettingsLock lock;
    auto shared = readJson(root / "settings.json");
    shared.update(changes);
    writeJson(root / "settings.json", shared);
    data.update(changes);
}

Json Settings::favorites(const Json& input, const fs::path& file) {
    auto path = root / "favorites.json";
    auto type = str(input, "type");
    SettingsLock lock;
    // 单独创建的空分组独立保存，不改变收藏导入导出格式。
    const auto groupsPath = root / "favorite-groups.json";
    auto items = readJson(path, array);
    auto rememberGroups = [&](const string& extra) {
        auto groups = readJson(groupsPath, array);
        const auto before = groups.size();
        auto remember = [&](const string& group) {
            if (!group.empty() && std::find(groups.begin(), groups.end(), group) == groups.end())
                groups.push_back(group);
        };
        for (const auto& item : items)
            remember(str(item, "group"));
        remember(extra);
        if (groups.size() != before)
            writeJson(groupsPath, groups);
        return groups;
    };
    // 只修改该组引用，删除分组时保留所有收藏和匹配规则。跨窗口修改以锁内的最新数据为准。
    if (type == "rename-group" || type == "delete-group") {
        auto groups = rememberGroups("");
        const auto old = str(input, "old");
        const auto target = type == "delete-group" ? string{} : cut(str(input, "group"), 48);
        auto pos = std::find(groups.begin(), groups.end(), old);
        require(!old.empty() && pos != groups.end(), "groupMissing");
        if (type == "rename-group") {
            require(!target.empty(), "text0133");
            require(old == target || std::find(groups.begin(), groups.end(), target) == groups.end(),
                    "groupDuplicate");
            *pos = target;
        } else {
            groups.erase(pos);
        }
        for (auto& item : items)
            if (str(item, "group") == old)
                item["group"] = target;
        writeJson(path, items);
        writeJson(groupsPath, groups);
        return {{"groups", groups}, {"items", items}};
    }
    if (type == "groups" || type == "add-group") {
        const auto group = cut(str(input, "group"), 48);
        if (type == "add-group")
            require(!group.empty(), "text0133");
        return rememberGroups(group);
    }
    // 保存旧分组，最后一条收藏移走或删除后仍可再次使用。
    if (type == "move-group" || type == "edit" || type == "delete")
        rememberGroups("");
    if (type == "list")
        return items;
    if (type == "export") {
        for (auto& x : items)
            x.erase("id");
        writeJson(file, {{"format", "LogCatchFavorites"}, {"version", 1}, {"items", items}});
        return {{"count", items.size()}};
    }
    auto exists = [&](const string& name, const string& ignore = "") {
        auto key = wide(name);
        for (auto& x : items) {
            if (ignore != str(x, "id") &&
                CompareStringOrdinal(key.c_str(), -1, wide(str(x, "name")).c_str(), -1, TRUE) == CSTR_EQUAL)
                return true;
        }
        return false;
    };
    auto describe = [](const Json& x) {
        require(!x.contains("description") || x["description"].is_null() || x["description"].is_string(),
                "text0132");
        return cut(str(x, "description"), 1000);
    };
    auto make = [&](const Json& row, const string& name) {
        require(row.contains("rules"), "text0123");
        auto entry = normalizeQuery(row);
        Query validation(entry);
        require(!entry["rules"].empty() || !str(entry, "level").empty(),
                type == "import" ? "text0137" : "text0140");
        entry["group"] = cut(str(row, "group"), 48);
        entry.update(Json{{"name", name}, {"description", describe(row)}, {"id", uuid()}});
        return entry;
    };
    if (type == "import") {
        require(fs::file_size(file) <= 1048576, "text0196");
        auto share = readJson(file);
        require(str(share, "format") == "LogCatchFavorites" && share["version"] == 1 &&
                    share["items"].is_array(),
                "text0197");
        // 只在内存中合并。完整验证成功后才写回，旧关键词保留原颜色和匹配方式。
        const bool replace = flag(input, "replace");
        if (replace)
            items = array;
        std::set<string> known;
        for (const auto& entry : items)
            for (const auto& rule : entry.at("rules"))
                known.insert(str(rule, "text"));
        const auto before = items.size();
        for (auto& row : share["items"]) {
            string base = cut(str(row, "name"), 65), name = base;
            require(!name.empty(), "text0136");
            int index = 2;
            while (exists(name))
                name = base + localize(data["language"] == "en", "text0138") + std::to_string(index++) + ")";
            auto entry = make(row, name);
            auto& rules = entry["rules"];
            if (!replace && !rules.empty()) {
                for (auto it = rules.begin(); it != rules.end();) {
                    if (!known.insert(str(*it, "text")).second)
                        it = rules.erase(it);
                    else
                        ++it;
                }
                if (rules.empty())
                    continue;
            }
            require(items.size() < 100, "text0135");
            items.push_back(std::move(entry));
        }
        writeJson(path, items);
        return {{"count", items.size() - before}, {"items", items}};
    }
    auto name = cut(str(input, "name"), 80), id = str(input, "id");
    if (type == "save" || type == "rename") {
        require(!name.empty(), "text0133");
        if (type == "rename")
            require(!exists(name, id), "text0134");
        // 同名但条件不同的组合保留为独立收藏，不能覆盖之前的规则。
        if (type == "save" && exists(name)) {
            auto next = make(input, name);
            auto base = cut(name, 70);
            int n = 2;
            while (exists(name)) {
                for (const auto& item : items)
                    if (wide(str(item, "name")) == wide(name))
                        require(item.at("rules") != next.at("rules") ||
                                    str(item, "level") != str(next, "level"),
                                "text0134");
                name = base + " (" + std::to_string(n++) + ")";
            }
        }
    }
    if (type == "save") {
        require(items.size() < 100, "text0139");
        items.insert(items.begin(), make(input, name));
    } else if (type == "delete" && input.contains("ids")) {
        // 先核对全部 ID，再一次写回，避免部分删除或逐条重写收藏文件。
        const auto& ids = input.at("ids");
        require(ids.is_array() && !ids.empty() && ids.size() <= 100, "text0141");
        const auto selected = ids.get<std::set<string>>();
        auto before = items.size();
        items.erase(std::remove_if(items.begin(), items.end(),
                                   [&](const auto& item) { return selected.contains(str(item, "id")); }),
                    items.end());
        require(before - items.size() == selected.size(), "text0141");
    } else {
        auto it = std::find_if(items.begin(), items.end(), [&](const auto& x) { return str(x, "id") == id; });
        require(it != items.end(), "text0141");
        if (type == "rename")
            (*it)["name"] = name;
        else if (type == "move-group")
            (*it)["group"] = cut(str(input, "group"), 48);
        else if (type == "edit") {
            auto updated = make(input, str(*it, "name"));
            updated["id"] = id;
            *it = std::move(updated);
        } else if (type == "describe")
            (*it)["description"] = describe(input);
        else if (type == "delete")
            items.erase(it);
        else
            throw std::runtime_error("text0142");
    }
    writeJson(path, items);
    return items;
}

Json Settings::handle(const string& name, const Json& input, const fs::path& file) {
    if (name == "settings")
        return data;
    if (name == "favorites" || name == "favorites-share")
        return favorites(input, file);
    if (name == "theme-share") {
        if (str(input, "type") == "export") {
            writeJson(file, {{"format", "LogCatchTheme"}, {"version", 1}, {"theme", data["theme"]}});
            return true;
        }
        require(fs::file_size(file) <= 1048576, "text0269");
        auto j = readJson(file);
        require(j["format"] == "LogCatchTheme" && j["version"] == 1 && j["theme"].is_object(), "text0270");
        return j["theme"];
    }
    if (name == "theme" || name == "display") {
        save({{name, input}});
        return input;
    }
    if (name == "tool-path") {
        require(input == "adb" || input == "hdc", "text0218");
        save({{input.get<string>(), pathText(file)}});
        return data;
    }
    if (name == "shortcuts") {
        if (input.is_object()) {
            auto keys = input.at("bindings");
            require(keys.is_object() && keys.size() <= 200, "text0229");
            std::set<string> distinct;
            for (auto& [key, val] : keys.items()) {
                require(!key.empty() &&
                            key.find_first_not_of("abcdefghijklmnopqrstuvwxyz0123456789-") == string::npos &&
                            val.is_string() && wide(val.get<string>()).size() <= 80,
                        "text0229");
                require(val == "" || distinct.insert(val.get<string>()).second, "text0230");
            }
            save({{"shortcuts", keys}});
        }
        return data["shortcuts"];
    }
    if (name == "preferences") {
        Json changes = object;
        if (input.contains("language"))
            changes["language"] = input["language"] == "en" ? "en" : "zh-CN";
        if (input.contains("manualSearch"))
            changes["manualSearch"] = flag(input, "manualSearch");
        if (color(str(input, "queryColor")))
            changes["queryColor"] = input["queryColor"];
        if (input.contains("randomColor"))
            changes["randomColor"] = flag(input, "randomColor");
        // 两种导入选择由所有项目共用。在任意窗口重置后，下一次导入就应重新询问。
        const auto shared = readJson(root / "settings.json");
        if (input.contains("nonLogPolicy"))
            changes["nonLogPolicy"] = nonLogChoice(input);
        else
            data["nonLogPolicy"] = nonLogChoice(shared);
        // 跨项目共享导出路径，未传入时读取其他窗口刚保存的值。
        Json paths = object;
        for (auto key : {"exportDir", "adbLogs", "hdcLogs", "hilogTool"}) {
            auto value = str(input.contains(key) ? input : shared, key);
            if (input.contains(key)) {
                if (!value.empty() && string(key) == "hilogTool") {
                    fs::path tool(wide(value));
                    require(tool.is_absolute() && !_wcsicmp(tool.filename().c_str(), L"hilogtool.exe") &&
                                fs::is_regular_file(tool),
                            "请选择 HarmonyOS SDK 中的 hilogtool.exe");
                }
                changes[key] = value;
            }
            paths[key] = value;
            if (!input.contains(key))
                data[key] = value;
        }
        if (!changes.empty())
            save(changes);
        return {{"exportPaths", paths},
                {"language", data["language"]},
                {"randomColor", data["randomColor"]},
                {"nonLogPolicy", data["nonLogPolicy"]},
                {"manualSearch", data["manualSearch"]},
                {"queryColor", data["queryColor"]}};
    }
    if (name == "capture-limits") {
        if (input.is_object())
            save({{"captureLimits", limits(input)}});
        return data["captureLimits"];
    }
    if (name == "search-history") {
        SettingsLock lock;
        auto shared = readJson(root / "settings.json");
        auto history = shared.value("searchHistory", array);
        auto text = cut(str(input, "text"), 65536);
        // Delete by exact value under the settings lock, preserving other windows' additions.
        const auto removeText = str(input, "remove");
        if (!removeText.empty())
            history.erase(std::remove(history.begin(), history.end(), removeText), history.end());
        else if (flag(input, "clear"))
            history = array;
        else if (!text.empty()) {
            history.erase(std::remove(history.begin(), history.end(), text), history.end());
            history.insert(history.begin(), Json(text));
            while (history.size() > 50)
                history.erase(history.end() - 1);
        }
        if (input.is_object()) {
            shared["searchHistory"] = data["searchHistory"] = history;
            writeJson(root / "settings.json", shared);
        }
        return history;
    }
    throw std::runtime_error("text0198");
}
