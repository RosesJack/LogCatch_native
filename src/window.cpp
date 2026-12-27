// Windows 程序入口。创建 WebView2、提供内嵌资源，并在窗口线程收发页面消息。
#include "app.h"
#include "diagnostics.h"
#include "runtime.h"
#include <shlobj.h>
#include <shlwapi.h>
#include <dwmapi.h>
#include <wrl.h>
#include <WebView2.h>
using namespace Microsoft::WRL;
int shellMain();

namespace {
constexpr UINT delivery = WM_APP + 1;
constexpr wchar_t pageUrl[] = L"https://logcatch.invalid/index.html";
constexpr wchar_t origin[] = L"https://logcatch.invalid/";

struct Message {
    wstring text;
    Json chrome;
};

struct Asset {
    const wchar_t* name;
    int id;
    const wchar_t* mime;
};

constexpr Asset files[] = {{L"index.html", 101, L"text/html"},
                           {L"style.css", 103, L"text/css"},
                           {L"bridge.js", 104, L"application/javascript"},
                           {L"theme-bootstrap.js", 105, L"application/javascript"},
                           {L"theme-body.js", 106, L"application/javascript"},
                           {L"app.bundle.js", 107, L"application/javascript"},
                           {L"assets/logcatch.svg", 108, L"image/svg+xml"},
                           {L"assets/hmos.svg", 109, L"image/svg+xml"}};

std::string_view resource(int id) {
    HRSRC item = FindResourceW(nullptr, MAKEINTRESOURCEW(id), RT_RCDATA);
    return {static_cast<const char*>(LockResource(LoadResource(nullptr, item))),
            SizeofResource(nullptr, item)};
}

// 仅信任浏览器为拖入的本地 File 提供的系统路径。页面发送的字符串不作为拖入文件使用。
Json droppedFiles(ICoreWebView2WebMessageReceivedEventArgs* args) {
    ComPtr<ICoreWebView2WebMessageReceivedEventArgs2> extended;
    ComPtr<ICoreWebView2ObjectCollectionView> objects;
    UINT32 count = 0;
    require(SUCCEEDED(args->QueryInterface(IID_PPV_ARGS(&extended))) &&
                SUCCEEDED(extended->get_AdditionalObjects(&objects)) && objects &&
                SUCCEEDED(objects->get_Count(&count)) && count,
            "text0216");
    Json paths = array;
    for (UINT32 i = 0; i < count; ++i) {
        ComPtr<IUnknown> item;
        ComPtr<ICoreWebView2File> file;
        ComPtr<ICoreWebView2FileSystemHandle> handle;
        require(SUCCEEDED(objects->GetValueAtIndex(i, &item)) && item, "text0216");
        PWSTR raw = nullptr;
        if (SUCCEEDED(item.As(&file)))
            file->get_Path(&raw);
        else if (SUCCEEDED(item.As(&handle)))
            handle->get_Path(&raw);
        wstring path(raw ? raw : L"");
        CoTaskMemFree(raw);
        require(fs::path(path).is_absolute(), "text0216");
        paths.push_back(utf8(path));
    }
    return paths;
}

struct Window {
    ULONGLONG begin = GetTickCount64();
    std::ofstream trace;

    void mark(const char* label) {
        if (trace.is_open())
            trace << label << " " << (GetTickCount64() - begin) << " ms" << std::endl;
    }

    HWND hwnd = nullptr;
    std::unique_ptr<Workbench> app;
    ComPtr<ICoreWebView2Environment> env;
    ComPtr<ICoreWebView2Controller> controller;
    ComPtr<ICoreWebView2> view;
    // 只保留本次右键的原生命令，不将剪贴板数据传给页面。
    ComPtr<ICoreWebView2ContextMenuRequestedEventArgs> pasteArgs;
    ComPtr<ICoreWebView2Deferral> pasteWait;
    int pasteCommand = -1;
    unsigned pasteSerial = 0;
    void finishPaste(bool accept = false) {
        if (!pasteWait)
            return;
        KillTimer(hwnd, 5);
        auto wait = std::move(pasteWait);
        if (accept && pasteCommand >= 0)
            pasteArgs->put_SelectedCommandId(pasteCommand);
        pasteArgs.Reset();
        wait->Complete();
    }
    Json boot;
    bool en = false, ready = false, fullscreen = false;
    WINDOWPLACEMENT previous{sizeof(previous)};
    DWORD style = WS_OVERLAPPEDWINDOW | WS_CLIPCHILDREN;

    // 让系统继续绘制标题栏和处理拖动、双击最大化。用系统标题字体测量笔的位置，只截短显示名。
    int pencilX = 0;
    bool sizing = false;
    HWND editIcon = nullptr;
    int iconSize = 0, captionEm = 0;
    COLORREF iconInk = 0;

