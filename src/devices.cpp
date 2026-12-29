// 发现 adb 和 hdc，管理工具子进程，将管道输出拆成完整日志行后批量提交。
#include "devices.h"

#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#include <algorithm>
#include <array>
#include <atomic>
#include <cstdio>
#include <deque>
#include <filesystem>
#include <future>
#include <mutex>
#include <stdexcept>
#include <string_view>
#include <thread>

namespace {
namespace fs = std::filesystem;
using namespace std::string_literals;
using std::runtime_error;
using std::string;
using std::string_view;
using std::wstring;
using std::wstring_view;

wstring wide(string_view text) {
    if (text.empty())
        return {};
    const auto n = static_cast<int>(text.size());
    wstring out(MultiByteToWideChar(CP_UTF8, 0, text.data(), n, nullptr, 0), 0);
    MultiByteToWideChar(CP_UTF8, 0, text.data(), n, out.data(), static_cast<int>(out.size()));
    return out;
}

string utf8(wstring_view text) {
    if (text.empty())
        return {};
    const auto n = static_cast<int>(text.size());
    string out(WideCharToMultiByte(CP_UTF8, 0, text.data(), n, nullptr, 0, nullptr, nullptr), 0);
    WideCharToMultiByte(CP_UTF8, 0, text.data(), n, out.data(), static_cast<int>(out.size()), nullptr,
                        nullptr);
    return out;
}

[[noreturn]] void fail(DWORD error = GetLastError()) {
    wchar_t message[512]{};
    FormatMessageW(FORMAT_MESSAGE_FROM_SYSTEM | FORMAT_MESSAGE_IGNORE_INSERTS, nullptr, error, 0, message,
                   512, nullptr);
    throw runtime_error("Win32 " + std::to_string(error) + " " + utf8(message));
}

string field(const Json& obj, const char* key) {
    auto it = obj.find(key);
    return it != obj.end() && it->is_string() ? it->get<string>() : string();
}

wstring env(const wchar_t* key) {
    const DWORD size = GetEnvironmentVariableW(key, nullptr, 0);
    if (!size)
        return {};
    wstring value(size, L'\0');
    DWORD n = GetEnvironmentVariableW(key, value.data(), size);
    if (n >= size)
        return {};
    value.resize(n);
    return value;
}

bool executable(const fs::path& file) {
    if (!file.is_absolute() || _wcsicmp(file.extension().c_str(), L".exe") != 0 ||
        file.native().find(L'\0') != wstring::npos)
        return false;
    const auto attr = GetFileAttributesW(file.c_str());
    return attr != INVALID_FILE_ATTRIBUTES && !(attr & FILE_ATTRIBUTE_DIRECTORY);
}

struct Tools {
    fs::path adb, hdc;

    bool complete() const { return !adb.empty() && !hdc.empty(); }

    void check(const fs::path& dir) {
        if (!dir.is_absolute())
            return; // 不按进程当前目录隐式解析可执行文件。
        if (adb.empty() && executable(dir / L"adb.exe"))
            adb = dir / L"adb.exe";
        if (hdc.empty() && executable(dir / L"hdc.exe"))
            hdc = dir / L"hdc.exe";
    }

