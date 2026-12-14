// 独立原生 COM 服务：Explorer 一次传入完整多选集合，避免旧式入口的 100 项限制。
// 不加载到 Explorer 内，不常驻；通过 UTF-8 文件清单启动一个新的应用实例。
// Native port: use the main executable as the out-of-process selection handler.

#include <windows.h>
#include <shobjidl.h>
#include <filesystem>
#include <fstream>
#include <string>

static DWORD mainThread;
static CLSID classId;

static std::string utf8(const std::wstring& text) {
    int size = WideCharToMultiByte(CP_UTF8, 0, text.c_str(), (int)text.size(), nullptr, 0, nullptr, nullptr);
    std::string out(size, 0);
    WideCharToMultiByte(CP_UTF8, 0, text.c_str(), (int)text.size(), out.data(), size, nullptr, nullptr);
    return out;
}

static std::string jsonString(const std::wstring& text) {
    std::string out = "\"";
    for (unsigned char ch : utf8(text)) {
        if (ch == '\\' || ch == '"')
            out += '\\';
        if (ch < 32) {
            char escaped[7];
            sprintf_s(escaped, "\\u%04x", ch);
            out += escaped;
        } else
            out += ch;
    }
    return out + '"';
}

class Command final : public IExecuteCommand, public IObjectWithSelection {
    LONG references = 1;
    IShellItemArray* selection = nullptr;

public:
    ~Command() {
        if (selection)
            selection->Release();
    }

    HRESULT STDMETHODCALLTYPE QueryInterface(REFIID iid, void** result) override {
        if (!result)
            return E_POINTER;
        *result = nullptr;
        if (iid == IID_IUnknown || iid == IID_IExecuteCommand)
            *result = static_cast<IExecuteCommand*>(this);
        else if (iid == IID_IObjectWithSelection)
            *result = static_cast<IObjectWithSelection*>(this);
        else
            return E_NOINTERFACE;
        AddRef();
        return S_OK;
    }

    ULONG STDMETHODCALLTYPE AddRef() override { return InterlockedIncrement(&references); }

    ULONG STDMETHODCALLTYPE Release() override {
        ULONG n = InterlockedDecrement(&references);
        if (!n)
            delete this;
        return n;
    }

    HRESULT STDMETHODCALLTYPE SetSelection(IShellItemArray* items) override {
        if (items)
            items->AddRef();
        if (selection)
            selection->Release();
        selection = items;
        return S_OK;
    }

    HRESULT STDMETHODCALLTYPE GetSelection(REFIID iid, void** value) override {
        return selection ? selection->QueryInterface(iid, value) : E_FAIL;
    }

    HRESULT STDMETHODCALLTYPE SetKeyState(DWORD) override { return S_OK; }

    HRESULT STDMETHODCALLTYPE SetParameters(LPCWSTR) override { return S_OK; }

    HRESULT STDMETHODCALLTYPE SetPosition(POINT) override { return S_OK; }

    HRESULT STDMETHODCALLTYPE SetShowWindow(int) override { return S_OK; }

    HRESULT STDMETHODCALLTYPE SetNoShowUI(BOOL) override { return S_OK; }

    HRESULT STDMETHODCALLTYPE SetDirectory(LPCWSTR) override { return S_OK; }

