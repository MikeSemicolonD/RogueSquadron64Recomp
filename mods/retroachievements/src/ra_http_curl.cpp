// The Linux and macOS transport: the system's libcurl, opened at run time so the build needs no curl headers and a system without it only loses achievements.
#include "ra_http.h"

#include <cstdio>
#include <dlfcn.h>

namespace rs64::ra {

namespace {

// libcurl's stable ABI values (curl/curl.h): option ids are type base + number.
constexpr int kOptWriteData = 10001;
constexpr int kOptUrl = 10002;
constexpr int kOptPostFields = 10015;
constexpr int kOptUserAgent = 10018;
constexpr int kOptHttpHeader = 10023;
constexpr int kOptWriteFunction = 20011;
constexpr int kOptTimeout = 13;
constexpr int kOptFollowLocation = 52;
constexpr int kOptPostFieldSize = 60;
constexpr int kOptNoSignal = 99;
constexpr int kInfoResponseCode = 0x200002;
constexpr long kGlobalDefault = 3;
constexpr long kTimeoutSeconds = 30;

struct Curl {
    int (*global_init)(long);
    void* (*easy_init)();
    int (*easy_setopt)(void*, int, ...);
    int (*easy_perform)(void*);
    int (*easy_getinfo)(void*, int, ...);
    void (*easy_cleanup)(void*);
    void* (*slist_append)(void*, const char*);
    void (*slist_free_all)(void*);
};

const Curl* load()
{

    static Curl s_curl{};
    static const bool s_ok = [] {

#if defined(__APPLE__)
        const char* names[] = { "libcurl.4.dylib", "/usr/lib/libcurl.4.dylib" };
#else
        const char* names[] = { "libcurl.so.4", "libcurl-gnutls.so.4" };
#endif

        void* lib = nullptr;

        for (const char* n : names)
        {
            if (!lib) lib = dlopen(n, RTLD_NOW | RTLD_LOCAL);
        }

        if (!lib)
        {
            fprintf(stderr, "[ra] libcurl not found: achievements stay offline\n");

            return false;
        }

        s_curl.global_init = (int (*)(long))dlsym(lib, "curl_global_init");
        s_curl.easy_init = (void* (*)())dlsym(lib, "curl_easy_init");
        s_curl.easy_setopt = (int (*)(void*, int, ...))dlsym(lib, "curl_easy_setopt");
        s_curl.easy_perform = (int (*)(void*))dlsym(lib, "curl_easy_perform");
        s_curl.easy_getinfo = (int (*)(void*, int, ...))dlsym(lib, "curl_easy_getinfo");
        s_curl.easy_cleanup = (void (*)(void*))dlsym(lib, "curl_easy_cleanup");
        s_curl.slist_append = (void* (*)(void*, const char*))dlsym(lib, "curl_slist_append");
        s_curl.slist_free_all = (void (*)(void*))dlsym(lib, "curl_slist_free_all");

        const bool all = s_curl.global_init && s_curl.easy_init && s_curl.easy_setopt && s_curl.easy_perform && s_curl.easy_getinfo && s_curl.easy_cleanup && s_curl.slist_append && s_curl.slist_free_all;

        if (all) s_curl.global_init(kGlobalDefault);

        return all;
    }();

    return s_ok ? &s_curl : nullptr;
}

size_t append(char* data, size_t size, size_t count, void* user)
{

    static_cast<std::string*>(user)->append(data, size * count);

    return size * count;
}

}

int http_fetch(const std::string& url, const std::string& body, const std::string& content_type, const std::string& ua, std::string& out)
{

    const Curl* c = load();
    void* h = c ? c->easy_init() : nullptr;

    if (!h) return 0;

    void* headers = content_type.empty() ? nullptr : c->slist_append(nullptr, ("Content-Type: " + content_type).c_str());

    c->easy_setopt(h, kOptUrl, url.c_str());
    c->easy_setopt(h, kOptUserAgent, ua.c_str());
    c->easy_setopt(h, kOptNoSignal, 1L);
    c->easy_setopt(h, kOptTimeout, kTimeoutSeconds);
    c->easy_setopt(h, kOptFollowLocation, 1L);
    c->easy_setopt(h, kOptWriteFunction, &append);
    c->easy_setopt(h, kOptWriteData, &out);

    if (headers) c->easy_setopt(h, kOptHttpHeader, headers);

    if (!body.empty())
    {
        c->easy_setopt(h, kOptPostFieldSize, (long)body.size());
        c->easy_setopt(h, kOptPostFields, body.data());
    }

    long code = 0;

    if (c->easy_perform(h) == 0) c->easy_getinfo(h, kInfoResponseCode, &code);

    c->easy_cleanup(h);

    if (headers) c->slist_free_all(headers);

    return (int)code;
}

void http_set_java_vm(const void*) {}

}