    void locate() {
        auto path = env(L"PATH");
        for (size_t i = 0; i < path.size() && !complete();) {
            auto end = path.find(L';', i);
            auto dir = path.substr(i, end - i);
            if (dir.size() >= 2 && dir.front() == L'"' && dir.back() == L'"')
                dir = dir.substr(1, dir.size() - 2);
            check(dir);
            if (end == wstring::npos)
                break;
            i = end + 1;
        }
        if (complete())
            return;

        std::deque<std::pair<fs::path, int>> dirs;
        auto add = [&](fs::path dir) {
            if (dir.is_absolute() && std::none_of(dirs.begin(), dirs.end(), [&](const auto& item) {
                    return _wcsicmp(dir.c_str(), item.first.c_str()) == 0;
                }))
                dirs.emplace_back(std::move(dir), 0);
        };
        for (auto key :
             {L"ANDROID_HOME", L"ANDROID_SDK_ROOT", L"HDC_HOME", L"DEVECO_SDK_HOME", L"OHOS_SDK_HOME"})
            add(env(key));
        const fs::path local(env(L"LOCALAPPDATA")), program(env(L"ProgramFiles"));
        add(local / L"Android/Sdk");
        add(local / L"Huawei/Sdk");
        add(fs::path(env(L"USERPROFILE")) / L"Huawei/Sdk");
        add(program / L"Huawei");
        add(program / L"DevEco Studio");
        for (auto dir : {L"D:\\androidSDK", L"D:\\DevEco Studio", L"D:\\Huawei", L"C:\\HarmonyOS"})
            add(dir);

        // 避免全盘搜索，跳过联接点，沿用原版目录深度与条目预算。
        int budget = 20000;
        while (!dirs.empty() && budget > 0 && !complete()) {
            auto [dir, depth] = std::move(dirs.front());
            dirs.pop_front();
            WIN32_FIND_DATAW entry{};
            auto search = FindFirstFileExW((dir / L"*").c_str(), FindExInfoBasic, &entry,
                                           FindExSearchNameMatch, nullptr, FIND_FIRST_EX_LARGE_FETCH);
            if (search == INVALID_HANDLE_VALUE)
                continue;
            do {
                const auto name = entry.cFileName;
                if (wcscmp(name, L".") == 0 || wcscmp(name, L"..") == 0)
                    continue;
                --budget;
                if (entry.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) {
                    if (depth >= 6 || (entry.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT))
                        continue;
                    if (_wcsicmp(name, L"node_modules") && _wcsicmp(name, L".git") &&
                        _wcsicmp(name, L"cache") && _wcsicmp(name, L"logs"))
                        dirs.emplace_back(dir / name, depth + 1);
                } else {
                    if (adb.empty() && !_wcsicmp(name, L"adb.exe"))
                        adb = dir / name;
                    if (hdc.empty() && !_wcsicmp(name, L"hdc.exe"))
                        hdc = dir / name;
                }
            } while (budget > 0 && !complete() && FindNextFileW(search, &entry));
            FindClose(search);
        }
        adb.make_preferred();
        hdc.make_preferred();
    }
};

// 用 CreateProcessW 的 lpApplicationName 指定实际程序。参数按 Windows CRT 的
// 反斜杠及引号规则分别转义，不经 cmd、PowerShell 或其他命令解释器。
wstring quote(wstring_view arg) {
    wstring result = L"\"";
    size_t slashes = 0;
    for (wchar_t ch : arg) {
        if (ch == L'\\') {
            ++slashes;
            continue;
        }
        result.append(ch == L'"' ? 2 * slashes + 1 : slashes, L'\\');
        result.push_back(ch);
        slashes = 0;
    }
    result.append(2 * slashes, L'\\');
    result.push_back(L'"');
    return result;
}

struct Handle {
    HANDLE value = nullptr;
    Handle() = default;

    explicit Handle(HANDLE h) { reset(h); }

    Handle(const Handle&) = delete;

    ~Handle() {
        if (value)
            CloseHandle(value);
    }

    operator HANDLE() const { return value; }

    void reset(HANDLE h) {
        if (!h || h == INVALID_HANDLE_VALUE)
            fail();
        if (value)
            CloseHandle(value);
        value = h;
    }
};

// 匿名管道不支持重叠 I/O。每个输出通道只保留一个待完成读，线程可同时等
// 两个输出流、子进程和停止事件，空闲时不轮询，不受 stderr 满管影响。
struct Pipe {
    Handle reader, ready{CreateEventW(nullptr, TRUE, FALSE, nullptr)};
    OVERLAPPED op{};
    std::array<char, 65536> bytes;
    bool pending = false;

