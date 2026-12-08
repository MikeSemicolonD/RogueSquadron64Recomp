// The Windows transport: WinHTTP.
#include "ra_http.h"

#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <winhttp.h>

namespace rs64::ra {

namespace {

std::wstring widen(const std::string& s)
{

    if (s.empty()) return {};

    const int n = MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), nullptr, 0);
    std::wstring w((size_t)n, L'\0');

    MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), w.data(), n);

    return w;
}

int run(HINTERNET session, const std::string& url_utf8, const std::string& body, const std::string& content_type, std::string& out)
{

    const std::wstring url = widen(url_utf8);
    URL_COMPONENTS uc{};
    wchar_t host[256] = {};
    wchar_t path[2048] = {};

    uc.dwStructSize = sizeof(uc);
    uc.lpszHostName = host;
    uc.dwHostNameLength = 256;
    uc.lpszUrlPath = path;
    uc.dwUrlPathLength = 2048;
    uc.dwExtraInfoLength = (DWORD)-1;

    if (!WinHttpCrackUrl(url.c_str(), 0, 0, &uc)) return 0;

    std::wstring full_path(path, uc.dwUrlPathLength);

    if (uc.lpszExtraInfo) full_path.append(uc.lpszExtraInfo, uc.dwExtraInfoLength);

    HINTERNET conn = WinHttpConnect(session, host, uc.nPort, 0);

    if (!conn) return 0;

    const DWORD flags = uc.nScheme == INTERNET_SCHEME_HTTPS ? WINHTTP_FLAG_SECURE : 0;
    HINTERNET req = WinHttpOpenRequest(conn, body.empty() ? L"GET" : L"POST", full_path.c_str(), nullptr, WINHTTP_NO_REFERER, WINHTTP_DEFAULT_ACCEPT_TYPES, flags);
    int status = 0;

    if (req) {
        const std::wstring headers = content_type.empty() ? std::wstring() : L"Content-Type: " + widen(content_type);
        const BOOL sent = WinHttpSendRequest(req, headers.empty() ? WINHTTP_NO_ADDITIONAL_HEADERS : headers.c_str(), (DWORD)-1, (LPVOID)body.data(), (DWORD)body.size(), (DWORD)body.size(), 0);

        if (sent && WinHttpReceiveResponse(req, nullptr)) {
            DWORD code = 0;
            DWORD size = sizeof(code);

            WinHttpQueryHeaders(req, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER, WINHTTP_HEADER_NAME_BY_INDEX, &code, &size, WINHTTP_NO_HEADER_INDEX);
            status = (int)code;

            DWORD avail = 0;

            while (WinHttpQueryDataAvailable(req, &avail) && avail > 0)
            {
                const size_t at = out.size();
                DWORD got = 0;

                out.resize(at + avail);

                if (!WinHttpReadData(req, out.data() + at, avail, &got)) break;

                out.resize(at + got);
            }
        }

        WinHttpCloseHandle(req);
    }

    WinHttpCloseHandle(conn);

    return status;
}

}

int http_fetch(const std::string& url, const std::string& body, const std::string& content_type, const std::string& ua, std::string& out)
{

    // Only the worker thread calls this, so one session serves every request.
    static HINTERNET s_session = WinHttpOpen(widen(ua).c_str(), WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY, WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, 0);

    return s_session ? run(s_session, url, body, content_type, out) : 0;
}

void http_set_java_vm(const void*) {}

}
