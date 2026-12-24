// WebView2 尚不可用时只能使用原生窗口。在线下载微软引导程序，离线安装只读取安装器解出的固定文件。
#include "runtime.h"
#include "http.h"
#include <WebView2.h>
#include <commctrl.h>
#include <shlobj.h>
#include <softpub.h>
#include <wintrust.h>
#include <wrl.h>
#include <vector>

#pragma comment(                                                                                             \
    linker,                                                                                                  \
    "/manifestdependency:\"type='win32' name='Microsoft.Windows.Common-Controls' version='6.0.0.0' processorArchitecture='*' publicKeyToken='6595b64144ccf1df' language='*'\"")

namespace webview {
bool available() {
    LPWSTR versionInfo = nullptr;
    const HRESULT hr = GetAvailableCoreWebView2BrowserVersionString(nullptr, &versionInfo);
    const bool ok = SUCCEEDED(hr) && versionInfo && *versionInfo && wcscmp(versionInfo, L"0.0.0.0");
    CoTaskMemFree(versionInfo);
    return ok;
}

namespace {
constexpr auto title = L"LogCatch Native";
constexpr auto offlineFile = L"MicrosoftEdgeWebView2RuntimeInstallerX64.exe";

struct Handle {
    HANDLE h;

    explicit Handle(HANDLE h) : h(h) {}

    Handle(const Handle&) = delete;

    ~Handle() {
        if (h && h != INVALID_HANDLE_VALUE)
            CloseHandle(h);
    }
};

// 临时下载放进本次启动独占的新目录。既不复用之前的残留文件，也不递归清理目录。
struct Temp {
    fs::path dir;
    fs::path file;

    void create() {
        auto path = fs::temp_directory_path() / (L"LogCatch-" + wide(uuid()));
        require(fs::create_directory(path), "temp");
        dir = std::move(path);
        file = dir / L"MicrosoftEdgeWebview2Setup.exe";
    }

    ~Temp() {
        if (!file.empty())
            DeleteFileW(file.c_str());
        if (!dir.empty())
            RemoveDirectoryW(dir.c_str());
    }
};

// 使用系统进度窗口，不依赖 WebView2。微软安装器不提供百分比，安装阶段只展示忙碌状态。
struct Progress {
    Microsoft::WRL::ComPtr<IProgressDialog> dialog;

    Progress(bool silent, bool installing, const wchar_t* text) {
        if (silent || FAILED(CoCreateInstance(CLSID_ProgressDialog, nullptr, CLSCTX_INPROC_SERVER,
                                              IID_PPV_ARGS(&dialog))))
            return;
        dialog->SetTitle(title);
        dialog->SetLine(1, text, FALSE, nullptr);
        DWORD flags = PROGDLG_NORMAL | PROGDLG_NOMINIMIZE;
        if (installing)
            flags |= PROGDLG_MARQUEEPROGRESS | PROGDLG_NOCANCEL;
        dialog->StartProgressDialog(nullptr, nullptr, flags, nullptr);
    }

    bool cancelled() const { return dialog && dialog->HasUserCancelled(); }

