// 手机落盘日志与工作台隔离，复用本地时间解析、跨行继承、分卷和防覆盖逻辑。
#include "devices.h"
#include "engine.h"
#include "archives.h"
#include <set>

namespace {
struct Scratch {
    fs::path dir = fs::temp_directory_path() / ("LogCatch-export-" + uuid());

    Scratch() { require(fs::create_directory(dir), "Cannot create export workspace"); }

    ~Scratch() {
        std::error_code ec;
        fs::remove_all(dir, ec);
    }
};

// 跳过设备管理文件和二进制索引。普通文本没有扩展名也能读取。
bool readableLog(const fs::path& path) {
    std::ifstream in(path, std::ios::binary);
    char buffer[4096];
    in.read(buffer, sizeof(buffer));
    return in.gcount() && !std::memchr(buffer, 0, size_t(in.gcount()));
}
} // namespace

Json Devices::exportLogs(const Json& options, Json tools, Send send, const std::atomic<bool>& closing) {
    auto phone = options.at("phone");
    const bool en = str(tools, "language") == "en", adb = str(phone, "kind") == "adb";
    const auto requested = str(phone, "remote");
    std::vector<string> dirs;
    if (!requested.empty())
        dirs.push_back(requested);
    else if (adb)
        dirs = {"/data/log/android_logs", "/data/log/hilogs", "/data/misc/logd"};
    else
        dirs = {"/data/log/hilog"};
    Scratch temp;
    Json failed = array, paths = array;
    archives::Batch batch{temp.dir, closing, [](size_t) {}, failed, en};
    string errors, used;
    for (const auto& remote : dirs) {
        require(!closing, "text0246");
        auto folder = temp.dir / uuid();
        fs::create_directory(folder);
        phone["remote"] = remote;
        phone["local"] = pathText(folder);
        send("export-progress", {{"stage", (en ? "Reading device logs " : "正在读取手机日志 ") + remote}});
        try {
            call("pull-logs", phone, tools, &closing);
        } catch (const std::exception& e) {
            errors += "\n" + remote + " · " + string(e.what()).substr(0, 180);
            continue;
        }
        send("export-progress", {{"stage", en ? "Preparing device logs…" : "正在解压并索引手机日志…"}});
        // HDC 可能再创建一层 hilog 目录。按目录选择时间戳最新的字典，不把字典当作日志。
        std::map<fs::path, fs::path> dictionaries;
        std::set<fs::path> encoded;
        if (!adb) {
            for (const auto& item : fs::recursive_directory_iterator(folder)) {
                if (item.is_symlink() || !item.is_regular_file())
                    continue;
                auto file = item.path(), dir = file.parent_path();
                auto leaf = file.filename().wstring();
                if (leaf.starts_with(L"hilog_dict") && file.extension() == L".zip")
                    dictionaries[dir] = std::max(dictionaries[dir], file);
                if (file.extension() == L".gz" && !leaf.starts_with(L"kmsg"))
                    encoded.insert(dir);
            }
            for (const auto& dir : encoded) {
                require(dictionaries.contains(dir),
                        en ? "Missing hilog_dict*.zip. Retrieve the complete HiLog folder."
                           : "缺少 hilog_dict*.zip 数据字典，请确认导出的是完整的 HiLog 目录。");
                send("export-progress",
                     {{"stage", en ? "Parsing HiLog with hilogtool…" : "正在使用 hilogtool 解析鸿蒙日志…"}});
                auto decoded = temp.dir / uuid();
                fs::create_directory(decoded);
                call("parse-hilog",
                     {{"input", pathText(dir)},
                      {"dict", pathText(dictionaries.at(dir))},
                      {"output", pathText(decoded)}},
                     tools, &closing);
                const auto before = paths.size();
                for (const auto& item : fs::recursive_directory_iterator(decoded))
                    if (!item.is_symlink() && item.is_regular_file() && !archives::supported(item.path()) &&
                        readableLog(item.path()))
                        paths.push_back(pathText(item.path()));
                require(paths.size() > before,
                        en ? "HiLog parsing produced no text. Check the SDK version and dictionary."
                           : "HiLog 未解析出明文，请核对 SDK 工具版本和数据字典。");
            }
        }
        for (const auto& entry : fs::recursive_directory_iterator(folder)) {
            require(!closing, "text0246");
            if (entry.is_symlink() || !entry.is_regular_file())
                continue;
            const auto& path = entry.path();
            if (!adb && (path.filename().wstring().starts_with(L"hilog_dict") ||
                         (encoded.contains(path.parent_path()) && path.extension() == L".gz" &&
                          !path.filename().wstring().starts_with(L"kmsg"))))
                continue;
            if (archives::supported(path)) {
                try {
                    for (const auto& member : batch.extract(path))
                        if (readableLog(member))
                            paths.push_back(utf8(member));
                } catch (const std::exception& e) {
                    batch.fail("", batch.reason(e.what()));
                }
            } else if (readableLog(path))
                paths.push_back(pathText(path));
        }
        if (!paths.empty()) {
            used = remote;
            break;
        }
        errors += "\n" + remote;
    }
    require(!paths.empty(),
            (en ? "No readable logs. Check device authorization, log persistence and directory permissions."
                : "没有可读取的落盘日志，请检查设备授权、是否已开启日志落盘及目录读取权限。") +
                errors);
    // 独立索引仅存活到本次导出结束。完成事件唤醒等待者，不轮询大文件列表。
    std::atomic<bool> done{false};
    Engine snapshot(temp.dir, [&](string name, Json data) {
        if (name == "query-state" && !flag(data, "indexing"))
            done = true;
        if (name == "export-progress")
            send(name, std::move(data));
        if (name == "import-failures")
            for (auto& item : data)
                failed.push_back(item);
    });
    snapshot.call("files", {{"paths", std::move(paths)}, {"language", en ? "en" : "zh-CN"}});
    while (!done && !closing)
        Sleep(40);
    require(!closing, "text0246");
    auto stats = snapshot.call("stats");
    require(str(stats, "error").empty(), str(stats, "error"));
    auto result = snapshot.call("export-all", options);
    result["remote"] = used;
    result["failed"] = failed.size();
    return result;
}
