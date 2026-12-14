// 应用更新和 WebView2 引导程序共用的 HTTPS 读取器，禁止降级到明文 HTTP。
#include "http.h"
#include <winhttp.h>
#include <array>

namespace {
struct Event {
    HANDLE h;

    ~Event() {
        if (h)
            CloseHandle(h);
    }
};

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
    Event done{CreateEventW(nullptr, FALSE, FALSE, nullptr)},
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

} // namespace

void readHttps(const wstring& host, const wstring& path, HANDLE stop, const HttpChunk& chunk, DWORD* length) {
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
    // 部分代理使用分块传输，不提供总长度。调用者此时只显示已下载字节数。
    if (length) {
        size = sizeof(*length);
        if (!WinHttpQueryHeaders(h, WINHTTP_QUERY_CONTENT_LENGTH | WINHTTP_QUERY_FLAG_NUMBER, nullptr, length,
                                 &size, nullptr))
            *length = 0;
    }
    for (;;) {
        request.wait(WinHttpReadData(h, request.bytes.data(), DWORD(request.bytes.size()), nullptr),
                     WINHTTP_CALLBACK_STATUS_READ_COMPLETE);
        if (!request.length)
            break;
        chunk(std::string_view(request.bytes.data(), request.length));
    }
}