    ~Progress() {
        if (dialog)
            dialog->StopProgressDialog();
    }
};

} // namespace

// 验证签名链后从同一 WinTrust 状态获取签名者。只接受微软签名的 Edge 安装程序，
// 不依赖易过期的证书指纹。离线包验证使用本机证书缓存，不联网补取证书。
bool trusted(const fs::path& path, HANDLE file, bool offline) {
    WINTRUST_FILE_INFO info{sizeof(info)};
    info.pcwszFilePath = path.c_str();
    info.hFile = file;
    WINTRUST_DATA data{sizeof(data)};
    data.dwUIChoice = WTD_UI_NONE;
    data.dwUnionChoice = WTD_CHOICE_FILE;
    data.pFile = &info;
    data.dwStateAction = WTD_STATEACTION_VERIFY;
    data.dwProvFlags = offline ? WTD_CACHE_ONLY_URL_RETRIEVAL : WTD_REVOCATION_CHECK_CHAIN_EXCLUDE_ROOT;
    GUID policy = WINTRUST_ACTION_GENERIC_VERIFY_V2;
    bool ok = false;
    if (WinVerifyTrust(nullptr, &policy, &data) == ERROR_SUCCESS) {
        auto provider = WTHelperProvDataFromStateData(data.hWVTStateData);
        auto signer = provider ? WTHelperGetProvSignerFromChain(provider, 0, FALSE, 0) : nullptr;
        auto cert = signer ? WTHelperGetProvCertFromChain(signer, 0) : nullptr;
        wchar_t name[128]{};
        if (cert && cert->pCert &&
            CertGetNameStringW(cert->pCert, CERT_NAME_SIMPLE_DISPLAY_TYPE, 0, nullptr, name, 128))
            ok = !wcscmp(name, L"Microsoft Corporation");
    }
    data.dwStateAction = WTD_STATEACTION_CLOSE;
    WinVerifyTrust(nullptr, &policy, &data);
    if (!ok)
        return false;
    DWORD unused = 0;
    DWORD bytes = GetFileVersionInfoSizeW(path.c_str(), &unused);
    if (!bytes || bytes > 1024 * 1024)
        return false;
    std::vector<BYTE> buffer(bytes);
    if (!GetFileVersionInfoW(path.c_str(), 0, bytes, buffer.data()))
        return false;

    struct Lang {
        WORD language, codepage;
    };

    Lang* lang = nullptr;
    UINT length = 0;
    if (!VerQueryValueW(buffer.data(), L"\\VarFileInfo\\Translation", (void**)&lang, &length) ||
        length < sizeof(Lang))
        return false;
    wchar_t key[80];
    swprintf_s(key, L"\\StringFileInfo\\%04x%04x\\OriginalFilename", lang->language, lang->codepage);
    wchar_t* original = nullptr;
    return VerQueryValueW(buffer.data(), key, (void**)&original, &length) && length &&
           !_wcsicmp(original, L"MicrosoftEdgeUpdateSetup.exe");
}

int download(const fs::path& path, bool silent, bool en) {
    Progress progress(silent, false,
                      en ? L"Downloading the Microsoft WebView2 bootstrapper…"
                         : L"正在从微软下载 WebView2 安装引导程序…");
    Handle stop(CreateEventW(nullptr, TRUE, FALSE, nullptr));
    Handle output(
        CreateFileW(path.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, nullptr));
    if (!stop.h || output.h == INVALID_HANDLE_VALUE)
        return ERROR_WRITE_FAULT;
    DWORD total = 0, received = 0;
    try {
        readHttps(
            L"go.microsoft.com", L"/fwlink/p/?LinkId=2124703", stop.h,
            [&](std::string_view chunk) {
                if (progress.cancelled())
                    throw ERROR_CANCELLED;
                constexpr DWORD limit = 16 * 1024 * 1024;
                if (total > limit || received + chunk.size() > limit)
                    throw ERROR_BAD_LENGTH;
                DWORD written = 0;
                if (!WriteFile(output.h, chunk.data(), DWORD(chunk.size()), &written, nullptr) ||
                    written != chunk.size())
                    throw ERROR_WRITE_FAULT;
                received += written;
                if (progress.dialog) {
                    if (total)
                        progress.dialog->SetProgress(received, total);
                    auto status = std::to_wstring(received / 1024) + L" KiB";
                    if (total)
                        status += L" / " + std::to_wstring(total / 1024) + L" KiB";
                    progress.dialog->SetLine(2, status.c_str(), FALSE, nullptr);
                }
            },
            &total);
    } catch (long code) {
        return int(code);
    } catch (...) {
        return progress.cancelled() ? ERROR_CANCELLED : ERROR_NETWORK_UNREACHABLE;
    }
    if (progress.cancelled())
        return ERROR_CANCELLED;
    return received && (!total || total == received) ? ERROR_SUCCESS : ERROR_BAD_LENGTH;
}

namespace {
int install(bool offline, bool silent, bool en) {
    Temp temp;
    auto path = executable().parent_path() / offlineFile;
    if (!offline) {
        temp.create();
        if (int error = download(temp.file, silent, en))
            return error;
        path = temp.file;
    }
    Progress progress(silent, true,
                      en ? L"Verifying and installing Microsoft Edge WebView2 Runtime…"
                         : L"正在验证并安装 Microsoft Edge WebView2 运行库…");
    // 校验至启动期间禁止替换文件。显式指定程序路径与参数，不通过命令解释器。
    Handle file(CreateFileW(path.c_str(), GENERIC_READ, FILE_SHARE_READ, nullptr, OPEN_EXISTING,
                            FILE_ATTRIBUTE_NORMAL, nullptr));
    if (file.h == INVALID_HANDLE_VALUE || !trusted(path, file.h, offline))
        return TRUST_E_BAD_DIGEST;
    STARTUPINFOW si{sizeof(si)};
    PROCESS_INFORMATION pi{};
    wstring cmd = L"\"" + path.native() + L"\" /silent /install";
    if (!CreateProcessW(path.c_str(), cmd.data(), nullptr, nullptr, FALSE, 0, nullptr,
                        path.parent_path().c_str(), &si, &pi))
        return GetLastError();
    Handle process(pi.hProcess), thread(pi.hThread);
    DWORD code = 0;
    if (WaitForSingleObject(process.h, 15 * 60 * 1000) != WAIT_OBJECT_0 ||
        !GetExitCodeProcess(process.h, &code))
        return ERROR_TIMEOUT;
    return int(code);
}

bool confirm(bool en) {
    TASKDIALOG_BUTTON button{IDYES, en ? L"Install now" : L"立即安装"};
    TASKDIALOGCONFIG config{sizeof(config)};
    config.pszWindowTitle = title;
    config.pszMainInstruction =
        en ? L"Microsoft Edge WebView2 Runtime is required" : L"缺少 Microsoft Edge WebView2 运行库";
    config.pszContent =
        en ? L"Download and install this shared component from Microsoft? LogCatch will open when setup "
             L"finishes."
           : L"LogCatch 需要此组件显示界面。是否从微软联网下载并安装共享运行库？完成后将自动打开 LogCatch。";
    config.dwCommonButtons = TDCBF_CANCEL_BUTTON;
    config.cButtons = 1;
    config.pButtons = &button;
    config.nDefaultButton = IDYES;
    int result = IDCANCEL;
    if (FAILED(TaskDialogIndirect(&config, &result, nullptr, nullptr)))
        return MessageBoxW(nullptr, config.pszContent, title, MB_YESNO | MB_ICONQUESTION) == IDYES;
    return result == IDYES;
}
} // namespace

int prepare(Mode mode, bool silent, int language) {
    const bool en = language ? language == 1033 : PRIMARYLANGID(GetUserDefaultUILanguage()) != LANG_CHINESE;
    return ensure(
        mode, available, [&] { return confirm(en); },
        [&](bool offline) {
            try {
                return install(offline, silent, en);
            } catch (...) {
                return int(ERROR_INSTALL_FAILURE);
            }
        },
        [&](int code) {
            if (silent)
                return false;
            const wchar_t* tip = mode == Mode::Offline
                                     ? (en ? L"Check the offline package and system certificate store."
                                           : L"请检查离线安装包和系统证书，或手动安装运行库后重试。")
                                     : (en ? L"Check your connection or use the offline installer."
                                           : L"请检查网络连接和系统证书，或使用 LogCatch 离线安装包。");
            wchar_t text[512];
            swprintf_s(text,
                       en ? L"WebView2 is unavailable (0x%08X).\n%s"
                          : L"WebView2 运行库仍不可用 (0x%08X)。\n%s",
                       unsigned(code), tip);
            return MessageBoxW(nullptr, text, title, MB_RETRYCANCEL | MB_ICONWARNING) == IDRETRY;
        });
}
} // namespace webview