    // 标题由 DWM 绘制，不能单独指定字形字体。透明小窗只承载图标，鼠标仍由原生标题栏处理。
    void positionEditIcon() {
        if (!editIcon)
            return;
        if (!ready || fullscreen || IsIconic(hwnd) || !IsWindowVisible(hwnd)) {
            ShowWindow(editIcon, SW_HIDE);
            return;
        }
        // 原生标题的可见高度还包括上边框。最大化时边框移到屏幕外，不能沿用普通窗口的偏移。
        const UINT dpi = GetDpiForWindow(hwnd);
        int height = GetSystemMetricsForDpi(SM_CYCAPTION, dpi);
        if (!IsZoomed(hwnd))
            height += GetSystemMetricsForDpi(SM_CYFRAME, dpi) + GetSystemMetricsForDpi(SM_CXPADDEDBORDER, dpi);
        POINT pt{pencilX - iconSize / 2, -(height + iconSize + 1) / 2};
        ClientToScreen(hwnd, &pt);
        SetWindowPos(editIcon, nullptr, pt.x, pt.y, 0, 0,
                     SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_SHOWWINDOW);
    }

    // Pencil Square 风格：用 16×16 逻辑坐标绘制开口圆角方框、实心笔身和分离的笔帽。
    static bool editPixel(float x, float y) {
        const float dx = std::max({2.f - x, x - 12.f, 0.f});
        const float dy = std::max({4.f - y, y - 14.f, 0.f});
        const float radius2 = dx * dx + dy * dy;
        if (radius2 >= 1 && radius2 <= 4 && (x <= 9 || y >= 7))
            return true;
        // 转到沿笔轴和垂直笔轴的坐标，笔尖指向左下角。
        const float along = x - y;
        const float across = std::abs(x + y - 16.f);
        if (across > 2 || along < -10 || along > 14.55f)
            return false;
        if (along < -6)
            return across <= (along + 10) * .5f;
        if (along <= 10)
            return true;
        return along >= 11.4f && across + along <= 15.8f;
    }

    bool iconHovered = false, iconDark = false;
    // 仅在 DPI、主题或悬停状态变化时重新生成抗锯齿位图。
    void updateEditIcon(bool dark) {
        iconDark = dark;
        int size = captionEm ? captionEm : MulDiv(12, GetDpiForWindow(hwnd), 96);
        COLORREF ink = dark ? 0xeeeeee : 0x222222;
        if (iconHovered)
            ink = !dark ? RGB(20, 120, 91) : str(boot["theme"], "preset") == "midnight"
                                                   ? RGB(129, 195, 255)
                                                   : RGB(130, 229, 198);
        if (size == iconSize && ink == iconInk)
            return;
        if (!editIcon)
            editIcon = CreateWindowExW(WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_TRANSPARENT | WS_EX_LAYERED,
                                       L"STATIC", L"", WS_POPUP, 0, 0, 0, 0, hwnd, nullptr,
                                       GetModuleHandleW(nullptr), nullptr);
        if (!editIcon)
            return;
        BITMAPINFO info{};
        info.bmiHeader = {sizeof(BITMAPINFOHEADER), size, -size, 1, 32, BI_RGB};
        void* pixels = nullptr;
        HDC dc = CreateCompatibleDC(nullptr);
        HBITMAP bitmap = CreateDIBSection(dc, &info, DIB_RGB_COLORS, &pixels, nullptr, 0);
        if (dc && bitmap && pixels) {
            auto oldBitmap = SelectObject(dc, bitmap);
            auto data = static_cast<DWORD*>(pixels);
            // 4×4 子像素覆盖率，按 UpdateLayeredWindow 要求写入预乘 BGRA。
            const float scale = 16.f / size;
            for (int y = 0; y < size; ++y) {
                for (int x = 0; x < size; ++x) {
                    DWORD hits = 0;
                    for (int j = 0; j < 4; ++j)
                        for (int i = 0; i < 4; ++i)
                            hits += editPixel((x + (i + .5f) / 4) * scale, (y + (j + .5f) / 4) * scale);
                    DWORD alpha = (hits * 255 + 8) / 16;
                    data[y * size + x] = (alpha << 24) | ((alpha * GetRValue(ink) / 255) << 16) |
                                         ((alpha * GetGValue(ink) / 255) << 8) | (alpha * GetBValue(ink) / 255);
                }
            }
            POINT origin{};
            SIZE extent{size, size};
            BLENDFUNCTION blend{AC_SRC_OVER, 0, 255, AC_SRC_ALPHA};
            if (UpdateLayeredWindow(editIcon, nullptr, nullptr, &extent, dc, &origin, 0, &blend, ULW_ALPHA)) {
                iconSize = size;
                iconInk = ink;
            }
            SelectObject(dc, oldBitmap);
        }
        if (bitmap)
            DeleteObject(bitmap);
        if (dc)
            DeleteDC(dc);
        positionEditIcon();
    }

