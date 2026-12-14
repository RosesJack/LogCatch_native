// 从原生版 GitHub Releases 获取更新，按安装类型选择文件并校验下载结果。
#include "updates.h"
#include <winhttp.h>
#include <bcrypt.h>
#include <shellapi.h>
#include <array>
#include <charconv>
#include <stdexcept>

#pragma comment(lib, "winhttp.lib")
#pragma comment(lib, "bcrypt.lib")

extern fs::path pickSave(HWND hwnd, const wstring& filename);

namespace {
constexpr uint64_t maxPackage = 2ull << 30;
constexpr auto releases = "https://github.com/RosesJack/LogCatch_native/releases";
using Version = std::array<uint64_t, 3>;

Version parse(std::string_view value) {
    if (value.starts_with('v'))
        value.remove_prefix(1);
    Version v{};
    for (size_t i = 0; i < v.size(); ++i) {
        auto [p, err] = std::from_chars(value.data(), value.data() + value.size(), v[i]);
        require(err == std::errc{} && v[i] <= 9007199254740991ull, "text0463");
        value.remove_prefix(p - value.data());
        if (i != 2) {
            require(value.starts_with('.'), "text0463");
            value.remove_prefix(1);
        }
    }
    require(value.empty(), "text0463");
    return v;
}

string packageName(const string& tag, bool installer) {
    return installer ? "LogCatchNative-Setup-" + tag + ".exe" : "LogCatchNative-" + tag + "-win-x64.exe";
}

// 发布信息仅用于版本号、文件名、长度和摘要，不接受外部传入的下载或启动路径。
Json describe(const Json& info, bool installer, bool en) {
    require(!flag(info, "draft") && !flag(info, "prerelease"), "text0465");
    auto tag = str(info, "tag_name");
    auto latest = parse(tag);
    auto number = tag.starts_with('v') ? tag.substr(1) : tag;
    auto name = packageName(number, installer);
    auto notes = wide(str(info, "body"));
    if (notes.size() > 6000)
        notes.resize(6000);
    Json result{{"available", false},
                {"status", "current"},
                {"latestVersion", number},
                {"downloadUrl", nullptr},
                {"sha256", nullptr},
                {"size", 0},
                {"releaseUrl", string(releases) + "/tag/" + tag},
                {"fileName", name},
                {"notes", utf8(notes)},
                {"checkedAt", isoTime()},
                {"error", ""}};
    const bool newer = latest > parse(version);
    if (auto assets = info.find("assets"); assets != info.end() && assets->is_array()) {
        for (const auto& item : *assets) {
            if (str(item, "name") != name || str(item, "state") != "uploaded")
                continue;
            if (!newer)
                return result;
            auto digest = str(item, "digest");
            for (auto& ch : digest)
                if (ch >= 'A' && ch <= 'Z')
                    ch += 'a' - 'A';
            if (!item.contains("size") || !item.at("size").is_number_integer())
                break;
            const auto size = item.at("size").get<uint64_t>();
            if (!size || size > maxPackage || !digest.starts_with("sha256:") || digest.size() != 71 ||
                digest.find_first_not_of("0123456789abcdef", 7) != string::npos)
                break;
            result.update({{"status", "available"},
                           {"available", true},
                           {"sha256", digest.substr(7)},
                           {"size", size},
                           {"downloadUrl", string(releases) + "/download/" + tag + "/" + name}});
            return result;
        }
    }
    result["status"] = "error";
    result["error"] = en ? "This release has no verified LogCatch Native package."
                         : "此版本暂未提供可校验的 LogCatch Native 更新包。";
    return result;
}

struct File {
    HANDLE h;

    explicit File(HANDLE h) : h(h) {}

    File(const File&) = delete;

    ~File() {
        if (h && h != INVALID_HANDLE_VALUE)
            CloseHandle(h);
    }
};

bool claimReminder(const fs::path& root, const string& number) {
    auto dir = root / L"update-reminders";
    std::error_code ec;
    fs::create_directories(dir, ec);
    if (ec)
        return false;
    SYSTEMTIME t;
    GetLocalTime(&t);
    wchar_t day[24];
    swprintf_s(day, L"%04d-%02d-%02d.json", t.wYear, t.wMonth, t.wDay);
    File marker(CreateFileW((dir / day).c_str(), GENERIC_WRITE, 0, nullptr, CREATE_NEW, FILE_ATTRIBUTE_NORMAL,
                            nullptr));
    if (marker.h == INVALID_HANDLE_VALUE)
        return false;
    string bytes = dump({{"version", number}, {"time", isoTime()}});
    DWORD written = 0;
    WriteFile(marker.h, bytes.data(), static_cast<DWORD>(bytes.size()), &written, nullptr);
    return true;
}

struct Internet {
    HINTERNET h;