    HRESULT STDMETHODCALLTYPE Execute() override {
        HRESULT result = E_FAIL;
        try {
            DWORD count = 0;
            if (!selection || FAILED(selection->GetCount(&count)))
                return E_INVALIDARG;
            std::string json = "[";
            for (DWORD i = 0; i < count; ++i) {
                IShellItem* item = nullptr;
                if (FAILED(selection->GetItemAt(i, &item)))
                    continue;
                PWSTR name = nullptr;
                if (SUCCEEDED(item->GetDisplayName(SIGDN_FILESYSPATH, &name))) {
                    DWORD attributes = GetFileAttributesW(name);
                    if (attributes != INVALID_FILE_ATTRIBUTES && !(attributes & FILE_ATTRIBUTE_DIRECTORY)) {
                        if (json.size() > 1)
                            json += ',';
                        json += jsonString(name);
                    }
                    CoTaskMemFree(name);
                }
                item->Release();
            }
            json += ']';
            if (json == "[]")
                return E_INVALIDARG;
            GUID guid;
            CoCreateGuid(&guid);
            wchar_t id[40];
            StringFromGUID2(guid, id, 40);
            std::wstring uuid(id + 1, 36);
            wchar_t temp[32768], module[32768];
            GetTempPathW(32768, temp);
            GetModuleFileNameW(nullptr, module, 32768);
            auto manifest = std::filesystem::path(temp) / (L"logcatch-native-files-" + uuid + L".json");
            {
                std::ofstream file(manifest, std::ios::binary);
                file << json;
                if (!file)
                    return E_FAIL;
            }
            auto exe = std::filesystem::path(module);
            std::wstring args = L"\"" + exe.wstring() + L"\" --files-list=\"" + manifest.wstring() +
                                L"\" --new-project=" + uuid;
            STARTUPINFOW startup = {};
            startup.cb = sizeof(startup);
            PROCESS_INFORMATION process = {};
            if (CreateProcessW(exe.c_str(), args.data(), nullptr, nullptr, FALSE, 0, nullptr, nullptr,
                               &startup, &process)) {
                CloseHandle(process.hThread);
                CloseHandle(process.hProcess);
                result = S_OK;
            } else {
                result = HRESULT_FROM_WIN32(GetLastError());
                DeleteFileW(manifest.c_str());
            }
        } catch (...) {
            result = E_FAIL;
        }
        PostThreadMessageW(mainThread, WM_QUIT, 0, 0);
        return result;
    }
};

class Factory final : public IClassFactory {
    LONG references = 1;

public:
    HRESULT STDMETHODCALLTYPE QueryInterface(REFIID iid, void** value) override {
        if (!value)
            return E_POINTER;
        *value = nullptr;
        if (iid != IID_IUnknown && iid != IID_IClassFactory)
            return E_NOINTERFACE;
        *value = static_cast<IClassFactory*>(this);
        AddRef();
        return S_OK;
    }

    ULONG STDMETHODCALLTYPE AddRef() override { return InterlockedIncrement(&references); }

    ULONG STDMETHODCALLTYPE Release() override {
        ULONG n = InterlockedDecrement(&references);
        if (!n)
            delete this;
        return n;
    }

    HRESULT STDMETHODCALLTYPE CreateInstance(IUnknown* outer, REFIID iid, void** value) override {
        if (outer)
            return CLASS_E_NOAGGREGATION;
        auto command = new Command();
        HRESULT result = command->QueryInterface(iid, value);
        command->Release();
        return result;
    }

    HRESULT STDMETHODCALLTYPE LockServer(BOOL) override { return S_OK; }
};

int shellMain() {
    if (FAILED(CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED)))
        return 1;
    CLSIDFromString(L"{1C061C43-2385-4F96-85D0-17C1A1125CF9}", &classId);
    mainThread = GetCurrentThreadId();
    MSG message;
    PeekMessageW(&message, nullptr, WM_USER, WM_USER, PM_NOREMOVE);
    auto factory = new Factory();
    DWORD cookie = 0;
    HRESULT result =
        CoRegisterClassObject(classId, factory, CLSCTX_LOCAL_SERVER, REGCLS_MULTIPLEUSE, &cookie);
    if (SUCCEEDED(result)) {
        UINT_PTR timer = SetTimer(nullptr, 0, 60000, nullptr);
        while (GetMessageW(&message, nullptr, 0, 0) > 0) {
            if (message.message == WM_TIMER && message.wParam == timer)
                break;
            TranslateMessage(&message);
            DispatchMessageW(&message);
        }
        KillTimer(nullptr, timer);
        CoRevokeClassObject(cookie);
    }
    factory->Release();
    CoUninitialize();
    return FAILED(result);
}
