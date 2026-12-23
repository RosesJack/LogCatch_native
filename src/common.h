// 宿主共享的基础设施，包括字符串转换、配置文件读写、错误本地化和线程队列。
#pragma once
#include <windows.h>
#include <nlohmann/json.hpp>
#include <algorithm>
#include <atomic>
#include <condition_variable>
#include <deque>
#include <filesystem>
#include <fstream>
#include <functional>
#include <mutex>
#include <string>
#include <thread>

using Json = nlohmann::json;
namespace fs = std::filesystem;
using std::string;
using std::wstring;
using Send = std::function<void(string, Json)>;

inline constexpr char version[] = "1.18.25";
inline constexpr wchar_t windowClass[] = L"LogCatchNative";
inline constexpr UINT activateMessage = WM_APP + 4;
inline const Json object = Json::object();
inline const Json array = Json::array();

inline wstring wide(std::string_view value) {
    if (value.empty())
        return {};
    int n = MultiByteToWideChar(CP_UTF8, 0, value.data(), int(value.size()), nullptr, 0);
    wstring out(n, 0);
    MultiByteToWideChar(CP_UTF8, 0, value.data(), int(value.size()), out.data(), n);
    return out;
}

inline string utf8(std::wstring_view value) {
    if (value.empty())
        return {};
    int n = WideCharToMultiByte(CP_UTF8, 0, value.data(), int(value.size()), nullptr, 0, nullptr, nullptr);
    string out(n, 0);
    WideCharToMultiByte(CP_UTF8, 0, value.data(), int(value.size()), out.data(), n, nullptr, nullptr);
    return out;
}

inline string pathText(const fs::path& file) {
    return utf8(file.native());
}

inline string uuid() {
    GUID guid;
    if (FAILED(CoCreateGuid(&guid)))
        throw std::runtime_error("GUID");
    wchar_t buffer[40];
    StringFromGUID2(guid, buffer, 40);
    return utf8(std::wstring_view(buffer + 1, 36));
}

inline string isoTime() {
    SYSTEMTIME t;
    GetSystemTime(&t);
    char out[48];
    sprintf_s(out, "%04d-%02d-%02dT%02d:%02d:%02d.%03dZ", t.wYear, t.wMonth, t.wDay, t.wHour, t.wMinute,
              t.wSecond, t.wMilliseconds);
    return out;
}

inline string dump(const Json& j) {
    return j.dump(-1, ' ', false, Json::error_handler_t::replace);
}

inline Json readJson(const fs::path& path, const Json& fallback = object) {
    std::ifstream in(path, std::ios::binary);
    if (!in)
        return fallback;
    Json value = Json::parse(in, nullptr, false);
    if (value.type() != fallback.type())
        return fallback;
    return value;
}

inline void require(bool ok, const string& message) {
    if (!ok)
        throw std::runtime_error(message);
}

inline void writeText(const fs::path& path, std::string_view contents) {
    auto tmp = path;
    tmp += L"." + wide(uuid()) + L".tmp";
    try {
        std::ofstream file(tmp, std::ios::binary);
        file.exceptions(std::ios::failbit | std::ios::badbit);
        file.write(contents.data(), contents.size());
        file.close();
        if (!MoveFileExW(tmp.c_str(), path.c_str(), MOVEFILE_REPLACE_EXISTING))
            throw std::runtime_error("Cannot save " + pathText(path));
    } catch (...) {
        DeleteFileW(tmp.c_str());
        throw;
    }
}

inline void writeJson(const fs::path& path, const Json& j) {
    writeText(path, dump(j));
}

inline fs::path executable() {
    wchar_t path[32768];
    GetModuleFileNameW(nullptr, path, DWORD(std::size(path)));
    return path;
}

inline string str(const Json& data, const char* key, const string& fallback = "") {
    auto it = data.find(key);
    return it != data.end() && it->is_string() ? it->get<string>() : fallback;
}

inline bool flag(const Json& data, const char* key) {
    auto it = data.find(key);
    return it != data.end() && *it == true;
}

// 资源 110 和 111 分别对应简体中文和英文。每种语言只在首次使用时解析一次。
inline const Json& messages(bool en) {
    auto read = [](int id) {
        auto r = FindResourceW(nullptr, MAKEINTRESOURCEW(id), RT_RCDATA);
        auto p = static_cast<const char*>(LockResource(LoadResource(nullptr, r)));
        return Json::parse(p, p + SizeofResource(nullptr, r));
    };
    if (en) {
        static const auto english = read(111);
        return english;
    }
    static const auto chinese = read(110);
    return chinese;
}

inline string localize(bool en, const string& text) {
    if (text.size() >= 8 && text.starts_with("text"))
        return messages(en).value(text.substr(0, 8), text.substr(0, 8)) + text.substr(8);
    return text;
}

// One thread per independent blocking service. Threads start lazily and drain on shutdown.
class Queue {
    std::mutex mutex;
    std::condition_variable cv;
    std::deque<std::function<void()>> jobs;
    bool quitting = false;
    std::thread thread;

    void run() {
        HRESULT hr = CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);
        for (;;) {
            std::unique_lock lock(mutex);
            cv.wait(lock, [&] { return quitting || !jobs.empty(); });
            if (jobs.empty())
                break;
            auto job = std::move(jobs.front());
            jobs.pop_front();
            lock.unlock();
            try {
                job();
            } catch (const std::exception& e) {
                OutputDebugStringW(wide(e.what()).c_str());
            }
        }
        if (SUCCEEDED(hr))
            CoUninitialize();
    }

public:
    void post(std::function<void()> fn) {
        std::lock_guard lock(mutex);
        if (quitting)
            return;
        if (!thread.joinable())
            thread = std::thread(&Queue::run, this);
        jobs.emplace_back(std::move(fn));
        cv.notify_one();
    }

    void finish() {
        {
            std::lock_guard lock(mutex);
            quitting = true;
            cv.notify_all();
        }
        if (thread.joinable())
            thread.join();
    }

    ~Queue() { finish(); }
};

// Serialize brief settings transactions across project windows.
class SettingsLock {
    HANDLE h = CreateMutexW(nullptr, FALSE, L"Local\\LogCatchNative-settings-v1");

public:
    SettingsLock() {
        DWORD result = WaitForSingleObject(h, 5000);
        if (result != WAIT_OBJECT_0 && result != WAIT_ABANDONED) {
            CloseHandle(h);
            throw std::runtime_error("Settings busy");
        }
    }

    ~SettingsLock() {
        ReleaseMutex(h);
        CloseHandle(h);
    }
};
