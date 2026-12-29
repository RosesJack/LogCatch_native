// 通过模拟设备工具验证管道读取、字符解码和采集停止行为。
#include "devices.h"
#include <windows.h>
#include <atomic>
#include <cassert>
#include <chrono>
#include <filesystem>
#include <future>
#include <fstream>
#include <iostream>
#include <thread>

namespace fs = std::filesystem;
using namespace std::chrono_literals;

// 本测试的副本模拟两个工具。仅在进程自己的临时目录内操作，不访问真实设备。
static void write(std::string_view s, DWORD stream = STD_OUTPUT_HANDLE) {
    DWORD n = 0;
    if (!WriteFile(GetStdHandle(stream), s.data(), static_cast<DWORD>(s.size()), &n, nullptr) ||
        n != s.size())
        ExitProcess(27);
}

static int fake(int argc, wchar_t** argv) {
    std::vector<std::wstring> args(argv + 1, argv + argc);
    if (args == std::vector<std::wstring>{L"devices", L"-l"}) {
        write("List of devices attached\r\nusb1\tdevice product:P model:Pixel\r\nbad offline\r\nusb3 "
              "unauthorized\r\n");
        return 0;
    }
    if (args == std::vector<std::wstring>{L"list", L"targets"}) {
        write("[Empty]\r\n[Info] daemon ready\n  鸿蒙1  \n");
        return 0;
    }
    if (args.size() < 3)
        return 11;
    // 模拟 SDK 解析器，校验输入目录、输出位置和字典参数，输出可按时间筛选的日志。
    if (args.size() == 7 && args[0] == L"parse" && args[1] == L"-i" && args[3] == L"-o" && args[5] == L"-d") {
        if ((!fs::exists(fs::path(args[2]) / L"hilog.001.gz") &&
             fs::path(args[2]).filename() != L"hilog.001.20260101-120000.gz") ||
            fs::path(args[6]).filename() != L"hilog_dict.20260101.zip")
            return 17;
        std::ofstream out(fs::path(args[4]) / "decoded.log");
        out << "2025-01-01 09:00:00.000 before\n2025-01-03 12:00:00.000 decoded\nstack\n2025-01-06 "
               "12:00:00.000 after\n";
        return 0;
    }
    // 两种协议的参数不可混用。模拟安卓厂商目录不存在，回退到标准目录。
    if ((args.size() == 5 && args[0] == L"-s" && args[1] == L"usb1" && args[2] == L"pull" &&
         args[3] == L"/data/misc/logd") ||
        (args.size() == 6 && args[0] == L"-t" && args[1] == L"鸿蒙1" && args[2] == L"file" &&
         args[3] == L"recv" && args[4] == L"/data/log/hilog")) {
        if (args[0] == L"-t") {
            auto parent = fs::path(args.back()) / L"hilog";
            fs::create_directory(parent);
            std::ofstream(parent / L"hilog.001.gz") << "encoded";
            std::ofstream(parent / L"hilog_dict.20260101.zip") << "dictionary";
            return 0;
        }
        std::ofstream out(fs::path(args.back()) / "device.log");
        out << "2025-01-01 09:00:00.000 before\n2025-01-03 12:00:00.000 picked\nstack\n2025-01-06 "
               "12:00:00.000 after\n";
        return 0;
    }
    if (args[2] == L"shell") {
        if (args[1] == L"bad") {
            write("failed", STD_ERROR_HANDLE);
            return 4;
        }
        if (args[1] == L"huge") {
            write(std::string(1048577, ' '));
            return 0;
        }
        if (args[1] != L"usb1" && args[1] != L"字 \" & \\\"x\\")
            return 12;
        if (args != std::vector<std::wstring>{L"-s", args[1], L"shell", L"ps", L"-A", L"-o", L"PID,NAME"})
            return 13;
        write(" PID   NAME\n15 system_server\njunk\n 1200   com.example\n1 invalid item\n");
        return 0;
    }
    if (args == std::vector<std::wstring>{L"-t", L"鸿蒙1", L"hilog"}) {
        write("hello\n");
        Sleep(10000);
        return 0;
    }
    if (args != std::vector<std::wstring>{L"-s", args[1], L"logcat", L"-v", L"threadtime"})
        return 14;
    if (args[1] == L"stream") {
        std::string batch;
        for (int i = 0; i < 1000; ++i)
            batch += "12:34:56.789  1245  2000 W App: 网络请求已发送 abc def ghi 123456789\n";
        for (int i = 0; i < 200; ++i)
            write(batch);
        return 0;
    }
    write("\nfirst\r\n\xE4");
    write(std::string(150000, 'd') + "中文诊断", STD_ERROR_HANDLE);
    write("\xB8\xAD"
          "文\r\n");
    write(std::string(110000, 'x') + "\n");
    write(std::string("\xff") + "tail\n");
    write("最后一行");
    return 18;
}

