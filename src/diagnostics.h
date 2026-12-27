// 本地故障记录。只接受固定事件和数字，不接收异常文本、路径、日志或查询参数。
#pragma once
#include "common.h"
#include <chrono>
#include <exception>

namespace diagnostics {
enum class Event { Start, Close, Exit, Unknown, Crash, Frame, Hang, Resume, Web, Script, Startup };
constexpr const char* labels[] = {"start",           "close-request",   "exit",           "missing-exit",
                                  "native-crash",    "app-frame-rva",   "ui-timeout",     "ui-responsive",
                                  "webview-failure", "script-location", "startup-failure"};
inline HANDLE file = INVALID_HANDLE_VALUE;
inline ULONG64 imageBase, imageEnd;
inline std::atomic<unsigned> lines{};
inline LPTOP_LEVEL_EXCEPTION_FILTER previous;

// 每次只追加一条，异常处理不使用 JSON、堆分配或应用锁。为退出与栈帧预留空间。
void writeEvent(HANDLE out, Event event, DWORD a = 0, DWORD b = 0, DWORD c = 0) {
    SYSTEMTIME t{};
    GetSystemTime(&t);
    char buf[192];
    int n = sprintf_s(buf, "%04u-%02u-%02uT%02u:%02u:%02u.%03uZ %s %s %lu %lu %lu\r\n", t.wYear, t.wMonth,
                      t.wDay, t.wHour, t.wMinute, t.wSecond, t.wMilliseconds, version,
                      labels[static_cast<unsigned>(event)], a, b, c);
    DWORD written;
    if (n > 0)
        WriteFile(out, buf, DWORD(n), &written, nullptr);
}

void record(Event event, DWORD a = 0, DWORD b = 0, DWORD c = 0) {
    if (file != INVALID_HANDLE_VALUE && (event == Event::Exit || lines.fetch_add(1) < 256))
        writeEvent(file, event, a, b, c);
}

// 从故障上下文回溯 x64 栈，只保存本程序内的相对指令偏移，不保存寄存器或栈数据。
LONG WINAPI crash(EXCEPTION_POINTERS* fault) {
    static std::atomic_flag entered{};
    if (!entered.test_and_set()) {
        writeEvent(file, Event::Crash, fault->ExceptionRecord->ExceptionCode, GetCurrentThreadId());
        __try {
            CONTEXT ctx = *fault->ContextRecord;
            for (DWORD i = 0; i < 32 && ctx.Rip; ++i) {
                if (ctx.Rip >= imageBase && ctx.Rip < imageEnd)
                    writeEvent(file, Event::Frame, i, DWORD(ctx.Rip - imageBase));
                DWORD64 base = 0;
                auto entry = RtlLookupFunctionEntry(ctx.Rip, &base, nullptr);
                if (!entry) {
                    ctx.Rip = *reinterpret_cast<DWORD64*>(ctx.Rsp);
                    ctx.Rsp += 8;
                } else {
                    PVOID data = nullptr;
                    DWORD64 frame = 0;
                    RtlVirtualUnwind(UNW_FLAG_NHANDLER, base, ctx.Rip, entry, &ctx, &data, &frame, nullptr);
                }
            }
        } __except (EXCEPTION_EXECUTE_HANDLER) {
        }
    }
    return previous ? previous(fault) : EXCEPTION_CONTINUE_SEARCH;
}

struct Session {
    fs::path path;
    HWND window{};
    HANDLE timer{};
    std::atomic<bool> probing{};
    bool stalled = false;
    DWORD exitStatus = 2; // 0 正常关闭，1 异常展开，2 窗口未就绪。
    int exceptions = std::uncaught_exceptions();