    explicit Internet(HINTERNET h) : h(h) { require(h != nullptr, "text0466"); }

    Internet(const Internet&) = delete;

    ~Internet() {
        if (h)
            WinHttpCloseHandle(h);
    }
};

// 只有发起请求的工作线程访问 WinHTTP 句柄。取消时等待最终回调，再释放读缓冲和事件。
struct Request {
    Internet request;
    File done{CreateEventW(nullptr, FALSE, FALSE, nullptr)},
        closed{CreateEventW(nullptr, TRUE, FALSE, nullptr)};
    std::array<char, 65536> bytes;
    DWORD length = 0, status = 0;
    HANDLE interrupt;
    ULONGLONG deadline;

    static void CALLBACK complete(HINTERNET, DWORD_PTR context, DWORD code, LPVOID, DWORD len) {
        auto self = reinterpret_cast<Request*>(context);
        if (!self)
            return;
        if (code == WINHTTP_CALLBACK_STATUS_HANDLE_CLOSING) {
            SetEvent(self->closed.h);
        } else if (code == WINHTTP_CALLBACK_STATUS_SENDREQUEST_COMPLETE ||
                   code == WINHTTP_CALLBACK_STATUS_HEADERS_AVAILABLE ||
                   code == WINHTTP_CALLBACK_STATUS_READ_COMPLETE ||
                   code == WINHTTP_CALLBACK_STATUS_REQUEST_ERROR) {
            self->status = code;
            self->length = len;
            SetEvent(self->done.h);
        }
    }

    Request(HINTERNET server, const wstring& path, HANDLE stop, DWORD delay)
        : request(WinHttpOpenRequest(server, L"GET", path.c_str(), nullptr, WINHTTP_NO_REFERER,
                                     WINHTTP_DEFAULT_ACCEPT_TYPES, WINHTTP_FLAG_SECURE)),
          interrupt(stop), deadline(GetTickCount64() + delay) {
        DWORD_PTR ctx = reinterpret_cast<DWORD_PTR>(this);
        DWORD policy = WINHTTP_OPTION_REDIRECT_POLICY_DISALLOW_HTTPS_TO_HTTP;
        require(done.h && closed.h &&
                    WinHttpSetOption(request.h, WINHTTP_OPTION_REDIRECT_POLICY, &policy, sizeof(policy)) &&
                    WinHttpSetOption(request.h, WINHTTP_OPTION_CONTEXT_VALUE, &ctx, sizeof(ctx)) &&
                    WinHttpSetStatusCallback(
                        request.h, complete,
                        WINHTTP_CALLBACK_FLAG_HANDLES | WINHTTP_CALLBACK_FLAG_SENDREQUEST_COMPLETE |
                            WINHTTP_CALLBACK_FLAG_HEADERS_AVAILABLE | WINHTTP_CALLBACK_FLAG_READ_COMPLETE |
                            WINHTTP_CALLBACK_FLAG_REQUEST_ERROR,
                        0) != WINHTTP_INVALID_STATUS_CALLBACK,
                "text0466");
    }

    ~Request() {
        if (WinHttpCloseHandle(request.h))
            WaitForSingleObject(closed.h, INFINITE);
        request.h = nullptr;
    }

