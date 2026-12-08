// The Android transport: java.net.HttpURLConnection through JNI. Only system classes are used, so the worker thread's class loader finds them.
#include "ra_http.h"

#include <android/log.h>
#include <jni.h>

namespace rs64::ra {

namespace {

constexpr jint kTimeoutMs = 30000;
JavaVM* s_vm = nullptr;

// True (and clears it) when the last call threw.
bool threw(JNIEnv* env)
{

    if (!env->ExceptionCheck()) return false;

    env->ExceptionClear();

    return true;
}

// The whole stream as bytes; empty when there is none.
std::string read_all(JNIEnv* env, jobject stream)
{

    std::string out;

    if (!stream) return out;

    jclass is_cls = env->GetObjectClass(stream);
    jmethodID read = env->GetMethodID(is_cls, "read", "([B)I");
    jmethodID close = env->GetMethodID(is_cls, "close", "()V");
    jbyteArray buf = env->NewByteArray(8192);

    for (;;)
    {
        const jint n = env->CallIntMethod(stream, read, buf);

        if (threw(env) || n <= 0) break;

        const size_t at = out.size();

        out.resize(at + (size_t)n);
        env->GetByteArrayRegion(buf, 0, n, reinterpret_cast<jbyte*>(&out[at]));
    }

    env->CallVoidMethod(stream, close);
    threw(env);
    env->DeleteLocalRef(buf);
    env->DeleteLocalRef(is_cls);

    return out;
}

int run(JNIEnv* env, const std::string& url, const std::string& body, const std::string& content_type, const std::string& ua, std::string& out)
{

    jclass url_cls = env->FindClass("java/net/URL");
    jobject url_obj = env->NewObject(url_cls, env->GetMethodID(url_cls, "<init>", "(Ljava/lang/String;)V"), env->NewStringUTF(url.c_str()));

    if (threw(env)) return 0;

    jobject conn = env->CallObjectMethod(url_obj, env->GetMethodID(url_cls, "openConnection", "()Ljava/net/URLConnection;"));

    if (threw(env) || !conn) return 0;

    jclass hc = env->FindClass("java/net/HttpURLConnection");
    jmethodID set_prop = env->GetMethodID(hc, "setRequestProperty", "(Ljava/lang/String;Ljava/lang/String;)V");

    env->CallVoidMethod(conn, env->GetMethodID(hc, "setConnectTimeout", "(I)V"), kTimeoutMs);
    env->CallVoidMethod(conn, env->GetMethodID(hc, "setReadTimeout", "(I)V"), kTimeoutMs);
    env->CallVoidMethod(conn, set_prop, env->NewStringUTF("User-Agent"), env->NewStringUTF(ua.c_str()));

    if (!content_type.empty()) env->CallVoidMethod(conn, set_prop, env->NewStringUTF("Content-Type"), env->NewStringUTF(content_type.c_str()));

    if (!body.empty())
    {
        env->CallVoidMethod(conn, env->GetMethodID(hc, "setRequestMethod", "(Ljava/lang/String;)V"), env->NewStringUTF("POST"));
        env->CallVoidMethod(conn, env->GetMethodID(hc, "setDoOutput", "(Z)V"), JNI_TRUE);

        jobject os = env->CallObjectMethod(conn, env->GetMethodID(hc, "getOutputStream", "()Ljava/io/OutputStream;"));

        if (threw(env) || !os) return 0;

        jclass os_cls = env->GetObjectClass(os);
        jbyteArray data = env->NewByteArray((jsize)body.size());

        env->SetByteArrayRegion(data, 0, (jsize)body.size(), reinterpret_cast<const jbyte*>(body.data()));
        env->CallVoidMethod(os, env->GetMethodID(os_cls, "write", "([B)V"), data);
        env->CallVoidMethod(os, env->GetMethodID(os_cls, "close", "()V"));

        if (threw(env)) return 0;
    }

    const jint code = env->CallIntMethod(conn, env->GetMethodID(hc, "getResponseCode", "()I"));

    if (threw(env)) return 0;

    // A 4xx/5xx body comes from the error stream; rc_client reads its JSON error message.
    jobject in = env->CallObjectMethod(conn, env->GetMethodID(hc, "getInputStream", "()Ljava/io/InputStream;"));

    if (threw(env) || !in) in = env->CallObjectMethod(conn, env->GetMethodID(hc, "getErrorStream", "()Ljava/io/InputStream;"));

    threw(env);
    out = read_all(env, in);
    env->CallVoidMethod(conn, env->GetMethodID(hc, "disconnect", "()V"));
    threw(env);

    return (int)code;
}

}

void http_set_java_vm(const void* vm)
{
    s_vm = (JavaVM*)vm;
}

int http_fetch(const std::string& url, const std::string& body, const std::string& content_type, const std::string& ua, std::string& out)
{

    JNIEnv* env = nullptr;

    if (!s_vm || s_vm->AttachCurrentThread(&env, nullptr) != JNI_OK || !env)
    {
        __android_log_print(ANDROID_LOG_WARN, "rs64", "[ra] no Java VM: achievements stay offline");

        return 0;
    }

    // Each request's local references are freed with its frame; the worker thread stays attached.
    env->PushLocalFrame(64);

    const int status = run(env, url, body, content_type, ua, out);

    env->PopLocalFrame(nullptr);

    return status;
}

}
