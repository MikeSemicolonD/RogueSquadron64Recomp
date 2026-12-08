#include "ra_http.h"

#include <condition_variable>
#include <deque>
#include <mutex>
#include <thread>

namespace rs64::ra {

namespace {

struct Job {
    std::string url;
    std::string body;
    std::string content_type;
    HttpDone done;
};

std::mutex s_mtx;
std::condition_variable s_cv;
std::deque<Job> s_jobs;
std::string s_ua = "RogueSquadron64Recomp";

void worker()
{

    for (;;)
    {
        Job job;
        std::string ua;

        std::unique_lock<std::mutex> lk(s_mtx);

        s_cv.wait(lk, [] { return !s_jobs.empty(); });
        job = std::move(s_jobs.front());
        s_jobs.pop_front();
        ua = s_ua;
        lk.unlock();

        std::string body;
        const int status = http_fetch(job.url, job.body, job.content_type, ua, body);

        job.done(status, std::move(body));
    }
}

}

void http_set_user_agent(const std::string& ua)
{

    std::lock_guard<std::mutex> lk(s_mtx);

    s_ua = ua;
}

void http_request(const std::string& url, const std::string& body, const std::string& content_type, HttpDone done)
{

    static std::once_flag s_start;

    std::call_once(s_start, [] { std::thread(worker).detach(); });

    std::lock_guard<std::mutex> lk(s_mtx);

    s_jobs.push_back(Job{ url, body, content_type, std::move(done) });
    s_cv.notify_one();
}

}