    void title() {
        auto name = str(boot, "projectName");
        auto text = wide("LogCatch · " + (name.empty() ? localize(en, "text0172") : name));
        RECT client{};
        GetClientRect(hwnd, &client);
        const auto dpi = GetDpiForWindow(hwnd);
        NONCLIENTMETRICSW metrics{sizeof(metrics)};
        SIZE prefix{};
        if (SystemParametersInfoForDpi(SPI_GETNONCLIENTMETRICS, sizeof(metrics), &metrics, 0, dpi)) {
            HDC dc = GetDC(hwnd);
            HFONT font = CreateFontIndirectW(&metrics.lfCaptionFont);
            if (dc && font) {
                auto old = SelectObject(dc, font);
                // 使用标题字体的 em 高度，去掉行内留白。图标缩小时保留原点击范围。
                TEXTMETRICW tm{};
                if (GetTextMetricsW(dc, &tm))
                    captionEm = int(tm.tmHeight - tm.tmInternalLeading);
                // 给系统按钮、图标及铅笔预留空间，避免截断 UTF-16 代理对。
                int fit = 0;
                int limit = std::max(1, int(client.right) - MulDiv(230, dpi, 96));
                GetTextExtentExPointW(dc, text.c_str(), int(text.size()), limit, &fit, nullptr, &prefix);
                if (fit > 0 && fit < int(text.size())) {
                    if (IS_HIGH_SURROGATE(text[fit - 1]))
                        --fit;
                    text.resize(fit);
                    text += L"…";
                }
                // 标题与编辑图标之间保留一个窄空格。
                text += L"\u2009";
                GetTextExtentPoint32W(dc, text.c_str(), int(text.size()), &prefix);
                SelectObject(dc, old);
            }
            if (font)
                DeleteObject(font);
            if (dc)
                ReleaseDC(hwnd, dc);
        }
        pencilX = GetSystemMetricsForDpi(SM_CXSMICON, dpi) + MulDiv(12, dpi, 96) + prefix.cx;
        SetWindowTextW(hwnd, text.c_str());
        if (editIcon && captionEm != iconSize)
            updateEditIcon(iconDark);
        else
            positionEditIcon();
    }

    bool onPencil(int screenX) const {
        if (!ready || fullscreen || !view)
            return false;
        POINT point{screenX, 0};
        ScreenToClient(hwnd, &point);
        return abs(point.x - pencilX) <= MulDiv(13, GetDpiForWindow(hwnd), 96);
    }

    void resize() {
        if (!controller)
            return;
        RECT bounds{};
        GetClientRect(hwnd, &bounds);
        controller->put_Bounds(bounds);
    }

    void color() {
        auto& theme = boot["theme"];
        string bg = str(theme, "background", str(theme, "preset") == "light" ? "#ffffff" : "#0e151f");
        int r = 14, g = 21, b = 31;
        sscanf_s(bg.c_str(), "#%02x%02x%02x", &r, &g, &b);
        BOOL dark = r * 299 + g * 587 + b * 114 <= 145000;
        updateEditIcon(dark);
        DwmSetWindowAttribute(hwnd, 20, &dark, sizeof(dark));
        ComPtr<ICoreWebView2Controller2> c;
        if (controller && SUCCEEDED(controller.As(&c)))
            c->put_DefaultBackgroundColor({255, BYTE(r), BYTE(g), BYTE(b)});
    }

    bool toggle() {
        fullscreen = !fullscreen;
        if (fullscreen) {
            GetWindowPlacement(hwnd, &previous);
            MONITORINFO info = {sizeof(info)};
            GetMonitorInfoW(MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST), &info);
            auto rect = info.rcMonitor;
            SetWindowLongPtrW(hwnd, GWL_STYLE, WS_POPUP | WS_VISIBLE | WS_CLIPCHILDREN);
            SetWindowPos(hwnd, HWND_TOP, rect.left, rect.top, rect.right - rect.left, rect.bottom - rect.top,
                         SWP_FRAMECHANGED);
        } else {
            SetWindowLongPtrW(hwnd, GWL_STYLE, style | WS_VISIBLE);
            SetWindowPlacement(hwnd, &previous);
            SetWindowPos(hwnd, nullptr, 0, 0, 0, 0,
                         SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_FRAMECHANGED);
        }
        positionEditIcon();
        resize();
        return fullscreen;
    }

    void fail(HRESULT hr) {
        diagnostics::record(diagnostics::Event::Startup, DWORD(hr));
        wchar_t message[256];
        swprintf_s(message,
                   en ? L"Cannot start LogCatch. Check Microsoft Edge WebView2 Runtime (0x%08X)."
                      : L"无法启动 LogCatch，请检查 Microsoft Edge WebView2 运行时 (0x%08X)。",
                   unsigned(hr));
        MessageBoxW(hwnd, message, L"LogCatch Native", MB_ICONERROR);
        PostMessageW(hwnd, WM_CLOSE, 0, 0);
    }