    void open(Handle& writer, SECURITY_ATTRIBUTES& inherit) {
        static std::atomic<unsigned> serial{0};
        auto name = L"\\\\.\\pipe\\LogCatch.Native."s + std::to_wstring(GetCurrentProcessId()) + L"." +
                    std::to_wstring(++serial);
        reader.reset(CreateNamedPipeW(
            name.c_str(), PIPE_ACCESS_INBOUND | FILE_FLAG_OVERLAPPED | FILE_FLAG_FIRST_PIPE_INSTANCE,
            PIPE_TYPE_BYTE | PIPE_REJECT_REMOTE_CLIENTS, 1, 0, static_cast<DWORD>(bytes.size()), 0, nullptr));
        writer.reset(CreateFileW(name.c_str(), GENERIC_WRITE, 0, &inherit, OPEN_EXISTING,
                                 FILE_ATTRIBUTE_NORMAL, nullptr));
        op.hEvent = ready;
        next();
    }

    void next() {
        ResetEvent(ready);
        pending = ReadFile(reader, bytes.data(), static_cast<DWORD>(bytes.size()), nullptr, &op) ||
                  GetLastError() == ERROR_IO_PENDING;
        if (!pending && GetLastError() != ERROR_BROKEN_PIPE)
            fail();
    }

    string_view read() {
        DWORD n = 0;
        pending = false;
        if (!GetOverlappedResult(reader, &op, &n, FALSE) && GetLastError() != ERROR_BROKEN_PIPE)
            fail();
        return {bytes.data(), n};
    }

    ~Pipe() {
        if (pending) {
            CancelIoEx(reader, &op);
            DWORD ignored;
            GetOverlappedResult(reader, &op, &ignored, TRUE);
        }
    }
};

// 限制子进程可继承的句柄，防止其他采集进程持有管道写端，导致停止时读端等不到 EOF。
struct AttributeList {
    std::vector<unsigned char> storage;
    LPPROC_THREAD_ATTRIBUTE_LIST list;

    AttributeList() {
        SIZE_T size = 0;
        InitializeProcThreadAttributeList(nullptr, 1, 0, &size);
        storage.resize(size);
        list = reinterpret_cast<LPPROC_THREAD_ATTRIBUTE_LIST>(storage.data());
        if (!InitializeProcThreadAttributeList(list, 1, 0, &size))
            fail();
    }

    ~AttributeList() { DeleteProcThreadAttributeList(list); }
};

struct Child {
    Handle process;
    Pipe pipes[2];

    Child(const fs::path& exe, const std::vector<wstring>& args) {
        if (!executable(exe))
            fail(ERROR_FILE_NOT_FOUND);
        auto cmd = quote(exe.native());
        for (const auto& arg : args)
            cmd += L" " + quote(arg);
        SECURITY_ATTRIBUTES inherit{sizeof(SECURITY_ATTRIBUTES), nullptr, TRUE};
        Handle input(CreateFileW(L"NUL", GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE, &inherit,
                                 OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr));
        Handle out, err;
        pipes[0].open(out, inherit);
        pipes[1].open(err, inherit);
        HANDLE handles[] = {input, out, err};
        AttributeList allowed;
        if (!UpdateProcThreadAttribute(allowed.list, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, handles,
                                       sizeof(handles), nullptr, nullptr))
            fail();
        STARTUPINFOEXW info{};
        info.StartupInfo.cb = sizeof(info);
        info.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
        info.StartupInfo.hStdInput = input;
        info.StartupInfo.hStdOutput = out;
        info.StartupInfo.hStdError = err;
        info.lpAttributeList = allowed.list;
        PROCESS_INFORMATION pi{};
        if (!CreateProcessW(exe.c_str(), cmd.data(), nullptr, nullptr, TRUE,
                            CREATE_NO_WINDOW | EXTENDED_STARTUPINFO_PRESENT, nullptr, nullptr,
                            &info.StartupInfo, &pi))
            fail();
        CloseHandle(pi.hThread);
        process.reset(pi.hProcess);
    }

    void terminate() const {
        if (WaitForSingleObject(process, 0) == WAIT_TIMEOUT) {
            TerminateProcess(process, ERROR_CANCELLED);
            WaitForSingleObject(process, 1000);
        }
    }

    ~Child() { terminate(); }

