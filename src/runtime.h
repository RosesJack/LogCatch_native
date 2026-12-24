// 启动前的运行库检查。安装器只执行引导流程，不创建项目或窗口。
#pragma once
#include "common.h"

namespace webview {
enum class Mode { Launch, Check, Setup, Offline };

bool available();
// 下载与校验可独立测试，不会启动安装程序。校验调用方在整个过程中持有只读句柄。
int download(const fs::path& path, bool silent, bool en);
bool trusted(const fs::path& path, HANDLE file, bool offline);
int prepare(Mode mode, bool silent, int language = 0);

// 将系统检测、用户交互和安装操作分离，测试可模拟缺失环境而不卸载系统运行库。
template <class Check, class Confirm, class Install, class Retry>
int ensure(Mode mode, Check check, Confirm confirm, Install install, Retry retry) {
    if (check())
        return ERROR_SUCCESS;
    if (mode == Mode::Check)
        return ERROR_MOD_NOT_FOUND;
    if (mode == Mode::Launch && !confirm())
        return ERROR_CANCELLED;
    for (;;) {
        int result = install(mode == Mode::Offline);
        if (result == ERROR_CANCELLED)
            return result;
        // 安装器可能返回成功但尚不可用，也可能有另一个实例刚完成安装。以加载器复查为准。
        if (check())
            return ERROR_SUCCESS;
        if (result == ERROR_SUCCESS)
            result = ERROR_MOD_NOT_FOUND;
        if (!retry(result))
            return result;
        if (check())
            return ERROR_SUCCESS;
    }
}
} // namespace webview