    // All renderer resources are immutable bytes from this executable, including the CSP.
    HRESULT asset(ICoreWebView2*, ICoreWebView2WebResourceRequestedEventArgs* args) {
        ComPtr<ICoreWebView2WebResourceRequest> request;
        args->get_Request(&request);
        LPWSTR raw = nullptr;
        request->get_Uri(&raw);
        wstring uri(raw ? raw : L"");
        CoTaskMemFree(raw);
        ComPtr<ICoreWebView2WebResourceResponse> response;
        auto key = uri.starts_with(origin) ? uri.substr(std::size(origin) - 1) : wstring{};
        for (auto& file : files)
            if (key == file.name) {
                auto bytes = resource(file.id == 101 && en ? 102 : file.id);
                string source;
                // 把启动快照作为闭包参数注入桥接脚本，让首屏直接使用已保存的语言和主题。
                if (file.id == 104) {
                    Json config = boot;
                    config["messages"] = messages(en);
                    source = "((boot)=>{\n";
                    source.append(bytes);
                    source += "\n})(" + dump(config) + ");";
                    bytes = source;
                }
                ComPtr<IStream> body;
                body.Attach(
                    SHCreateMemStream(reinterpret_cast<const BYTE*>(bytes.data()), UINT(bytes.size())));
                wstring headers =
                    wstring(L"Content-Type: ") + file.mime +
                    L"; charset=utf-8\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff";
                env->CreateWebResourceResponse(body.Get(), 200, L"OK", headers.c_str(), &response);
                break;
            }
        if (!response)
            env->CreateWebResourceResponse(nullptr, 404, L"Not Found", L"", &response);
        return args->put_Response(response.Get());
    }

    // 后台线程只投递消息。投递成功时把所有权交给窗口线程，失败时由局部智能指针回收。
    void post(Json packet) {
        auto msg = std::make_unique<Message>();
        if (packet.contains("theme") || packet.contains("reload") || packet.contains("projectName"))
            msg->chrome = std::move(packet);
        else
            msg->text = wide(dump(packet));
        if (PostMessageW(hwnd, delivery, 0, reinterpret_cast<LPARAM>(msg.get())))
            msg.release();
    }

    void deliver(const Message& m) {
        if (!view)
            return;
        if (m.chrome.contains("reload")) {
            boot = m.chrome["reload"];
            en = boot["language"] == "en";
            title();
            SetTimer(hwnd, 3, 100, nullptr);
        } else if (m.chrome.contains("projectName")) {
            boot["projectName"] = m.chrome.at("projectName");
            title();
        } else if (m.chrome.contains("theme")) {
            boot["theme"] = m.chrome["theme"];
            color();
        } else
            view->PostWebMessageAsJson(m.text.c_str());
    }