    DWORD run(HANDLE stop, const std::function<void(int, string_view)>& consume,
              const std::function<DWORD()>& timeout) {
        bool ended = false;
        for (;;) {
            HANDLE handles[4];
            DWORD count = 0;
            if (stop)
                handles[count++] = stop;
            if (!ended)
                handles[count++] = process;
            for (auto& p : pipes)
                if (p.pending)
                    handles[count++] = p.ready;
            const auto delay = ended ? 0 : timeout();
            DWORD result = count ? WaitForMultipleObjects(count, handles, FALSE, delay) : WAIT_TIMEOUT;
            if (result == WAIT_FAILED)
                fail();
            if (result == WAIT_TIMEOUT) {
                if (ended)
                    break;
                continue;
            }
            if (stop && result == WAIT_OBJECT_0) {
                terminate();
                stop = nullptr;
                ended = true;
            }
            if (!ended && WaitForSingleObject(process, 0) == WAIT_OBJECT_0)
                ended = true;
            for (int i = 0; i < 2; ++i) {
                auto& pipe = pipes[i];
                if (!pipe.pending || WaitForSingleObject(pipe.ready, 0) != WAIT_OBJECT_0)
                    continue;
                auto data = pipe.read();
                if (!data.empty()) {
                    consume(i, data);
                    pipe.next();
                }
            }
        }
        DWORD code = 0;
        if (!GetExitCodeProcess(process, &code))
            fail();
        return code;
    }
};

string runTool(const fs::path& exe, const std::vector<wstring>& args, bool transfer = false,
               const std::atomic<bool>* closing = nullptr) {
    try {
        auto child = std::make_unique<Child>(exe, args);
        string output[2];
        auto expires = GetTickCount64() + (transfer ? 600000 : 8000);
        auto code = child->run(
            nullptr,
            [&](int i, string_view chunk) {
                if (transfer && output[i].size() > 65536)
                    output[i].clear();
                if (output[i].size() + chunk.size() > 1048576)
                    fail(ERROR_BUFFER_OVERFLOW);
                output[i].append(chunk);
            },
            [&]() {
                auto now = GetTickCount64();
                if (closing && *closing)
                    fail(ERROR_CANCELLED);
                if (now >= expires)
                    fail(ERROR_TIMEOUT);
                return static_cast<DWORD>(std::min<ULONGLONG>(expires - now, closing ? 250 : 8000));
            });
        if (code)
            throw runtime_error(output[1].empty() ? "exit " + std::to_string(code) : utf8(wide(output[1])));
        return utf8(wide(output[0]));
    } catch (const std::exception& e) {
        throw runtime_error(utf8(exe.native()) + ": " + e.what());
    }
}

string_view trim(string_view text) {
    constexpr auto ws = " \t\r\n\f\v";
    auto pos = text.find_first_not_of(ws);
    if (pos == string_view::npos)
        return {};
    return text.substr(pos, text.find_last_not_of(ws) + 1 - pos);
}

string_view token(string_view& line) {
    auto end = line.find_first_of(" \t");
    auto value = line.substr(0, end);
    line = end == string_view::npos ? string_view() : trim(line.substr(end));
    return value;
}

template <class F> void forLines(string_view text, F func) {
    while (!text.empty()) {
        auto end = text.find('\n');
        auto line = trim(text.substr(0, end));
        if (!line.empty())
            func(line);
        if (end == string_view::npos)
            break;
        text.remove_prefix(end + 1);
    }
}

Json listDevices(const Tools& tools, bool en) {
    Json devices = Json::array(), errors = Json::array();
    auto probe = [&](const fs::path& path, bool adb) {
        if (path.empty())
            throw runtime_error(string(adb ? "adb" : "hdc") + (en ? ".exe not found" : ".exe 未找到"));
        return adb ? runTool(path, {L"devices", L"-l"}) : runTool(path, {L"list", L"targets"});
    };
    auto android = std::async(std::launch::async, probe, tools.adb, true);
    auto harmony = std::async(std::launch::async, probe, tools.hdc, false);
    for (auto* result : {&android, &harmony}) {
        try {
            forLines(result->get(), [&](string_view line) {
                if (result == &android) {
                    auto id = token(line);
                    if (token(line) != "device")
                        return;
                    devices.push_back({{"kind", "adb"},
                                       {"id", id},
                                       {"label", "Android · " + string(id) + " " + string(line)}});
                } else if (line.front() != '[' && line.find("Empty") == string_view::npos) {
                    devices.push_back(
                        {{"kind", "hdc"}, {"id", line}, {"label", "HarmonyOS NEXT · " + string(line)}});
                }
            });
        } catch (const std::exception& e) {
            errors.push_back(e.what());
        }
    }
    return {{"devices", devices}, {"errors", errors}};
}

Json parseProcesses(string_view text) {
    std::vector<std::pair<wstring, string_view>> items;
    forLines(text, [&](string_view line) {
        auto pid = token(line);
        auto name = token(line);
        if (pid.find_first_not_of("0123456789") == string_view::npos && !name.empty() && line.empty())
            items.emplace_back(wide(name), pid);
    });
    std::stable_sort(items.begin(), items.end(), [](const auto& a, const auto& b) {
        return CompareStringEx(LOCALE_NAME_USER_DEFAULT, SORT_STRINGSORT, a.first.c_str(), -1,
                               b.first.c_str(), -1, nullptr, nullptr, 0) == CSTR_LESS_THAN;
    });
    auto rows = Json::array();
    for (const auto& [name, pid] : items)
        rows.push_back({{"pid", pid}, {"name", utf8(name)}});
    return rows;
}

// 先在 UTF-8 上分行。仅对过长、编码损坏的行做 UTF-16 转换，限制按 JS
// 字符串长度计算，避免跨管道读切开的多字节字符被替换成乱码。
// 一次管道读取可能停在 UTF-8 字符或一行的中间。pending 跨批次保留未完成的内容。
class Decoder {
    static constexpr size_t maxUnits = 16384;
    static constexpr size_t maxBytes = 3 * maxUnits + 4;
    string pending;
    bool english;