    void wait(BOOL ok, DWORD expected) {
        const auto now = GetTickCount64();
        HANDLE events[] = {interrupt, done.h};
        require(ok && now < deadline &&
                    WaitForMultipleObjects(2, events, FALSE, DWORD(deadline - now)) == WAIT_OBJECT_0 + 1 &&
                    status == expected,
                "text0466");
    }
};

void httpGet(const wstring& host, const wstring& path, HANDLE stop, const Updates::Chunk& chunk) {
    Internet session(WinHttpOpen((L"LogCatchNative/" + wide(version)).c_str(),
                                 WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY, WINHTTP_NO_PROXY_NAME,
                                 WINHTTP_NO_PROXY_BYPASS, WINHTTP_FLAG_ASYNC));
    WinHttpSetTimeouts(session.h, 8000, 8000, 10000, 20000);
    Internet server(WinHttpConnect(session.h, host.c_str(), INTERNET_DEFAULT_HTTPS_PORT, 0));
    const bool info = host == L"api.github.com";
    Request request(server.h, path, stop, info ? 10000 : 900000);
    auto h = request.request.h;
    request.wait(WinHttpSendRequest(h, info ? L"Accept: application/vnd.github+json\r\n" : nullptr,
                                    info ? DWORD(-1) : 0, nullptr, 0, 0,
                                    reinterpret_cast<DWORD_PTR>(&request)),
                 WINHTTP_CALLBACK_STATUS_SENDREQUEST_COMPLETE);
    request.wait(WinHttpReceiveResponse(h, nullptr), WINHTTP_CALLBACK_STATUS_HEADERS_AVAILABLE);
    DWORD status = 0, size = sizeof(status);
    require(WinHttpQueryHeaders(h, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER, nullptr, &status,
                                &size, nullptr),
            "text0466");
    require(status == 200, "HTTP " + std::to_string(status));
    for (;;) {
        request.wait(WinHttpReadData(h, request.bytes.data(), DWORD(request.bytes.size()), nullptr),
                     WINHTTP_CALLBACK_STATUS_READ_COMPLETE);
        if (!request.length)
            break;
        chunk(std::string_view(request.bytes.data(), request.length));
    }
}

struct Sha256 {
    BCRYPT_HASH_HANDLE h = nullptr;

    Sha256() {
        require(BCryptCreateHash(BCRYPT_SHA256_ALG_HANDLE, &h, nullptr, 0, nullptr, 0, 0) >= 0, "text0470");
    }

    ~Sha256() { BCryptDestroyHash(h); }

    void add(std::string_view bytes) {
        auto src = reinterpret_cast<PUCHAR>(const_cast<char*>(bytes.data()));
        require(BCryptHashData(h, src, ULONG(bytes.size()), 0) >= 0, "text0470");
    }

    string finish() {
        UCHAR digest[32];
        require(BCryptFinishHash(h, digest, sizeof(digest), 0) >= 0, "text0470");
        constexpr auto hex = "0123456789abcdef";
        string result;
        result.reserve(64);
        for (auto b : digest) {
            result.push_back(hex[b >> 4]);
            result.push_back(hex[b & 15]);
        }
        return result;
    }
};

// 校验时禁止其他进程修改或替换文件，持有句柄直到启动成功或完成缓存清理。
struct Verified : File {
    Verified(const fs::path& path, const string& digest, bool cleanup = false)
        : File(CreateFileW(path.c_str(), GENERIC_READ | (cleanup ? DELETE : 0), FILE_SHARE_READ, nullptr,
                           OPEN_EXISTING, FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_SEQUENTIAL_SCAN,
                           nullptr)) {
        BY_HANDLE_FILE_INFORMATION info{};
        require(h != INVALID_HANDLE_VALUE && GetFileInformationByHandle(h, &info) &&
                    !(info.dwFileAttributes & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT)) &&
                    !info.nFileSizeHigh && info.nFileSizeLow <= maxPackage,
                "text0471");
        Sha256 hash;
        std::array<char, 65536> buffer;
        DWORD n;
        for (;;) {
            require(ReadFile(h, buffer.data(), DWORD(buffer.size()), &n, nullptr), "text0471");
            if (!n)
                break;
            hash.add(std::string_view(buffer.data(), n));
        }
        require(hash.finish() == digest, "text0471");
    }
};

fs::path cacheDir(const fs::path& root) {
    auto dir = root / L"updates";
    fs::create_directories(dir);
    require(!(GetFileAttributesW(dir.c_str()) & FILE_ATTRIBUTE_REPARSE_POINT), "text0462");
    return dir;
}
} // namespace

// 用户可能把免安装版放在已有卸载程序的目录里。用安装器写入的目录和固定程序名共同判断。
static bool installedCopy() {
    const auto exe = executable();
    if (_wcsicmp(exe.filename().c_str(), L"LogCatchNative.exe"))
        return false;
    wstring location(32768, L'\0');
    DWORD bytes = DWORD(location.size() * sizeof(wchar_t));
    if (RegGetValueW(HKEY_CURRENT_USER,
                     L"Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\LogCatchNative",
                     L"InstallLocation", RRF_RT_REG_SZ | RRF_SUBKEY_WOW6464KEY, nullptr, location.data(),
                     &bytes) != ERROR_SUCCESS ||
        !location[0])
        return false;
    std::error_code ec;
    return fs::equivalent(exe.parent_path(), fs::path(location.c_str()), ec);
}