    HRESULT receive(ICoreWebView2*, ICoreWebView2WebMessageReceivedEventArgs* args) {
        PWSTR source = nullptr;
        args->get_Source(&source);
        // 只有内嵌主页面可以调用原生接口，在解析消息或打开文件对话框之前先校验来源。
        bool trusted = source && !wcscmp(source, pageUrl);
        CoTaskMemFree(source);
        if (!trusted || !app)
            return S_OK;
        PWSTR payload = nullptr;
        if (FAILED(args->get_WebMessageAsJson(&payload)))
            return S_OK;
        auto body = utf8(payload);
        CoTaskMemFree(payload);
        auto packet = Json::parse(body, nullptr, false);
        if (!packet.is_object())
            return S_OK;
        auto name = str(packet, "name"), id = str(packet, "id");
        if (id.empty() || name.empty())
            return S_OK;
        try {
            if (name == "script-fault") {
                diagnostics::record(diagnostics::Event::Script, packet.value("source", 0u),
                                    packet.value("line", 0u), packet.value("column", 0u));
                return S_OK;
            }
            if (name == "paste-choice") {
                if (id == std::to_string(pasteSerial))
                    finishPaste(packet.value("accept", false));
                return S_OK;
            }
            if (name == "drop-files") {
                app->request(id, name, droppedFiles(args));
                return S_OK;
            }
            if (name == "fullscreen") {
                post({{"id", id}, {"value", toggle()}});
                return S_OK;
            }
            if (name == "ui-ready") {
                if (!ready) {
                    mark("ready");
                    ready = true;
                    KillTimer(hwnd, 4);
                    ShowWindow(hwnd, SW_SHOWNORMAL);
                    positionEditIcon();
                    controller->MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);
                    SetTimer(hwnd, 1, 500, nullptr);
                    SetTimer(hwnd, 2, 1200, nullptr);
                    app->request("", "discover-tools", nullptr);
                }
            }
            app->request(id, name, std::move(packet["data"]));
        } catch (const std::exception& e) {
            post({{"id", id}, {"error", localize(en, e.what())}});
        }
        return S_OK;
    }

    HRESULT created(HRESULT hr, ICoreWebView2Controller* ctrl) {
        mark("controller");
        if (FAILED(hr) || !ctrl) {
            fail(hr);
            return S_OK;
        }
        controller = ctrl;
        ctrl->get_CoreWebView2(&view);
        resize();
        color();
        ComPtr<ICoreWebView2Settings> s;
        view->get_Settings(&s);
        // 只允许可编辑区域的原生粘贴命令。由 WebView2 处理剪贴板、选区替换和撤销，
        // 不向脚本暴露读取剪贴板的接口。日志等区域仍使用应用自己的右键菜单。
        ComPtr<ICoreWebView2_11> menus;
        EventRegistrationToken menuToken{};
        bool registered =
            SUCCEEDED(view.As(&menus)) &&
            SUCCEEDED(menus->add_ContextMenuRequested(
                Callback<ICoreWebView2ContextMenuRequestedEventHandler>(
                    [this](ICoreWebView2*, ICoreWebView2ContextMenuRequestedEventArgs* args) -> HRESULT {
                        ComPtr<ICoreWebView2ContextMenuTarget> target;
                        ComPtr<ICoreWebView2ContextMenuItemCollection> items;
                        BOOL editable = FALSE;
                        UINT32 count = 0;
                        if (FAILED(args->get_ContextMenuTarget(&target)) ||
                            FAILED(target->get_IsEditable(&editable)) || !editable ||
                            FAILED(args->get_MenuItems(&items)) || FAILED(items->get_Count(&count)))
                            return args->put_Handled(TRUE);
                        finishPaste();
                        while (count) {
                            ComPtr<ICoreWebView2ContextMenuItem> item;
                            PWSTR name = nullptr;
                            --count;
                            if (SUCCEEDED(items->GetValueAtIndex(count, &item)))
                                item->get_Name(&name);
                            bool paste = name && !_wcsicmp(name, L"paste");
                            CoTaskMemFree(name);
                            if (!paste)
                                continue;
                            BOOL enabled = FALSE;
                            POINT pt{};
                            if (FAILED(item->get_CommandId(&pasteCommand)) ||
                                FAILED(item->get_IsEnabled(&enabled)) ||
                                FAILED(args->get_Location(&pt)) ||
                                FAILED(args->GetDeferral(&pasteWait)))
                                return S_OK;
                            pasteArgs = args;
                            args->put_Handled(TRUE);
                            mark("paste-menu");
                            // 页面重载或关闭也必须释放 WebView2 的延迟请求。
                            SetTimer(hwnd, 5, 32000, nullptr);
                            post({{"event", "paste-menu"},
                                  {"id", std::to_string(++pasteSerial)},
                                  {"x", pt.x}, {"y", pt.y}, {"enabled", !!enabled}});
                            return S_OK;
                        }
                        return args->put_Handled(TRUE);
                    })
                    .Get(),
                &menuToken));
        s->put_AreDefaultContextMenusEnabled(registered);
        s->put_AreDevToolsEnabled(FALSE);
        s->put_IsStatusBarEnabled(FALSE);
        s->put_IsZoomControlEnabled(FALSE);
        s->put_AreHostObjectsAllowed(FALSE);
        ComPtr<ICoreWebView2Settings3> s3;
        if (SUCCEEDED(s.As(&s3)))
            s3->put_AreBrowserAcceleratorKeysEnabled(FALSE);
        ComPtr<ICoreWebView2Settings5> s5;
        if (SUCCEEDED(s.As(&s5)))
            s5->put_IsPinchZoomEnabled(FALSE);
        EventRegistrationToken token{};
        view->AddWebResourceRequestedFilter(L"*", COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL);
        view->add_WebResourceRequested(
            Callback<ICoreWebView2WebResourceRequestedEventHandler>(this, &Window::asset).Get(), &token);
        // 只读取枚举和退出码，禁止读取可能带 URL、命令行的说明字段。
        view->add_ProcessFailed(Callback<ICoreWebView2ProcessFailedEventHandler>(
                                    [](ICoreWebView2*, ICoreWebView2ProcessFailedEventArgs* args) -> HRESULT {
                                        COREWEBVIEW2_PROCESS_FAILED_KIND kind{};
                                        COREWEBVIEW2_PROCESS_FAILED_REASON reason{};
                                        int code = 0;
                                        args->get_ProcessFailedKind(&kind);
                                        ComPtr<ICoreWebView2ProcessFailedEventArgs2> info;
                                        if (SUCCEEDED(args->QueryInterface(IID_PPV_ARGS(&info)))) {
                                            info->get_Reason(&reason);
                                            info->get_ExitCode(&code);
                                        }
                                        diagnostics::record(diagnostics::Event::Web, DWORD(kind),
                                                            info ? DWORD(reason) : MAXDWORD, DWORD(code));
                                        return S_OK;
                                    })
                                    .Get(),
                                &token);
        view->add_WebMessageReceived(
            Callback<ICoreWebView2WebMessageReceivedEventHandler>(this, &Window::receive).Get(), &token);
        view->add_NavigationStarting(
            Callback<ICoreWebView2NavigationStartingEventHandler>(
                [](ICoreWebView2*, ICoreWebView2NavigationStartingEventArgs* args) -> HRESULT {
                    PWSTR uri = nullptr;
                    args->get_Uri(&uri);
                    if (!uri || wcscmp(uri, pageUrl))
                        args->put_Cancel(TRUE);
                    CoTaskMemFree(uri);
                    return S_OK;
                })
                .Get(),
            &token);
        view->add_NewWindowRequested(
            Callback<ICoreWebView2NewWindowRequestedEventHandler>(
                [](ICoreWebView2*, ICoreWebView2NewWindowRequestedEventArgs* args) -> HRESULT {
                    return args->put_Handled(TRUE);
                })
                .Get(),
            &token);
        controller->put_IsVisible(TRUE);
        hr = view->Navigate(pageUrl);
        if (FAILED(hr))
            fail(hr);
        return S_OK;
    }

    HRESULT environment(HRESULT hr, ICoreWebView2Environment* value) {
        mark("environment");
        if (FAILED(hr) || !value) {
            fail(hr);
            return S_OK;
        }
        env = value;
        hr = env->CreateCoreWebView2Controller(
            hwnd, Callback<ICoreWebView2CreateCoreWebView2ControllerCompletedHandler>(this, &Window::created)
                      .Get());
        if (FAILED(hr))
            fail(hr);
        return S_OK;
    }

    void start(const Launch& args) {
        app = std::make_unique<Workbench>(hwnd, args, [this](Json packet) { post(std::move(packet)); });
        if (GetEnvironmentVariableW(L"LOGCATCH_STARTUP_TRACE", nullptr, 0))
            trace.open(args.root / "startup.log", std::ios::app);
        mark("host");
        boot = app->initial();
        en = boot["language"] == "en";
        title();
        color();
        SetTimer(hwnd, 4, 15000, nullptr);
        // Edge may hold its profile lock for seconds after the last window exits.
        // Reuse a second bounded profile on quick restart. No app state lives in either.
        auto profile = args.root / L"WebView2";
        if (GetFileAttributesW((profile / L"EBWebView" / L"lockfile").c_str()) != INVALID_FILE_ATTRIBUTES) {
            bool running = false;
            for (HWND other = nullptr; (other = FindWindowExW(nullptr, other, windowClass, nullptr));)
                if (other != hwnd && IsWindowVisible(other)) {
                    running = true;
                    break;
                }
            if (!running)
                profile = args.root / L"WebView2-restart";
        }
        auto hr = CreateCoreWebView2EnvironmentWithOptions(
            nullptr, profile.c_str(), nullptr,
            Callback<ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler>(this, &Window::environment)
                .Get());
        if (FAILED(hr))
            fail(hr);
    }

    LRESULT process(UINT msg, WPARAM w, LPARAM l) {
        switch (msg) {
        case delivery: {
            std::unique_ptr<Message> payload(reinterpret_cast<Message*>(l));
            deliver(*payload);
            return 0;
        }
        case activateMessage:
            if (!ready)
                return 0;
            if (IsIconic(hwnd))
                ShowWindow(hwnd, SW_RESTORE);
            SetForegroundWindow(hwnd);
            return IsWindowVisible(hwnd);
        case projectNameMessage:
            if (app)
                app->request("", "refresh-project-title", nullptr);
            return 0;
        case WM_NCMOUSEMOVE:
        case WM_NCMOUSELEAVE: {
            bool hover = msg == WM_NCMOUSEMOVE && w == HTCAPTION && onPencil(static_cast<short>(LOWORD(l)));
            if (hover != iconHovered) {
                iconHovered = hover;
                if (hover) {
                    TRACKMOUSEEVENT track{sizeof(track), TME_LEAVE | TME_NONCLIENT, hwnd, 0};
                    TrackMouseEvent(&track);
                }
                updateEditIcon(iconDark);
            }
            break;
        }
        case WM_SETCURSOR:
            if (LOWORD(l) == HTCAPTION && onPencil(static_cast<short>(LOWORD(GetMessagePos())))) {
                SetCursor(LoadCursorW(nullptr, IDC_HAND));
                return TRUE;
            }
            break;
        case WM_NCLBUTTONDOWN:
        case WM_NCLBUTTONDBLCLK:
            if (w == HTCAPTION && onPencil(static_cast<short>(LOWORD(l)))) {
                if (msg == WM_NCLBUTTONDOWN) {
                    SetForegroundWindow(hwnd);
                    controller->MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);
                    post({{"event", "edit-project-name"}, {"value", boot.at("projectName")}});
                }
                return 0;
            }
            break;
        case WM_GETMINMAXINFO: {
            auto info = reinterpret_cast<MINMAXINFO*>(l);
            auto dpi = GetDpiForWindow(hwnd);
            info->ptMinTrackSize = {MulDiv(1050, dpi, 96), MulDiv(700, dpi, 96)};
            return 0;
        }
        case WM_SETTINGCHANGE:
            if (app)
                title();
            break;
        case WM_DPICHANGED: {
            if (app) {
                title();
                color();
            }
            auto r = reinterpret_cast<RECT*>(l);
            SetWindowPos(hwnd, nullptr, r->left, r->top, r->right - r->left, r->bottom - r->top,
                         SWP_NOZORDER | SWP_NOACTIVATE);
            return 0;
        }
        case WM_TIMER:
            if (w == 5)
                finishPaste();
            if (w == 1 && app)
                app->timer();
            if (w == 2 && app) {
                KillTimer(hwnd, 2);
                app->request("", "update-check", {{"automatic", true}});
            }
            if (w == 3 && view) {
                KillTimer(hwnd, 3);
                finishPaste();
                view->Reload();
            }
            if (w == 4) {
                KillTimer(hwnd, 4);
                if (!ready)
                    fail(E_FAIL);
            }
            return 0;
        case WM_ENTERSIZEMOVE:
            sizing = true;
            break;
        case WM_EXITSIZEMOVE:
            sizing = false;
            if (app && !IsIconic(hwnd))
                title();
            break;
        case WM_SIZE:
            // 连续拖动时仅在松手后重新测量，最大化及还原时立即刷新。
            if (app && !sizing && (w == SIZE_MAXIMIZED || w == SIZE_RESTORED))
                title();
            if (controller) {
                controller->put_IsVisible(w != SIZE_MINIMIZED);
                if (w != SIZE_MINIMIZED)
                    resize();
            }
            return 0;
        case WM_MOVE:
            positionEditIcon();
            if (controller)
                controller->NotifyParentWindowPositionChanged();
            break;
        case WM_SETFOCUS:
            if (controller)
                controller->MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);
            return 0;
        case WM_CLOSE:
            diagnostics::record(diagnostics::Event::Close);
            finishPaste();
            mark("quit");
            if (editIcon) {
                DestroyWindow(editIcon);
                editIcon = nullptr;
            }
            ShowWindow(hwnd, SW_HIDE);
            if (controller)
                controller->Close();
            view.Reset();
            controller.Reset();
            env.Reset();
            DestroyWindow(hwnd);
            return 0;
        case WM_DESTROY:
            PostQuitMessage(0);
            return 0;
        }
        return DefWindowProcW(hwnd, msg, w, l);
    }
};

