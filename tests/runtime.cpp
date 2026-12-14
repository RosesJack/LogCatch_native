// 用模拟回调验证 WebView2 缺失时的决策。--live 只下载并校验微软文件，不执行安装。
#include "runtime.h"
#include <cassert>
#include <iostream>

namespace {
bool verify(const fs::path& path, bool offline) {
    HANDLE file = CreateFileW(path.c_str(), GENERIC_READ, FILE_SHARE_READ, nullptr, OPEN_EXISTING,
                              FILE_ATTRIBUTE_NORMAL, nullptr);
    assert(file != INVALID_HANDLE_VALUE);
    bool ok = webview::trusted(path, file, offline);
    CloseHandle(file);
    return ok;
}
} // namespace

int main(int argc, char** argv) {
    using webview::ensure;
    using webview::Mode;
    const auto ready = [] { return true; };
    const auto missing = [] { return false; };
    const auto noPrompt = [] {
        assert(false);
        return false;
    };
    const auto noInstall = [](bool) {
        assert(false);
        return 0;
    };
    const auto noRetry = [](int) {
        assert(false);
        return false;
    };
    for (auto mode : {Mode::Check, Mode::Launch, Mode::Setup, Mode::Offline})
        assert(ensure(mode, ready, noPrompt, noInstall, noRetry) == 0);
    assert(ensure(Mode::Check, missing, noPrompt, noInstall, noRetry) == ERROR_MOD_NOT_FOUND);
    assert(ensure(Mode::Launch, missing, missing, noInstall, noRetry) == ERROR_CANCELLED);
    assert(ensure(
               Mode::Launch, missing, ready, [](bool) { return ERROR_CANCELLED; }, noRetry) ==
           ERROR_CANCELLED);
    // 验证安装返回成功但复查仍不可用时不能直接放行。
    assert(ensure(
               Mode::Setup, missing, noPrompt, [](bool) { return 0; },
               [](int e) {
                   assert(e == ERROR_MOD_NOT_FOUND);
                   return false;
               }) == ERROR_MOD_NOT_FOUND);
    for (auto mode : {Mode::Launch, Mode::Setup, Mode::Offline}) {
        int installs = 0, confirms = 0, retries = 0;
        auto check = [&] { return installs == 2; };
        auto confirm = [&] {
            ++confirms;
            return true;
        };
        auto install = [&](bool offline) {
            assert(offline == (mode == Mode::Offline));
            return ++installs == 1 ? ERROR_NETWORK_UNREACHABLE : ERROR_SUCCESS;
        };
        auto retry = [&](int code) {
            assert(code == ERROR_NETWORK_UNREACHABLE);
            return ++retries == 1;
        };
        assert(!ensure(mode, check, confirm, install, retry));
        assert(installs == 2 && retries == 1 && confirms == (mode == Mode::Launch ? 1 : 0));
    }
    assert(!verify(executable(), true));
    std::cout << "PASS runtime detection, decline, retry, offline choice and unsigned file rejection\n";
    if (argc == 2 && string(argv[1]) == "--live") {
        auto temp = fs::temp_directory_path() / wide("logcatch-" + uuid() + ".exe");
        int code = webview::download(temp, true, true);
        bool ok = !code && verify(temp, false);
        DeleteFileW(temp.c_str());
        std::cout << "Online download: " << code << ", trusted: " << ok << std::endl;
        if (!ok)
            return 1;
        if (!verify(fs::absolute(L"build/MicrosoftEdgeWebView2RuntimeInstallerX64.exe"), true))
            return 2;
        std::cout << "PASS offline Microsoft signature\n";
    }
}