    void finish(string_view raw, bool complete) {
        string line;
        if (raw.size() <= maxUnits &&
            (raw.empty() || MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, raw.data(),
                                                static_cast<int>(raw.size()), nullptr, 0))) {
            if (complete)
                while (!raw.empty() && (raw.back() == '\r' || raw.back() == '\n'))
                    raw.remove_suffix(1);
            line.assign(raw);
        } else {
            auto decoded = wide(raw);
            const bool truncated = decoded.size() > maxUnits;
            if (truncated)
                decoded.resize(maxUnits);
            if (complete)
                while (!decoded.empty() && (decoded.back() == L'\r' || decoded.back() == L'\n'))
                    decoded.pop_back();
            line = utf8(decoded);
            if (truncated)
                line += english ? " …[line truncated]" : " …[单行已截断]";
        }
        batchBytes += line.size();
        lines.push_back(std::move(line));
    }

public:
    size_t batchBytes = 0;
    std::vector<string> lines;

    explicit Decoder(bool english) : english(english) {}

    template <class Flush> void push(string_view data, Flush flush) {
        while (!data.empty()) {
            auto end = data.find('\n');
            if (end == string_view::npos) {
                pending.append(data.substr(0, maxBytes - pending.size()));
                return;
            }
            if (pending.empty()) {
                finish(data.substr(0, std::min(end + 1, maxBytes)), true);
            } else {
                pending.append(data.substr(0, std::min(end + 1, maxBytes - pending.size())));
                finish(pending, true);
                pending.clear();
            }
            if (lines.size() >= 500 || batchBytes >= 1048576)
                flush();
            data.remove_prefix(end + 1);
        }
    }

    void end() {
        if (!pending.empty())
            finish(pending, false);
    }
};
} // namespace

struct Devices::Impl {
    Send send;
    Append append;
    std::mutex lifecycle, state, discovery;
    Handle cancel{CreateEventW(nullptr, TRUE, FALSE, nullptr)};
    std::thread worker;
    std::atomic<bool> active{false}, english{false};
    std::atomic<size_t> queued{0};
    enum class Status { idle, stopped, demo, live, ended };
    Status status = Status::idle;
    string label, error;
    DWORD exitCode = 0;
    Tools cached;
    bool discovered = false;

    Impl(Send send, Append append) : send(std::move(send)), append(std::move(append)) {}