LRESULT CALLBACK proc(HWND hwnd, UINT msg, WPARAM w, LPARAM l) {
    auto window = reinterpret_cast<Window*>(GetWindowLongPtrW(hwnd, GWLP_USERDATA));
    if (msg == WM_NCCREATE) {
        window = static_cast<Window*>(reinterpret_cast<CREATESTRUCTW*>(l)->lpCreateParams);
        window->hwnd = hwnd;
        SetWindowLongPtrW(hwnd, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(window));
    }
    return window ? window->process(msg, w, l) : DefWindowProcW(hwnd, msg, w, l);
}

Launch parse(int count, wchar_t** argv) {
    Launch args;
    PWSTR base = nullptr;
    require(SUCCEEDED(SHGetKnownFolderPath(FOLDERID_RoamingAppData, 0, nullptr, &base)), "AppData");
    args.root = fs::path(base) / L"LogCatchNative";
    CoTaskMemFree(base);
    for (int i = 1; i < count; ++i) {
        wstring arg = argv[i];
        if (arg.starts_with(L"--user-data-dir="))
            args.root = fs::absolute(arg.substr(16));
        else if (arg.starts_with(L"--reopen-cache="))
            args.reopenCache = arg.substr(15);
        else if (arg.starts_with(L"--open-project="))
            args.reopen = utf8(arg.substr(15));
        else if (arg == L"--approved-files")
            args.approved = true;
        else if (arg.starts_with(L"--new-project"))
            args.fresh = true;
        else if (arg.starts_with(L"--files-list=")) {
            fs::path file(arg.substr(13));
            if (file.filename().wstring().starts_with(L"logcatch-native-files-") &&
                file.extension() == L".json" &&
                fs::equivalent(file.parent_path(), fs::temp_directory_path()) &&
                fs::file_size(file) < 128ull * 1024 * 1024) {
                auto manifest = readJson(file, array);
                if (manifest.is_array())
                    args.paths = std::move(manifest);
                else if (args.approved && manifest.is_object())
                    args.capture = manifest.value("capture", object);
                DeleteFileW(file.c_str());
            }
        } else if (!arg.starts_with(L"--") && (fs::is_regular_file(arg) || fs::is_directory(arg))) {
            auto name = pathText(fs::absolute(arg));
            if (std::find(args.paths.begin(), args.paths.end(), name) == args.paths.end())
                args.paths.push_back(name);
        }
    }
    return args;
}

