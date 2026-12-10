#include "game/banner.h"
#include "check.h"
#include <cstdio>

using rs64::banner::Item;
using rs64::banner::Queue;

int main()
{

    // banner_queue_order: one at a time, in push order, each for its seconds
    Queue q;

    q.push({ "A", {}, 2 });
    q.push({ "B", {}, 1 });
    q.push({ "C", {}, 1 });

    CHECK(q.current(10.0)->text == "A");
    CHECK(q.current(11.9)->text == "A");
    CHECK(q.current(12.0)->text == "B");
    CHECK(q.current(12.5)->text == "B");
    CHECK(q.current(13.0)->text == "C");

    // banner_expires
    CHECK(q.current(14.0) == nullptr);
    CHECK(q.current(20.0) == nullptr);

    // a banner pushed while the queue was idle starts when first asked for, not at its push
    q.push({ "D", {}, 1 });
    CHECK(q.current(50.0)->text == "D");
    CHECK(q.current(50.9)->text == "D");
    CHECK(q.current(51.0) == nullptr);

    // banner_null_text_rejected
    CHECK(!q.push({ "", {}, 1 }));
    CHECK(!q.push({ "E", {}, 0 }));
    CHECK(q.current(60.0) == nullptr);

    std::printf("banner_test: ok\n");

    return 0;
}
