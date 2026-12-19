// 更新服务接口。生产环境使用 WinHTTP，测试可传入模拟传输和指定的安装类型。
#pragma once
#include "common.h"

// 所有 call 由更新队列顺序执行。cancel 只发送中断信号，可从任意线程调用。
class Updates {
public:
    using Chunk = std::function<void(std::string_view)>;
    using Fetch = std::function<void(const wstring&, const wstring&, HANDLE, const Chunk&)>;
    Updates(fs::path root, HWND window, Send send);
    Updates(fs::path root, HWND window, Send send, Fetch fetch, bool installed);
    ~Updates();
    Updates(const Updates&) = delete;
    Updates& operator=(const Updates&) = delete;
    Json call(const string& name, const Json& input, bool english);
    void cancel();
    std::function<bool(const string&)> confirm;

private:
    fs::path root, download;
    HWND window;
    Send send;
    Fetch fetch;
    bool installer;
    Json state;
    HANDLE interrupted;

    void emit(const Json& fields);
    Json check(bool automatic, bool en);
    bool save(bool en);
    bool launch(bool en);
    void cleanup(bool en);
};