Updates::Updates(fs::path folder, HWND owner, Send callback)
    : Updates(std::move(folder), owner, std::move(callback), httpGet, installedCopy()) {
}

Updates::Updates(fs::path folder, HWND owner, Send callback, Fetch transport, bool installed)
    : root(std::move(folder)), window(owner), send(std::move(callback)), fetch(std::move(transport)),
      installer(installed), state{{"channel", installer ? "installer" : "portable"},
                                  {"currentVersion", version},
                                  {"status", "idle"},
                                  {"available", false}},
      interrupted(CreateEventW(nullptr, TRUE, FALSE, nullptr)) {
    require(interrupted != nullptr, "CreateEventW");
}

Updates::~Updates() {
    CloseHandle(interrupted);
}

void Updates::cancel() {
    SetEvent(interrupted);
}

void Updates::emit(const Json& fields) {
    state.update(fields);
    send("update-state", state);
}

Json Updates::check(bool automatic, bool en) {
    ResetEvent(interrupted);
    download.clear();
    state = {{"channel", installer ? "installer" : "portable"},
             {"currentVersion", version},
             {"status", "checking"},
             {"available", false},
             {"error", ""}};
    if (automatic && installer)
        cleanup(en);
    emit(object);
    try {
        string bytes;
        fetch(L"api.github.com", L"/repos/RosesJack/LogCatch_native/releases/latest", interrupted,
              [&](std::string_view data) {
                  require(bytes.size() + data.size() <= 4194304, "text0466");
                  bytes.append(data);
              });
        emit(describe(Json::parse(bytes), installer, en));
    } catch (const std::exception& e) {
        auto error = localize(en, "text0466");
        if (std::string_view(e.what()) == "HTTP 404")
            error = en ? "No public stable release is available yet." : "暂未找到公开的正式版本。";
        else if (std::string_view(e.what()).starts_with("HTTP "))
            error += " (" + string(e.what()) + ")";
        emit({{"status", "error"}, {"error", error}});
    }
    auto result = state;
    bool notify = automatic && flag(state, "available") &&
                  claimReminder(root / L"update-channels" / (installer ? L"installer" : L"portable"),
                                str(state, "latestVersion"));
    result["notify"] = notify;
    if (notify)
        send("update-reminder", result);
    return result;
}

// 先写临时文件，流式核对长度和 SHA-256。只有完整性检查通过才替换目标文件。
bool Updates::save(bool en) {
    require(flag(state, "available") && !str(state, "sha256").empty(), "text0467");
    require(str(state, "downloadStatus") != "downloading", "text0174");
    ResetEvent(interrupted);
    auto name = wide(str(state, "fileName"));
    auto path = installer ? cacheDir(root) / name : pickSave(window, name);
    if (path.empty())
        return false;
    require(path.is_absolute() && !_wcsicmp(path.extension().c_str(), L".exe"), "text0461");
    std::error_code ec;
    require(!fs::equivalent(path, executable(), ec), "text0178");
    auto temp = path;
    temp += L"." + wide(uuid()) + L".partial";
    bool created = false;
    try {
        emit({{"downloadStatus", "downloading"},
              {"downloadProgress", 0},
              {"downloadedBytes", 0},
              {"downloadError", ""},
              {"downloadPath", pathText(path)}});
        uint64_t received = 0, last = 0;
        const auto expected = state.at("size").get<uint64_t>();
        {
            File file(CreateFileW(temp.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_NEW, FILE_ATTRIBUTE_NORMAL,
                                  nullptr));
            created = file.h != INVALID_HANDLE_VALUE;
            require(created, en ? "Cannot create the download file." : "无法创建下载文件。");
            Sha256 hash;
            auto route = str(state, "downloadUrl").substr(std::string_view("https://github.com").size());
            fetch(L"github.com", wide(route), interrupted, [&](std::string_view chunk) {
                received += chunk.size();
                require(received <= expected && received <= maxPackage, "text0469");
                hash.add(chunk);
                DWORD n;
                require(WriteFile(file.h, chunk.data(), DWORD(chunk.size()), &n, nullptr) &&
                            n == chunk.size(),
                        en ? "Cannot write the download file." : "无法写入下载文件。");
                auto now = GetTickCount64();
                if (now - last >= 150) {
                    last = now;
                    emit({{"downloadProgress", std::min<uint64_t>(99, received * 100 / expected)},
                          {"downloadedBytes", received}});
                }
            });
            require(received == expected && hash.finish() == str(state, "sha256"), "text0470");
        }
        require(WaitForSingleObject(interrupted, 0) == WAIT_TIMEOUT &&
                    MoveFileExW(temp.c_str(), path.c_str(), MOVEFILE_REPLACE_EXISTING),
                en ? "Cannot save the download." : "无法保存更新包。");
        download = path;
        emit({{"downloadStatus", "ready"}, {"downloadProgress", 100}, {"downloadedBytes", received}});
        return true;
    } catch (const std::exception& e) {
        if (created)
            DeleteFileW(temp.c_str());
        if (WaitForSingleObject(interrupted, 0) == WAIT_OBJECT_0) {
            emit({{"downloadStatus", "cancelled"},
                  {"downloadError", ""},
                  {"downloadProgress", 0},
                  {"downloadedBytes", 0}});
            return false;
        }
        auto detail = localize(en, e.what());
        emit({{"downloadStatus", "error"}, {"downloadError", detail}});
        throw;
    }
}