// 安装器在临时目录调用此入口。通过进程映像路径区分安装版、便携版及其他安装目录。
int prepareInstall(const wchar_t* target, bool closeWindows) {
    const auto deadline = GetTickCount64() + 15000;
    for (HWND other = nullptr; (other = FindWindowExW(nullptr, other, windowClass, nullptr));) {
        DWORD pid = 0;
        GetWindowThreadProcessId(other, &pid);
        HANDLE process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE, FALSE, pid);
        if (!process)
            continue;
        wchar_t path[32768];
        DWORD length = 32768;
        const bool matches = QueryFullProcessImageNameW(process, 0, path, &length) && !_wcsicmp(path, target);
        if (!matches) {
            CloseHandle(process);
            continue;
        }
        if (!closeWindows) {
            CloseHandle(process);
            return ERROR_SHARING_VIOLATION;
        }
        // 常规关闭让采集、缓存及后台任务正常收尾，超时不强杀。
        DWORD current = 0;
        GetWindowThreadProcessId(other, &current);
        const auto now = GetTickCount64();
        bool exited = now < deadline && current == pid && PostMessageW(other, WM_CLOSE, 0, 0) &&
                      WaitForSingleObject(process, static_cast<DWORD>(deadline - now)) == WAIT_OBJECT_0;
        CloseHandle(process);
        if (!exited)
            return ERROR_TIMEOUT;
        other = nullptr;
    }
    return 0;
}

