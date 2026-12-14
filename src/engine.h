// 日志引擎对外接口，隐藏文件映射、索引构建和实时写入的内部状态。
#pragma once
#include <filesystem>
#include <functional>
#include <memory>
#include <string>
#include <vector>
#include <nlohmann/json.hpp>

using Json = nlohmann::json;

// 控制操作由 IPC 队列串行调用。采集、取消、全局查找、全量导出可在独立线程运行。
class Engine {
public:
    using Send = std::function<void(std::string, Json)>;
    Engine(std::filesystem::path projectFolder, Send send);
    ~Engine();
    Json call(const std::string& name, const Json& data = Json::object());
    void cancel(const std::string& name);
    void ingest(std::vector<std::string> lines);
    static void erase(const std::filesystem::path& dir);

private:
    struct Impl;
    std::unique_ptr<Impl> impl;
};