bool Updates::launch(bool en) {
    require(str(state, "downloadStatus") == "ready" && !download.empty(), "text0471");
    // 下载与启动之间可能隔了很久。启动前重新校验，并持有文件句柄直到系统接手。
    Verified locked(download, str(state, "sha256"));
    auto question =
        localize(en, installer ? "text0182" : "text0183") + "\n\n" +
        (installer ? localize(en, "text0184")
                   : (en ? "Capture will stop and this window will exit. The previous file will be kept."
                         : "将停止采集并退出当前窗口，保留旧版文件。"));
    if (MessageBoxW(window, wide(question).c_str(), L"LogCatch Native",
                    MB_ICONQUESTION | MB_YESNO | MB_DEFBUTTON2) != IDYES)
        return false;
    if (installer) {
        auto dir = cacheDir(root);
        require(dir / wide(str(state, "fileName")) == download, "text0462");
        writeJson(dir / L"pending-install.json", {{"version", state.at("latestVersion")},
                                                  {"sha256", state.at("sha256")},
                                                  {"file", state.at("fileName")}});
    }
    auto cwd = download.parent_path();
    SHELLEXECUTEINFOW action{sizeof(action)};
    action.hwnd = window;
    action.fMask = SEE_MASK_NOASYNC | SEE_MASK_FLAG_NO_UI;
    action.lpVerb = L"open";
    action.lpFile = download.c_str();
    action.lpDirectory = cwd.c_str();
    action.nShow = SW_SHOWNORMAL;
    require(ShellExecuteExW(&action), en ? "Cannot launch the update." : "无法启动更新包。");
    PostMessageW(window, WM_CLOSE, 0, 0);
    return true;
}

// 安装向导可能被取消。仅当运行版本达到目标版本且文件仍符合记录时，才清理缓存安装包。
void Updates::cleanup(bool en) {
    try {
        auto dir = cacheDir(root);
        auto ticket = dir / L"pending-install.json";
        auto pending = readJson(ticket);
        auto tag = str(pending, "version");
        if (tag.empty() || parse(tag) > parse(version) || str(pending, "file") != packageName(tag, true))
            return;
        auto target = dir / wide(packageName(tag, true));
        if (fs::exists(target)) {
            Verified file(target, str(pending, "sha256"), true);
            FILE_DISPOSITION_INFO remove{TRUE};
            require(SetFileInformationByHandle(file.h, FileDispositionInfo, &remove, sizeof(remove)),
                    "text0188");
        }
        DeleteFileW(ticket.c_str());
        state["cleanupMessage"] = localize(en, "text0187");
    } catch (...) {
        state["cleanupMessage"] = localize(en, "text0188");
    }
}

Json Updates::call(const string& name, const Json& input, bool english) {
    if (name == "update-cancel") {
        cancel();
        return true;
    }
    if (name == "update-info")
        return state;
    if (name == "update-check")
        return check(flag(input, "automatic"), english);
    if (name == "update-download")
        return save(english);
    if (name == "update-run")
        return launch(english);
    if (name == "update-release") {
        auto link = wide(str(state, "releaseUrl"));
        require(!link.empty(), "text0173");
        require(INT_PTR(ShellExecuteW(window, L"open", link.c_str(), nullptr, nullptr, SW_SHOWNORMAL)) > 32,
                "text0466");
        return true;
    }
    throw std::runtime_error("text0198");
}