    // 非重入的线程池探测，不在主线程等待。窗口恢复后才允许再次报告超时。
    static void CALLBACK probe(void* context, BOOLEAN) {
        auto& self = *static_cast<Session*>(context);
        if (self.probing.exchange(true))
            return;
        DWORD pid = 0;
        GetWindowThreadProcessId(self.window, &pid);
        if (pid == GetCurrentProcessId() && !IsIconic(self.window)) {
            SetLastError(0);
            auto ok = SendMessageTimeoutW(self.window, WM_NULL, 0, 0, SMTO_BLOCK, 5000, nullptr);
            bool timeout = !ok && GetLastError() == ERROR_TIMEOUT;
            if (timeout != self.stalled) {
                record(timeout ? Event::Hang : Event::Resume);
                self.stalled = timeout;
            }
        }
        self.probing = false;
    }

    void watch(HWND hwnd) {
        window = hwnd;
        if (file != INVALID_HANDLE_VALUE)
            CreateTimerQueueTimer(&timer, nullptr, probe, this, 5000, 5000, WT_EXECUTEDEFAULT);
    }

    explicit Session(const fs::path& root) noexcept {
        try {
            auto dir = root / L"diagnostics";
            fs::create_directories(dir);
            std::vector<fs::path> logs;
            for (const auto& entry : fs::directory_iterator(dir)) {
                auto p = entry.path();
                auto stem = p.stem().wstring();
                if (!stem.starts_with(L"session-") ||
                    stem.find_first_not_of(L"0123456789-", 8) != wstring::npos || !entry.is_regular_file() ||
                    (GetFileAttributesW(p.c_str()) & FILE_ATTRIBUTE_REPARSE_POINT))
                    continue;
                // 活跃窗口持有写句柄，独占打开失败时绝不碰它的记录。
                if (p.extension() == L".running") {
                    auto old =
                        CreateFileW(p.c_str(), FILE_APPEND_DATA, 0, nullptr, OPEN_EXISTING, 0, nullptr);
                    if (old == INVALID_HANDLE_VALUE)
                        continue;
                    writeEvent(old, Event::Unknown);
                    CloseHandle(old);
                    auto done = fs::path(p).replace_extension(L".log");
                    if (!MoveFileW(p.c_str(), done.c_str()))
                        continue;
                    p = done;
                }
                if (p.extension() == L".log")
                    logs.push_back(p);
            }
            std::sort(logs.begin(), logs.end());
            for (size_t i = 10; i < logs.size(); ++i)
                DeleteFileW(logs[i - 10].c_str());
            path = dir / (L"session-" +
                          std::to_wstring(std::chrono::system_clock::now().time_since_epoch().count()) +
                          L"-" + std::to_wstring(GetCurrentProcessId()) + L".running");
            file =
                CreateFileW(path.c_str(), FILE_APPEND_DATA, FILE_SHARE_READ, nullptr, CREATE_NEW, 0, nullptr);
            if (file == INVALID_HANDLE_VALUE)
                return;
            imageBase = reinterpret_cast<ULONG64>(GetModuleHandleW(nullptr));
            auto dos = reinterpret_cast<IMAGE_DOS_HEADER*>(imageBase);
            imageEnd =
                imageBase +
                reinterpret_cast<IMAGE_NT_HEADERS*>(imageBase + dos->e_lfanew)->OptionalHeader.SizeOfImage;
            previous = SetUnhandledExceptionFilter(crash);
            record(Event::Start);
        } catch (...) {
        } // 诊断目录不可写不阻止使用。
    }

    ~Session() {
        if (file == INVALID_HANDLE_VALUE)
            return;
        if (timer)
            DeleteTimerQueueTimer(nullptr, timer, INVALID_HANDLE_VALUE);
        SetUnhandledExceptionFilter(previous);
        record(Event::Exit, std::uncaught_exceptions() > exceptions ? 1 : exitStatus);
        CloseHandle(file);
        file = INVALID_HANDLE_VALUE;
        try {
            MoveFileW(path.c_str(), fs::path(path).replace_extension(L".log").c_str());
        } catch (...) {
        }
    }
};
} // namespace diagnostics