template <class F> void waitFor(F predicate) {
    auto deadline = std::chrono::steady_clock::now() + 5s;
    while (!predicate()) {
        if (std::chrono::steady_clock::now() > deadline)
            throw std::runtime_error("timeout");
        Sleep(5);
    }
}

template <class F> void rejects(F action) {
    try {
        action();
    } catch (const std::exception&) {
        return;
    }
    throw std::runtime_error("expected failure");
}

int wmain(int argc, wchar_t** argv) {
    if (argc > 1)
        return fake(argc, argv);
    auto base = fs::temp_directory_path() / (L"LogCatch 测试 " + std::to_wstring(GetCurrentProcessId()) +
                                             L"-" + std::to_wstring(GetTickCount64()));
    const auto sdk = base / "sdk", dir = sdk / "toolchains";
    fs::create_directories(dir);

    struct Cleanup {
        fs::path path;

        ~Cleanup() {
            std::error_code ec;
            fs::remove_all(path, ec);
        }
    } cleanup{base};

    fs::copy_file(argv[0], base / "adb.exe");
    fs::copy_file(argv[0], dir / "hdc.exe");
    fs::copy_file(argv[0], dir / "hilogtool.exe");
    SetEnvironmentVariableW(L"PATH", base.c_str());
    SetEnvironmentVariableW(L"HDC_HOME", sdk.c_str());
    for (auto key : {L"ANDROID_HOME", L"ANDROID_SDK_ROOT", L"DEVECO_SDK_HOME", L"OHOS_SDK_HOME"})
        SetEnvironmentVariableW(key, nullptr);

    Json settings{{"language", "en"}, {"adb", "adb"}, {"hdc", "hdc"}};
    std::atomic<unsigned> count{0}, changed{0};
    std::vector<std::string> sample;
    bool reject = false;
    Devices api(
        [&](std::string event, Json) {
            assert(event == "changed");
            ++changed;
        },
        [&](auto lines) {
            assert(!lines.empty() && lines.size() <= 500);
            if (reject)
                throw std::runtime_error("disk full");
            if (sample.size() < 100)
                sample.insert(sample.end(), lines.begin(), lines.end());
            count += static_cast<unsigned>(lines.size());
        });
    api.language(true);
    assert(api.stats().at("source") == "Not connected");
    auto found = api.call("discover-tools", nullptr, settings);
    auto path = [](const std::string& s) { return fs::path(std::u8string(s.begin(), s.end())); };
    assert(fs::equivalent(path(found["adb"]), base / "adb.exe"));
    assert(fs::equivalent(path(found["hdc"]), dir / "hdc.exe"));
    auto devices = api.call("devices", nullptr, settings);
    assert(devices.at("errors").empty() && devices.at("devices").size() == 2);
    auto android = devices["devices"][0], harmony = devices["devices"][1];
    assert(android.at("label") == "Android · usb1 product:P model:Pixel");
    assert(harmony.at("label") == "HarmonyOS NEXT · 鸿蒙1");
    auto processes = api.call("processes", android, settings);
    assert(processes.size() == 2 && processes[0]["pid"] == "1200" && processes[1]["name"] == "system_server");
    std::atomic<bool> closing{false};
    for (bool adb : {true, false}) {
        Json phone = {{"kind", adb ? "adb" : "hdc"}, {"id", adb ? "usb1" : "鸿蒙1"}};
        auto dest = (base / "output.log").u8string();
        Json opts = {{"phone", phone},
                     {"from", 1735776000000ULL},
                     {"to", 1736035200000ULL},
                     {"destination", std::string(dest.begin(), dest.end())},
                     {"autoName", true}};
        auto result = api.exportLogs(opts, settings, [](auto, auto) {}, closing);
        assert(result["count"] == 2 && result["parts"] == 1);
        assert(result["remote"] == (adb ? "/data/misc/logd" : "/data/log/hilog"));
    }
    std::cout << "PASS persisted device logs with time range and continuation lines\n";
    auto dev = [](std::string id) { return Json{{"kind", "adb"}, {"id", id}}; };
    assert(api.call("processes", dev("字 \" & \\\"x\\"), settings) == processes);
    for (auto id : {"-s", "bad", "huge", "", "bad\nid"})
        rejects([&] { api.call("processes", dev(id), settings); });
    rejects([&] { api.call("start", dev("-invalid"), settings); });

    api.call("start", android, settings);
    waitFor([&] { return !api.running() && changed > 0; });
    auto stats = api.stats();
    assert(stats["source"] == "Device stream ended (18)");
    assert(stats["error"].get<std::string>().ends_with("中文诊断"));
    assert(sample.size() == 8 && sample.front().ends_with("LogCatch: ▶ Live capture started · Android · Pixel · usb1"));
    assert(sample.back().ends_with("LogCatch: ■ Live capture stopped · Android · Pixel · usb1"));
    sample.pop_back();
    sample.erase(sample.begin());
    assert(sample.size() == 6 && sample[0].empty() && sample[1] == "first" && sample[2] == "中文");
    assert(sample[3] == std::string(16384, 'x') + " …[line truncated]");
    assert(sample[4] == "�tail" && sample[5] == "最后一行");
    api.stop();

    count = 0;
    sample.clear();
    api.call("start", harmony, settings);
    auto probe = std::async(std::launch::async,
                            [&, copy = settings]() mutable { return api.call("devices", nullptr, copy); });
    waitFor([&] { return count.load() > 0; });
    assert(api.running() && api.stats()["source"] == harmony["label"]);
    auto start = GetTickCount64();
    api.stop();
    assert(!api.running() && GetTickCount64() - start < 1500);
    assert(api.stats()["source"] == "Stopped");
    assert(sample.front().ends_with("Live capture started · HarmonyOS NEXT · 鸿蒙1"));
    assert(sample.back().ends_with("Live capture stopped · HarmonyOS NEXT · 鸿蒙1"));
    assert(probe.get() == devices);

    count = 0;
    sample.clear();
    api.call("start", {{"kind", "demo"}}, settings);
    waitFor([&] { return count.load() >= 200; });
    api.stop();
    auto stopped = count.load();
    Sleep(160);
    assert(count.load() == stopped && stopped % 100 == 2 && changed > 0);
    assert(sample.at(3).ends_with("1203  E  error: connection timeout  trace=3"));

    count = 0;
    start = GetTickCount64();
    api.call("start", dev("stream"), settings);
    waitFor([&] { return !api.running(); });
    assert(count == 200002);
    std::cout << "pipe + decoder: " << count << " rows in " << GetTickCount64() - start << " ms\n";
    api.stop();
    reject = true;
    api.call("start", harmony, settings);
    waitFor([&] { return !api.running(); });
    assert(api.stats()["error"] == "disk full");
    api.stop();
    std::cout << "PASS devices\n";
}