    Tools find(Json& settings, bool force) {
        Tools paths{wide(field(settings, "adb")), wide(field(settings, "hdc"))};
        if (!executable(paths.adb))
            paths.adb.clear();
        if (!executable(paths.hdc))
            paths.hdc.clear();
        if (!paths.complete()) {
            std::lock_guard guard(discovery);
            if (!force && discovered) {
                if (paths.adb.empty() && executable(cached.adb))
                    paths.adb = cached.adb;
                if (paths.hdc.empty() && executable(cached.hdc))
                    paths.hdc = cached.hdc;
            } else {
                paths.locate();
                cached = paths;
                discovered = true;
            }
        }
        if (!paths.adb.empty())
            settings["adb"] = utf8(paths.adb.native());
        if (!paths.hdc.empty())
            settings["hdc"] = utf8(paths.hdc.native());
        return paths;
    }

    Json stats() {
        std::lock_guard guard(state);
        string source;
        const bool en = english;
        switch (status) {
        case Status::idle:
            source = en ? "Not connected" : "未连接";
            break;
        case Status::stopped:
            source = en ? "Stopped" : "已停止";
            break;
        case Status::demo:
            source = en ? "Demo · about 1,000 lines/second" : "演示数据 · 约 1,000 行/秒";
            break;
        case Status::live:
            source = label;
            break;
        case Status::ended:
            source = (en ? "Device stream ended (" : "设备流已结束 (") + std::to_string(exitCode) + ")";
            break;
        }
        return {{"running", active.load()}, {"queued", queued.load()}, {"source", source}, {"error", error}};
    }

    void stop() {
        SetEvent(cancel);
        if (worker.joinable())
            worker.join();
        std::lock_guard guard(state);
        status = Status::stopped;
    }

    // Engine::ingest 在写入成功后统一节流发送 changed，避免一次入库触发两次刷新。
    void publish(std::vector<string> lines) {
        queued = lines.size();
        append(std::move(lines));
        queued = 0;
    }

    // 在同一采集线程中写入首尾标记，PID/TID 以 0 区分设备进程，时间使用电脑本地时钟。
    void captureMarker(bool begin, bool en, const string& source) {
        SYSTEMTIME t;
        GetLocalTime(&t);
        char header[80];
        std::snprintf(header, sizeof(header), "%02d-%02d %02d:%02d:%02d.%03d  0  0  I  LogCatch: ",
                      t.wMonth, t.wDay, t.wHour, t.wMinute, t.wSecond, t.wMilliseconds);
        const char* message = begin ? (en ? "▶ Live capture started" : "▶ 已开始采集实时日志")
                                    : (en ? "■ Live capture stopped" : "■ 已停止采集实时日志");
        publish({string(header) + message + " · " + source});
    }

    void demo() {
        static constexpr const char* tags[] = {"ActivityManager: activity resumed",
                                               "Network: request completed in 28ms",
                                               "RenderThread: frame rendered", "error: connection timeout",
                                               "System: background service running"};
        unsigned long long n = 0;
        ULONGLONG target = GetTickCount64();
        for (;;) {
            target += 100;
            const auto now = GetTickCount64();
            if (WaitForSingleObject(cancel, now < target ? static_cast<DWORD>(target - now) : 0) !=
                WAIT_TIMEOUT)
                break;
            if (now > target)
                target = now; // 慢磁盘恢复后不突发补发。
            SYSTEMTIME t;
            GetSystemTime(&t);
            std::vector<string> batch;
            batch.reserve(100);
            for (int i = 0; i < 100; ++i) {
                ++n;
                char line[192];
                const auto size = std::snprintf(
                    line, sizeof(line), "%02d:%02d:%02d.%03d  %d  %c  %s  trace=%llu", t.wHour, t.wMinute,
                    t.wSecond, t.wMilliseconds, 1200 + int(n % 8), n % 5 == 3 ? 'E' : 'I', tags[n % 5], n);
                batch.emplace_back(line, size);
            }
            publish(std::move(batch));
        }
    }

