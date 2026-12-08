// HTTP for rc_client, on one worker thread. The transport is the platform's own: WinHTTP, libcurl (loaded at run time) or Android's HttpURLConnection.
#pragma once
#include <functional>
#include <string>

namespace rs64::ra {

// status is the HTTP status, or 0 when the server could not be reached; done always runs, on the worker thread.
using HttpDone = std::function<void(int status, std::string body)>;

void http_set_user_agent(const std::string& ua);

// A POST when body is non-empty, else a GET.
void http_request(const std::string& url, const std::string& body, const std::string& content_type, HttpDone done);

// The platform transport, run on the worker thread: the response body goes in out, the return is the status (0 = unreachable).
int http_fetch(const std::string& url, const std::string& body, const std::string& content_type, const std::string& ua, std::string& out);

// Android: the game's JavaVM (the host's "android.jvm" service), needed before the first request.
void http_set_java_vm(const void* vm);

}