int run(HINSTANCE instance, const Launch& args) {
    diagnostics::Session diagnosticsSession(args.root);
    Window window;
    WNDCLASSEXW cls{sizeof(cls)};
    cls.hInstance = instance;
    cls.lpfnWndProc = proc;
    cls.lpszClassName = windowClass;
    cls.hIcon = LoadIconW(instance, MAKEINTRESOURCEW(1));
    cls.hCursor = LoadCursorW(nullptr, IDC_ARROW);
    require(RegisterClassExW(&cls), "RegisterClass");
    RECT work{};
    SystemParametersInfoW(SPI_GETWORKAREA, 0, &work, 0);
    auto dpi = GetDpiForSystem();
    int width = std::min<int>(MulDiv(1480, dpi, 96), work.right - work.left);
    int height = std::min<int>(MulDiv(950, dpi, 96), work.bottom - work.top);
    HWND hwnd = CreateWindowExW(0, windowClass, L"LogCatch", window.style,
                                (work.left + work.right - width) / 2, (work.top + work.bottom - height) / 2,
                                width, height, nullptr, nullptr, instance, &window);
    require(hwnd != nullptr, "CreateWindow");
    diagnosticsSession.watch(hwnd);
    window.start(args);
    MSG msg{};
    while (GetMessageW(&msg, nullptr, 0, 0) > 0) {
        TranslateMessage(&msg);
        DispatchMessageW(&msg);
    }
    window.app.reset();
    while (PeekMessageW(&msg, nullptr, delivery, delivery, PM_REMOVE))
        delete reinterpret_cast<Message*>(msg.lParam);
    diagnosticsSession.exitStatus = window.ready ? 0 : 2;
    return window.ready ? 0 : 1;
}
} // namespace

int WINAPI wWinMain(HINSTANCE instance, HINSTANCE, PWSTR, int) {
    int count = 0;
    auto argv = CommandLineToArgvW(GetCommandLineW(), &count);
    if (count == 3 && (!wcscmp(argv[1], L"--install-check") || !wcscmp(argv[1], L"--install-close"))) {
        int result = prepareInstall(argv[2], !wcscmp(argv[1], L"--install-close"));
        LocalFree(argv);
        return result;
    }
    // 单独保存安装语言，不创建项目或启动界面。
    if (count >= 3 && !wcscmp(argv[1], L"--install-language")) {
        int result = 1;
        try {
            const bool en = !wcscmp(argv[2], L"1033");
            if (en || !wcscmp(argv[2], L"2052")) {
                auto args = parse(count - 2, argv + 2);
                fs::create_directories(args.root);
                Settings(args.root).save({{"language", en ? "en" : "zh-CN"}});
                result = 0;
            }
        } catch (const std::exception&) {
            // 由安装器用所选语言提示错误。
        }
        LocalFree(argv);
        return result;
    }
    if (count > 1 && !wcscmp(argv[1], L"--shell")) {
        LocalFree(argv);
        return shellMain();
    }
    SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    SetCurrentProcessExplicitAppUserModelID(L"dev.logcatch.native");
    if (FAILED(OleInitialize(nullptr)))
        return 1;
    int code = 1;
    try {
        // 在解析项目或消费 Explorer 的临时文件列表之前补齐运行库，安装成功后沿用原始启动参数。
        webview::Mode mode = webview::Mode::Launch;
        if (count > 1) {
            wstring arg = argv[1];
            if (arg == L"--webview-check")
                mode = webview::Mode::Check;
            else if (arg == L"--webview-setup")
                mode = webview::Mode::Setup;
            else if (arg == L"--webview-offline")
                mode = webview::Mode::Offline;
        }
        const bool silent = mode != webview::Mode::Launch && count > 2 && !wcscmp(argv[2], L"--quiet");
        int language = 0;
        if (mode != webview::Mode::Launch && count > 2) {
            if (!wcscmp(argv[count - 1], L"--lang=1033"))
                language = 1033;
            else if (!wcscmp(argv[count - 1], L"--lang=2052"))
                language = 2052;
        }
        code = webview::prepare(mode, silent, language);
        if (!code && mode == webview::Mode::Launch)
            code = run(instance, parse(count, argv));
    } catch (const std::exception& e) {
        MessageBoxW(nullptr, wide(localize(false, e.what())).c_str(), L"LogCatch Native", MB_ICONERROR);
    }
    LocalFree(argv);
    OleUninitialize();
    return code;
}