    DWORD stream(Child& child) {
        Decoder decoder(english);
        ULONGLONG deadline = 0;
        auto flush = [&] {
            if (decoder.lines.empty())
                return;
            publish(std::move(decoder.lines));
            decoder.lines.clear();
            decoder.batchBytes = 0;
            deadline = 0;
        };
        string diagnostic;
        DWORD code = child.run(
            cancel,
            [&](int i, string_view data) {
                if (i == 0) {
                    decoder.push(data, flush);
                } else {
                    diagnostic += data;
                    if (diagnostic.size() > 6000)
                        diagnostic.erase(0, diagnostic.size() - 6000);
                    auto tail = wide(diagnostic);
                    if (tail.size() > 1500)
                        tail.erase(0, tail.size() - 1500);
                    std::lock_guard guard(state);
                    error = utf8(tail);
                }
            },
            [&]() -> DWORD {
                if (decoder.lines.empty())
                    return INFINITE;
                auto now = GetTickCount64();
                if (!deadline)
                    deadline = now + 12;
                if (now < deadline)
                    return static_cast<DWORD>(deadline - now);
                flush();
                return INFINITE;
            });
        decoder.end();
        flush();
        return code;
    }

    void start(std::unique_ptr<Child> child, const string& name, string source) {
        std::lock_guard guard(lifecycle);
        stop();
        ResetEvent(cancel);
        {
            std::lock_guard lock(state);
            error.clear();
            label = name;
            status = child ? Status::live : Status::demo;
            active = true;
        }
        try {
            // 固定本轮设备信息，断开连接或刷新设备列表后仍能写出对应的停止标记。
            worker = std::thread([this, child = std::move(child), source = std::move(source)]() mutable {
                DWORD code = 0;
                try {
                    const bool en = english.load();
                    captureMarker(true, en, source);
                    if (child)
                        code = stream(*child);
                    else
                        demo();
                    // stream 已刷新解码器中的末行。手动停止和设备流自然结束共用此出口。
                    captureMarker(false, en, source);
                } catch (const std::exception& e) {
                    std::lock_guard lock(state);
                    error = e.what();
                    code = 1;
                }
                child.reset();
                {
                    std::lock_guard lock(state);
                    exitCode = code;
                    status = Status::ended;
                    queued = 0;
                    active = false;
                }
                if (WaitForSingleObject(cancel, 0) == WAIT_TIMEOUT) {
                    try {
                        send("changed", nullptr);
                    } catch (...) {
                    }
                }
            });
        } catch (...) {
            std::lock_guard lock(state);
            active = false;
            status = Status::stopped;
            throw;
        }
    }
};

Devices::Devices(Send send, Append append)
    : impl_(std::make_unique<Impl>(std::move(send), std::move(append))) {
}

Devices::~Devices() {
    stop();
}

void Devices::language(bool english) {
    impl_->english = english;
}

bool Devices::running() const {
    return impl_->active;
}

Json Devices::stats() const {
    return impl_->stats();
}

void Devices::stop() {
    std::lock_guard guard(impl_->lifecycle);
    impl_->stop();
}

