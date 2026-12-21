// 设备服务接口。将设备探测与长期采集分开，避免刷新列表打断日志流。
#pragma once

#include <atomic>
#include <functional>
#include <memory>
#include <string>
#include <vector>
#include <nlohmann/json.hpp>

using Json = nlohmann::json;

// 探测和列表查询可并行运行，调用者各自传入独立的 settings 快照。
// append 由采集线程同步调用，写入慢时通过系统管道自然反压。
class Devices {
public:
    using Send = std::function<void(std::string, Json)>;
    using Append = std::function<void(std::vector<std::string>)>;

    Devices(Send send, Append append);
    ~Devices();
    Devices(const Devices&) = delete;
    Devices& operator=(const Devices&) = delete;

    Json call(const std::string& name, const Json& data, Json& settings,
              const std::atomic<bool>* closing = nullptr);
    Json exportLogs(const Json& options, Json tools, Send send, const std::atomic<bool>& closing);
    void language(bool english);
    Json stats() const;
    bool running() const;

    // 等待本次采集所有回调结束。勿从 send 或 append 回调中调用。
    void stop();

private:
    struct Impl;
    std::unique_ptr<Impl> impl_;
};