Json Devices::call(const string& name, const Json& data, Json& settings, const std::atomic<bool>* closing) {
    const bool en =
        settings.contains("language") ? field(settings, "language") == "en" : impl_->english.load();
    if (name == "stop") {
        stop();
        return nullptr;
    }
    if (name == "discover-tools") {
        auto tools = impl_->find(settings, true);
        return {{"adb", tools.adb.empty() ? Json(nullptr) : settings.at("adb")},
                {"hdc", tools.hdc.empty() ? Json(nullptr) : settings.at("hdc")}};
    }
    if (name == "devices")
        return listDevices(impl_->find(settings, false), en);
    // NEXT 的编码日志必须使用 SDK 解析。只从已配置的 SDK 或绝对 PATH 目录寻找工具。
    if (name == "parse-hilog") {
        fs::path tool(wide(field(settings, "hilogTool")));
        if (tool.empty()) {
            const auto hdc = fs::path(wide(field(settings, "hdc"))).parent_path();
            auto probe = [&](const fs::path& dir) {
                auto candidate = dir / L"hilogtool.exe";
                if (tool.empty() && executable(candidate))
                    tool = candidate;
            };
            probe(hdc);
            probe(hdc.parent_path().parent_path() / L"hms/toolchains");
            for (auto key : {L"DEVECO_SDK_HOME", L"OHOS_SDK_HOME"}) {
                probe(fs::path(env(key)) / L"default/hms/toolchains");
                probe(fs::path(env(key)) / L"hms/toolchains");
            }
            auto paths = env(L"PATH");
            for (size_t i = 0; i < paths.size() && tool.empty();) {
                auto end = paths.find(L';', i);
                probe(paths.substr(i, end - i));
                if (end == wstring::npos)
                    break;
                i = end + 1;
            }
        }
        if (!executable(tool) || _wcsicmp(tool.filename().c_str(), L"hilogtool.exe"))
            throw runtime_error(en ? "Select the SDK hilogtool.exe in Preferences."
                                   : "请在偏好设置中选择 HarmonyOS SDK 的 hilogtool.exe。");
        runTool(tool,
                {L"parse", L"-i", wide(field(data, "input")), L"-o", wide(field(data, "output")), L"-d",
                 wide(field(data, "dict"))},
                true, closing);
        return true;
    }
    if (name != "start" && name != "processes" && name != "pull-logs")
        throw runtime_error(en ? "Invalid tool" : "无效工具");
    auto kind = field(data, "kind");
    auto id = field(data, "id");
    if (name == "start") {
        language(en);
        if (kind == "demo") {
            impl_->start(nullptr, {}, en ? "Demo" : "演示日志");
            return nullptr;
        }
    }
    if ((kind != "adb" && kind != "hdc") || id.empty() || id.front() == '-' ||
        id.find_first_of("\r\n\0", 0, 3) != string::npos) {
        if (name == "processes")
            throw runtime_error(en ? "Select a device first" : "请先选择设备");
        throw runtime_error(en ? "Select a valid device" : "请选择有效设备");
    }
    auto tools = impl_->find(settings, false);
    bool adb = kind == "adb";
    const auto& exe = adb ? tools.adb : tools.hdc;
    if (exe.empty())
        throw runtime_error(kind + (en ? ".exe not found" : ".exe 未找到"));
    // 按连接协议选择工具。设备参数和路径分别传递，不拼接设备端 shell 命令。
    if (name == "pull-logs") {
        auto remote = field(data, "remote");
        auto dest = wide(field(data, "local"));
        if (!(remote == "/data/misc/logd" || remote.starts_with("/data/log/")) ||
            remote.find("..") != string::npos || remote.size() > 240 ||
            remote.find_first_not_of("/abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_.-") !=
                string::npos)
            throw runtime_error(en ? "Invalid device log path" : "手机日志路径无效");
        auto args = adb ? std::vector<wstring>{L"-s", wide(id), L"pull", wide(remote), dest}
                        : std::vector<wstring>{L"-t", wide(id), L"file", L"recv", wide(remote), dest};
        auto output = runTool(exe, args, true, closing);
        if (output.find("[Fail]") != string::npos || output.find("Permission denied") != string::npos)
            throw runtime_error(output.substr(0, 300));
        return true;
    }
    if (name == "processes") {
        return parseProcesses(
            runTool(exe, {adb ? L"-s" : L"-t", wide(id), L"shell", L"ps", L"-A", L"-o", L"PID,NAME"}));
    }
    std::vector<wstring> args = adb ? std::vector<wstring>{L"-s", wide(id), L"logcat", L"-v", L"threadtime"}
                                    : std::vector<wstring>{L"-t", wide(id), L"hilog"};
    auto label = field(data, "label");
    // 按采集协议区分系统，优先显示型号，并保留连接标识以区分同型号设备。
    string source = adb ? "Android · " : (en ? "HarmonyOS NEXT · " : "鸿蒙 HarmonyOS NEXT · ");
    if (adb) {
        const auto pos = label.find("model:");
        if (pos != string::npos) {
            string_view rest(label);
            rest.remove_prefix(pos + 6);
            const auto model = token(rest);
            if (!model.empty() && model != id)
                source += string(model) + " · ";
        }
    }
    source += id;
    impl_->start(std::make_unique<Child>(exe, args), label.empty() ? id : label, std::move(source));
    return nullptr;
}
