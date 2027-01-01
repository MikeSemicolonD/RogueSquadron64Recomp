#include "net/net_core.h"
#include "net/crypto_session.h"
#include "check.h"
#include <algorithm>
#include <cstring>
#include <cstdio>
#include <cstdlib>

using namespace rs64::net;

static void test_launch_and_bye_roundtrip() {
    const std::string h = "rs64-ls v2\nseed=1\nlevel=0\n---\n";
    const std::vector<uint8_t> b = encode_launch(h);
    std::string out;
    CHECK(message_type(b.data(), b.size()) == (uint8_t)Msg::Launch);
    CHECK(decode_launch(b.data(), b.size(), &out) && out == h);
    CHECK(!decode_launch(b.data(), b.size() - 1, &out));
    const std::vector<uint8_t> y = encode_bye(ByeReason::Desync, 1234);
    ByeReason r = ByeReason::Finished;
    uint32_t f = 0;
    CHECK(decode_bye(y.data(), y.size(), &r, &f) && r == ByeReason::Desync && f == 1234);
    std::vector<uint8_t> bad = y;
    bad[2] = 9;
    CHECK(!decode_bye(bad.data(), bad.size(), &r, &f));
}

static void test_state_roundtrip_and_bounds() {
    StatePacket s;
    s.seq = 77;
    for (int i = 0; i < 3; ++i) {
        s.pos[i] = 1.5f + i;
        s.fwd[i] = -0.25f * i;
        s.down[i] = 0.5f;
        s.vel[i] = 3.0f - i;
    }
    for (int i = 0; i < 6; ++i) s.pad[i] = (uint8_t)(0x10 + i);
    s.foil = 200;
    s.head[0] = -80.0f;
    s.head[1] = 0.25f;
    s.shots[0] = 3;
    s.shots[1] = 255;
    s.walk = 0.5f;
    s.sent_ms = 123456789u;
    const std::vector<uint8_t> b = encode_state(s);
    CHECK(message_type(b.data(), b.size()) == (uint8_t)Msg::State);
    StatePacket q;
    CHECK(decode_state(b.data(), b.size(), &q));
    CHECK(q.seq == 77 && q.pos[2] == 3.5f && q.fwd[1] == -0.25f && q.vel[0] == 3.0f && q.pad[5] == 0x15 && q.foil == 200 && q.sent_ms == 123456789u);
    CHECK(q.head[0] == -80.0f && q.head[1] == 0.25f && q.shots[0] == 3 && q.shots[1] == 255 && q.walk == 0.5f);
    for (size_t n = 0; n < b.size(); ++n) CHECK(!decode_state(b.data(), n, &q));
    std::vector<uint8_t> longer = b;
    longer.push_back(0);
    CHECK(!decode_state(longer.data(), longer.size(), &q));

    // A head angle past half a turn (degrees) never reaches the puppet; -80 (a full look down) does.
    s.head[0] = 200.0f;
    const std::vector<uint8_t> wild = encode_state(s);
    CHECK(!decode_state(wild.data(), wild.size(), &q));
    s.head[0] = 0.0f;
    s.walk = 1.5f;
    const std::vector<uint8_t> wild_walk = encode_state(s);
    CHECK(!decode_state(wild_walk.data(), wild_walk.size(), &q));
}

static void test_result_presence_and_state_epoch() {
    uint8_t e = 0, v = 0;
    const std::vector<uint8_t> r = encode_result(7, 2);
    CHECK(message_type(r.data(), r.size()) == (uint8_t)Msg::Result);
    CHECK(decode_result(r.data(), r.size(), &e, &v) && e == 7 && v == 2);
    std::vector<uint8_t> bad = r;
    bad[3] = 4;
    CHECK(!decode_result(bad.data(), bad.size(), &e, &v));
    CHECK(!decode_result(r.data(), r.size() - 1, &e, &v));
    const std::vector<uint8_t> p = encode_presence(3, 1);
    CHECK(message_type(p.data(), p.size()) == (uint8_t)Msg::Presence);
    CHECK(decode_presence(p.data(), p.size(), &e, &v) && e == 3 && v == 1);
    std::vector<uint8_t> badp = p;
    badp[3] = 2;
    CHECK(!decode_presence(badp.data(), badp.size(), &e, &v));
    EndClip clip;
    clip.epoch = 7;
    clip.args[0] = 0x229;
    clip.args[2] = 0x3E99999Au;
    const std::vector<uint8_t> ec = encode_end_clip(clip);
    EndClip clip_back;
    CHECK(message_type(ec.data(), ec.size()) == (uint8_t)Msg::EndClip);
    CHECK(decode_end_clip(ec.data(), ec.size(), &clip_back) && clip_back.epoch == 7 && clip_back.args[0] == 0x229 && clip_back.args[2] == 0x3E99999Au);
    CHECK(!decode_end_clip(ec.data(), ec.size() - 1, &clip_back));
    StatePacket s;
    s.seq = 5;
    s.flags = rs64::net::kStateDown;
    s.epoch = 9;
    StatePacket q;
    const std::vector<uint8_t> b = encode_state(s);
    CHECK(decode_state(b.data(), b.size(), &q) && q.epoch == 9 && q.seq == 5 && q.flags == kStateDown);
}

static void test_obj_snapshot_and_event() {
    ObjSnapshot s;
    s.epoch = 4;
    s.seq = 99;
    for (int i = 0; i < 128; ++i) {
        s.bools[i] = (uint8_t)(i & 1);
        s.counts[i] = i * 3 - 50;
    }
    for (int i = 0; i < 8; ++i) s.timers[i] = 1.5f * i;
    const std::vector<uint8_t> b = encode_obj(s);
    s.lives = 2;
    const std::vector<uint8_t> b2 = encode_obj(s);
    CHECK(b2.size() == 680 && message_type(b2.data(), b2.size()) == (uint8_t)Msg::Obj);
    ObjSnapshot q2;
    CHECK(decode_obj(b2.data(), b2.size(), &q2) && q2.lives == 2);
    ObjSnapshot q;
    CHECK(decode_obj(b.data(), b.size(), &q));
    CHECK(q.epoch == 4 && q.seq == 99 && q.bools[127] == 1 && q.counts[0] == -50 && q.counts[127] == 331 && q.timers[7] == 10.5f);
    CHECK(!decode_obj(b.data(), b.size() - 1, &q));
}

static void test_mission_id() {
    const std::vector<uint8_t> b = encode_mission(42);
    CHECK(message_type(b.data(), b.size()) == (uint8_t)Msg::Mission);
    uint8_t id = 0;
    CHECK(decode_mission(b.data(), b.size(), &id) && id == 42);
    CHECK(!decode_mission(b.data(), b.size() - 1, &id));
}

static void test_life_lost() {
    const std::vector<uint8_t> b = encode_life_lost(6);
    CHECK(message_type(b.data(), b.size()) == (uint8_t)Msg::Life);
    uint8_t e = 0;
    CHECK(decode_life_lost(b.data(), b.size(), &e) && e == 6);
    CHECK(!decode_life_lost(b.data(), b.size() - 1, &e));
}

static void test_hello_roundtrip() {
    Hello h{kProtocol, 0xC0FFEE01u, 1, 1};
    for (size_t i = 0; i < kPakeNonce; ++i) h.nonce[i] = (uint8_t)(i * 7);
    const std::vector<uint8_t> b = encode_hello(h);
    CHECK(message_type(b.data(), b.size()) == (uint8_t)Msg::Hello);
    Hello out{};
    CHECK(decode_hello(b.data(), b.size(), &out) && out.protocol == kProtocol && out.build == 0xC0FFEE01u && out.role == 1 && out.locked == 1);
    CHECK(memcmp(out.nonce, h.nonce, kPakeNonce) == 0);
    CHECK(!decode_hello(b.data(), b.size() - 1, &out));
    const char name[3] = {'W', 'E', 'D'};
    const std::vector<uint8_t> nb = encode_name(name);
    char got[3] = {};
    CHECK(message_type(nb.data(), nb.size()) == (uint8_t)Msg::Name && decode_name(nb.data(), nb.size(), got) && memcmp(got, "WED", 3) == 0);
    CHECK(!decode_name(nb.data(), nb.size() - 1, got));
    const std::vector<uint8_t> sb = encode_ship("red_wing");
    std::string ship;
    CHECK(message_type(sb.data(), sb.size()) == (uint8_t)Msg::Ship && decode_ship(sb.data(), sb.size(), &ship) && ship == "red_wing");
    CHECK(!decode_ship(sb.data(), sb.size() - 1, &ship));
    const std::string line = "larger_object_pool\t1.0.0\tLarger Object Pool\n";
    const std::vector<uint8_t> mb = encode_mods(line);
    std::string mods;
    CHECK(message_type(mb.data(), mb.size()) == (uint8_t)Msg::Mods && decode_mods(mb.data(), mb.size(), &mods) && mods == line);
    CHECK(!decode_mods(mb.data(), mb.size() - 1, &mods));
    std::string many;
    while (many.size() < 2 * kMaxPacket) many += line;
    const std::vector<uint8_t> cut = encode_mods(many);
    CHECK(cut.size() <= kMaxPacket && decode_mods(cut.data(), cut.size(), &mods) && !mods.empty() && mods.size() % line.size() == 0);
    const std::vector<uint8_t> stock = encode_ship("");
    CHECK(decode_ship(stock.data(), stock.size(), &ship) && ship.empty());
    // A peer on another protocol still reads as a HELLO, so the lobby can say VERSION MISMATCH.
    std::vector<uint8_t> other = encode_hello(Hello{(uint16_t)(kProtocol + 1), 7u, 0});
    other[0] = (uint8_t)(kProtocol + 1);
    CHECK(message_type(other.data(), other.size()) == (uint8_t)Msg::Hello);
    CHECK(decode_hello(other.data(), other.size(), &out) && out.protocol == kProtocol + 1 && out.build == 7u);
}

static void test_address_editor() {
    AddressEditor a;
    CHECK(AddressEditor::parse("192.168.1.20", &a));
    CHECK(a.text() == "192.168.1.20");
    // The menu font gains a period (its unused Ü glyph, see ensure_menu_period).
    CHECK(a.label() == "192.168.1.20");
    a.editing = true;
    a.cursor = 1;
    CHECK(a.label() == "192.<168>.1.20");
    a.step(+100);
    CHECK(a.octet[1] == 255);
    a.step(-300);
    CHECK(a.octet[1] == 0);
    a.move(+1);
    a.move(+1);
    a.move(+1);
    CHECK(a.cursor == 3);
    a.move(-4);
    CHECK(a.cursor == 0);
    CHECK(!AddressEditor::parse("300.1.1.1", &a));
    CHECK(!AddressEditor::parse("1.2.3", &a));
    CHECK(!AddressEditor::parse("::1", &a));
    CHECK(!AddressEditor::parse("1.2.3.4.5", &a));
    CHECK(!AddressEditor::parse("1..3.4", &a));
}

static void test_code_editor() {
    CodeEditor c;
    CHECK(c.code() == "000000" && c.label() == "JOIN CODE 000000");
    c.editing = true;
    CHECK(c.label() == "JOIN CODE <0>00000");
    CHECK(c.input(kPadDown, 0) && c.code() == "900000");
    c.input(kPadRight, 0);
    c.input(kPadUp, 0);
    c.input(kPadUp, 0);
    CHECK(c.code() == "920000" && c.label() == "JOIN CODE 9<2>0000");
    for (int i = 0; i < 9; ++i) c.input(kPadRight, 0);
    CHECK(c.cursor == CodeEditor::kDigits - 1);
    c.input(kPadA, 0);
    CHECK(!c.editing && !c.input(kPadUp, 0) && c.code() == "920000");
    c.begin_typing();
    CHECK(c.typing && c.label() == std::string("JOIN CODE 920000") + kCaret);
    c.type_backspace();
    c.type_backspace();
    CHECK(c.label() == std::string("JOIN CODE 9200") + kCaret + "--");
    c.type_text("4x8.");
    c.type_text("123");
    CHECK(c.label() == std::string("JOIN CODE 920048") + kCaret);
    CHECK(c.end_typing() && !c.typing && c.code() == "920048");
    c.begin_typing();
    c.type_backspace();
    CHECK(!c.end_typing() && c.code() == "920048");
    c.begin_typing();
    c.type_text("7");
    c.cancel_typing();
    CHECK(!c.typing && !c.editing && c.code() == "920048");
    CHECK(CodeEditor::valid("123456") && !CodeEditor::valid("12345") && !CodeEditor::valid("12345a") && !CodeEditor::valid("1234567"));
    c.load("654321");
    CHECK(c.code() == "654321");
    c.load("bad");
    CHECK(c.code() == "654321");
}

static void test_lobby_join_connects_and_checks_version() {
    Lobby l;
    l.join();
    CHECK(l.state() == LobbyState::Joining && l.status() == "CONNECTING");
    l.on_connected(1000);
    CHECK(!l.ready());
    l.on_hello(Hello{kProtocol, kBuildId, 0});
    CHECK(!l.ready() && l.status() == "CONNECTING");
    l.on_accept();
    CHECK(l.ready() && l.state() == LobbyState::Connected && l.status() == "CONNECTED");
}

// What ghost.cpp's drain() does with a handshake message: decode it into the lobby. A BYE WrongPassword reaches a client as on_refused.
static void deliver(Lobby& to, const std::vector<uint8_t>& m, bool sent_pin) {
    const uint8_t t = message_type(m.data(), m.size());
    uint8_t point[kPakePoint], tag[kPakeTag];
    Hello h;
    ByeReason why;
    uint32_t frame;
    std::string mods;
    if (t == (uint8_t)Msg::Hello && decode_hello(m.data(), m.size(), &h)) to.on_hello(h);
    else if (t == (uint8_t)Msg::Mods && decode_mods(m.data(), m.size(), &mods)) to.on_mods(mods);
    else if (t == (uint8_t)Msg::Auth && decode_auth(m.data(), m.size())) to.on_auth();
    else if (t == (uint8_t)Msg::Accept && decode_accept(m.data(), m.size())) to.on_accept();
    else if (t == (uint8_t)Msg::Pake1 && decode_pake(m.data(), m.size(), Msg::Pake1, point, tag)) to.on_pake1(point);
    else if (t == (uint8_t)Msg::Pake2 && decode_pake(m.data(), m.size(), Msg::Pake2, point, tag)) to.on_pake2(point, tag);
    else if (t == (uint8_t)Msg::Pake3 && decode_pake(m.data(), m.size(), Msg::Pake3, point, tag)) to.on_pake3(tag);
    else if (t == (uint8_t)Msg::Bye && decode_bye(m.data(), m.size(), &why, &frame) && why == ByeReason::WrongPassword && !to.hosting()) to.on_refused(sent_pin);
}

struct Session {
    Lobby host, client;
    SessionKeys hk, ck;
    bool host_keys = false, client_keys = false;
    std::vector<std::vector<uint8_t>> wire;

    // Runs the handshake to the end (as ghost.cpp's lobby_poll would, the host's ACCEPT once it is ready).
    void run(uint32_t now, const std::string& host_pin, const std::string& client_pin) {
        host.set_password(host_pin);
        client.set_password(client_pin);
        if (host.state() != LobbyState::Hosting) host.host();
        client.join();
        host.on_connected(now);
        client.on_connected(now);
        host_keys = client_keys = false;
        bool accepted = false;
        for (int round = 0; round < 10; ++round) {
            for (auto& m : host.take_sends()) {
                wire.push_back(m);
                deliver(client, m, !client_pin.empty());
            }
            host_keys |= host.take_keys(&hk);
            for (auto& m : client.take_sends()) {
                wire.push_back(m);
                deliver(host, m, false);
            }
            client_keys |= client.take_keys(&ck);
            if (host.ready() && !accepted) {
                accepted = true;
                client.on_accept();
            }
        }
    }
};

static void test_lobby_password() {
    // No password: HELLO, AUTH, ACCEPT; no keys.
    Session open;
    open.run(0, "", "");
    CHECK(open.host.ready() && open.client.ready() && !open.host_keys && !open.client_keys);

    // The right password: both sides end with matching keys, and the password never crosses the wire.
    Session ok;
    ok.run(0, "424242", "424242");
    CHECK(ok.host.ready() && ok.client.ready() && ok.host_keys && ok.client_keys);
    CHECK(memcmp(ok.hk.send, ok.ck.recv, 32) == 0 && memcmp(ok.hk.recv, ok.ck.send, 32) == 0);
    for (auto& m : ok.wire) CHECK(std::search(m.begin(), m.end(), std::begin("424242"), std::end("424242") - 1) == m.end());

    // A wrong password: the client says so, the host goes back to waiting and closes the connection.
    Session bad;
    bad.run(0, "424242", "111111");
    CHECK(bad.client.state() == LobbyState::Failed && bad.client.status() == "WRONG PASSWORD" && bad.client.password_failed());
    CHECK(bad.host.state() == LobbyState::Hosting && !bad.host_keys && !bad.client_keys);

    // No downgrade: no password typed for a locked game, or one typed for an open game.
    Session none;
    none.run(0, "424242", "");
    CHECK(none.client.status() == "PASSWORD NEEDED" && none.client.password_failed() && !none.host.ready());
    Session extra;
    extra.run(0, "", "424242");
    CHECK(extra.client.status() == "GAME HAS NO PASSWORD" && !extra.client.password_failed() && !extra.host.ready());

    // A locked host refuses a plain AUTH and a client that skips the exchange; an open host refuses PAKE1.
    Lobby p;
    p.set_password("424242");
    p.host();
    p.on_connected(0);
    p.on_hello(Hello{kProtocol, kBuildId, 1});
    CHECK(!p.on_auth() && p.state() == LobbyState::Hosting && p.take_kick());
    Lobby o;
    o.host();
    o.on_connected(0);
    o.on_hello(Hello{kProtocol, kBuildId, 1});
    uint8_t pt[kPakePoint] = {9};
    o.on_pake1(pt);
    CHECK(!o.ready() && o.take_kick());

    // A client in a password game ignores an ACCEPT before the host's tag checked (a plaintext one injected by a relay).
    Lobby c;
    c.set_password("424242");
    c.join();
    c.on_connected(0);
    c.on_hello(Hello{kProtocol, kBuildId, 0, 1});
    c.on_accept();
    CHECK(!c.ready());

    // A client never takes AUTH, a host never takes ACCEPT.
    Lobby x;
    x.join();
    x.on_connected(0);
    x.on_hello(Hello{kProtocol, kBuildId, 0});
    CHECK(x.on_auth() && !x.ready());
    Lobby y;
    y.host();
    y.on_connected(0);
    y.on_hello(Hello{kProtocol, kBuildId, 1});
    y.on_accept();
    CHECK(!y.ready());
}

static void test_auth_accept_roundtrip() {
    const std::vector<uint8_t> a = encode_auth();
    CHECK(message_type(a.data(), a.size()) == (uint8_t)Msg::Auth && decode_auth(a.data(), a.size()));
    CHECK(!decode_auth(a.data(), a.size() - 1));
    uint8_t p[kPakePoint], t[kPakeTag], q[kPakePoint], u[kPakeTag];
    for (size_t i = 0; i < kPakePoint; ++i) p[i] = (uint8_t)i;
    for (size_t i = 0; i < kPakeTag; ++i) t[i] = (uint8_t)(200 - i);
    const std::vector<uint8_t> p2 = encode_pake(Msg::Pake2, p, t);
    CHECK(p2.size() == 2 + kPakePoint + kPakeTag && decode_pake(p2.data(), p2.size(), Msg::Pake2, q, u) && memcmp(p, q, kPakePoint) == 0 && memcmp(t, u, kPakeTag) == 0);
    CHECK(!decode_pake(p2.data(), p2.size(), Msg::Pake1, q, u) && !decode_pake(p2.data(), p2.size() - 1, Msg::Pake2, q, u));
    const std::vector<uint8_t> p1 = encode_pake(Msg::Pake1, p, nullptr);
    const std::vector<uint8_t> p3 = encode_pake(Msg::Pake3, nullptr, t);
    CHECK(p1.size() == 2 + kPakePoint && decode_pake(p1.data(), p1.size(), Msg::Pake1, q, u));
    CHECK(p3.size() == 2 + kPakeTag && decode_pake(p3.data(), p3.size(), Msg::Pake3, q, u));
    const std::vector<uint8_t> ok = encode_accept();
    CHECK(message_type(ok.data(), ok.size()) == (uint8_t)Msg::Accept && decode_accept(ok.data(), ok.size()));
    const std::vector<uint8_t> bye = encode_bye(ByeReason::WrongPassword, 0);
    ByeReason r = ByeReason::Finished;
    uint32_t f = 1;
    CHECK(decode_bye(bye.data(), bye.size(), &r, &f) && r == ByeReason::WrongPassword);
}

// A relay's browser address is ip:port#sha256 (the page's join link saves it); the address row shows the part before '#'.
static void test_split_relay_hash() {

    const std::string hash(64, 'a');
    std::string addr;
    std::string got;

    split_relay_hash("1.2.3.4:27071#" + hash, &addr, &got);
    CHECK(addr == "1.2.3.4:27071" && got == hash);

    split_relay_hash("1.2.3.4:27070", &addr, &got);
    CHECK(addr == "1.2.3.4:27070" && got.empty());

    split_relay_hash("1.2.3.4:27071#nothex", &addr, &got);
    CHECK(addr == "1.2.3.4:27071" && got.empty());

    CHECK(relay_address("relay.example:27071#" + hash) == "relay.example:27071");
}

static void test_name_editor() {
    NameEditor n;
    CHECK(NameEditor::clean("  luke's  game!! ") == "LUKES GAME");
    CHECK(NameEditor::clean("ABCDEFGHIJKLMNOPQRSTUVWXYZ") == "ABCDEFGHIJKLMNOP");
    CHECK(n.label("LUK") == "SERVER NAME LUK");
    n.editing = true;
    n.begin_typing();
    n.type_text("rogue 1!");
    n.type_backspace();
    CHECK(n.label() == std::string("SERVER NAME ROGUE ") + kCaret);
    n.type_text("2");
    CHECK(n.end_typing() && n.name == "ROGUE 2" && !n.editing);
    // Pad: up steps blank -> A, down wraps blank -> 9; right moves on to append.
    NameEditor p;
    p.editing = true;
    CHECK(p.input(kPadUp, 0) && p.name == "A");
    p.input(kPadRight, 0);
    p.input(kPadDown, 0);
    CHECK(p.name == "A9" && p.label() == "SERVER NAME A<9>");
    p.input(kPadA, 0);
    CHECK(!p.editing && p.name == "A9");
}

static void test_lobby_join_times_out() {
    Lobby l;
    l.join();
    l.tick(0);
    l.tick(15001);
    CHECK(l.state() == LobbyState::Failed && l.status() == "COULD NOT CONNECT TO HOST");
    // A transport's own failure ends the join at once, with its reason; not once connected, never on a host.
    Lobby f;
    f.join();
    f.on_join_failed("COULD NOT CONNECT TO SERVER");
    CHECK(f.state() == LobbyState::Failed && f.status() == "COULD NOT CONNECT TO SERVER");
    f.join();
    f.on_join_failed("");
    CHECK(f.status() == "COULD NOT CONNECT TO HOST");
    f.join();
    f.on_connected(0);
    f.on_join_failed("X");
    CHECK(f.state() == LobbyState::Joining);
    Lobby h;
    h.host();
    h.on_join_failed("X");
    CHECK(h.state() == LobbyState::Hosting);
    // A host whose relay server went away stops with the reason; hosting again clears it.
    h.cancel();
    h.fail("COULD NOT CONNECT TO SERVER");
    CHECK(h.state() == LobbyState::Failed && h.status() == "COULD NOT CONNECT TO SERVER");
    h.host();
    CHECK(h.state() == LobbyState::Hosting && h.status() == "WAITING FOR PLAYER");
}

static void test_lobby_no_hello_after_connect() {
    Lobby l;
    l.join();
    l.tick(0);
    l.on_connected(100);
    l.tick(5200);
    CHECK(l.state() == LobbyState::Failed && l.status() == "NO HELLO");
    // A host closes the silent peer and keeps waiting.
    Lobby h;
    h.host();
    h.tick(0);
    h.on_connected(100);
    h.tick(5200);
    CHECK(h.state() == LobbyState::Hosting && h.status() == "WAITING FOR PLAYER");
    CHECK(h.take_kick() && !h.take_kick());
}

static void test_lobby_password_guess_delay() {
    Session s;
    s.host.host();
    // A client that finds the wrong tag leaves: the host sees the connection go.
    auto guess = [&s](uint32_t now, const char* pin) {
        s.run(now, "424242", pin);
        const bool ok = s.host.ready();
        if (!ok) s.host.on_lost();
        s.host.take_kick();
        return ok;
    };
    for (int i = 0; i < 4; ++i) CHECK(!guess(0, "111111"));
    // The fourth wrong guess starts a 1 s wait: even the right password is refused during it.
    CHECK(!guess(500, "424242") && s.client.status() == "WRONG PASSWORD");
    CHECK(guess(1000, "424242") && s.client.ready());

    // A client that takes PAKE2 and leaves before PAKE3 still used up a guess.
    Lobby h;
    h.set_password("424242");
    h.host();
    for (int i = 0; i < 4; ++i) {
        h.on_connected(0);
        h.on_hello(Hello{kProtocol, kBuildId, 1});
        Cpace c;
        uint8_t nonce[kPakeNonce] = {};
        c.begin(true, "000000", {}, std::vector<uint8_t>(nonce, nonce + kPakeNonce));
        h.on_pake1(c.point());
        h.on_lost();
    }
    h.take_sends();
    h.on_connected(500);
    h.on_hello(Hello{kProtocol, kBuildId, 1});
    uint8_t pt[kPakePoint] = {9};
    h.on_pake1(pt);
    const auto replies = h.take_sends();
    ByeReason why = ByeReason::Finished;
    uint32_t f = 0;
    CHECK(replies.size() == 3 && decode_bye(replies[2].data(), replies[2].size(), &why, &f) && why == ByeReason::WrongPassword);
}

static void test_handshake_gate() {
    for (Msg m : {Msg::Hello, Msg::Mods, Msg::Auth, Msg::Accept, Msg::Bye, Msg::Pake1, Msg::Pake2, Msg::Pake3}) CHECK(handshake_message((uint8_t)m));
    for (Msg m : {Msg::State, Msg::Damage, Msg::Pickup, Msg::Trigger, Msg::Upgrades, Msg::TowTrip, Msg::TowSeg, Msg::Launch, Msg::Ready, Msg::Name}) CHECK(!handshake_message((uint8_t)m));
    CHECK(!handshake_message(0));
}

static void test_tow_seg_ok() {
    TowSeg t;
    t.head = 59;
    CHECK(tow_seg_ok(t, 60));
    t.head = 60;
    CHECK(!tow_seg_ok(t, 60));
    t.head = 0;
    t.index = 1;
    CHECK(tow_seg_ok(t, 60));
    t.words[3] = 0x7FC00000u;
    CHECK(tow_seg_ok(t, 60));
    t.words[4] = 0x7FC00000u;
    CHECK(!tow_seg_ok(t, 60));
    t.words[4] = 0x7F000000u;
    CHECK(!tow_seg_ok(t, 60));
}

static void test_lobby_version_mismatch() {
    Lobby h;
    h.host();
    CHECK(h.status() == "WAITING FOR PLAYER");
    h.on_connected(0);
    h.on_hello(Hello{kProtocol, kBuildId + 1, 1});
    CHECK(h.state() == LobbyState::Hosting && h.take_kick() && !h.ready());
    Lobby c;
    c.join();
    c.on_connected(0);
    c.on_hello(Hello{(uint16_t)(kProtocol + 1), kBuildId, 0});
    CHECK(c.state() == LobbyState::Failed && c.status() == "VERSION MISMATCH");
}

static void test_mods_differ() {
    const std::string pool = "larger_object_pool\t1.0.0\tLarger Object Pool\n";
    const std::string cable = "long_tow_cable\t1.2.1\tLong Tow Cable\n";
    CHECK(mods_differ("", "") == "");
    CHECK(mods_differ(pool + cable, cable + pool) == "");
    CHECK(mods_differ(pool, "") == "Larger Object Pool");
    CHECK(mods_differ("", cable) == "Long Tow Cable");
    CHECK(mods_differ(pool + cable, "long_tow_cable\t1.1.0\tLong Tow Cable\n") == "Larger Object Pool, Long Tow Cable");
    // A line cut short by a peer is ignored.
    CHECK(mods_differ(pool, pool + "broken") == "");
}

static void test_lobby_refuses_other_mods() {
    const std::string pool = "larger_object_pool\t1.0.0\tLarger Object Pool\n";
    Session same;
    same.host.set_local_mods(pool);
    same.client.set_local_mods(pool);
    same.run(0, "", "");
    CHECK(same.host.ready() && same.client.ready());
    Session other;
    other.host.set_local_mods(pool);
    other.run(0, "", "");
    CHECK(!other.host.ready() && other.host.state() == LobbyState::Hosting && other.host.take_kick());
    CHECK(other.client.state() == LobbyState::Failed && other.client.status() == "MODS DIFFER");
    // A password game checks the mods before the key exchange.
    Session locked;
    locked.client.set_local_mods(pool);
    locked.run(0, "123456", "123456");
    CHECK(!locked.host.ready() && !locked.client.ready() && locked.client.status() == "MODS DIFFER");
}

static void test_lobby_local_build_override() {
    Lobby l;
    l.set_local_build(999);
    CHECK(l.local_build() == 999);
    l.join();
    l.on_connected(0);
    l.on_hello(Hello{kProtocol, kBuildId, 0});
    CHECK(l.status() == "VERSION MISMATCH");
    l.join();
    CHECK(l.local_build() == 999);
}

static void test_lobby_lost_after_connect() {
    Lobby c;
    c.join();
    c.on_connected(0);
    c.on_hello(Hello{kProtocol, kBuildId, 0});
    c.on_accept();
    c.on_lost();
    CHECK(c.state() == LobbyState::Failed && c.status() == "CONNECTION LOST");
    Lobby h;
    h.host();
    h.on_connected(0);
    h.on_hello(Hello{kProtocol, kBuildId, 1});
    h.on_mods("");
    h.on_auth();
    CHECK(h.ready());
    h.on_lost();
    CHECK(h.state() == LobbyState::Hosting && h.status() == "PLAYER LEFT");
    h.tick(1000);
    h.tick(7000);
    CHECK(h.status() == "WAITING FOR PLAYER");
}

static void test_lobby_cancel_from_anywhere() {
    Lobby l;
    l.join();
    l.cancel();
    CHECK(l.state() == LobbyState::Idle && !l.ready());
    l.host();
    l.on_connected(0);
    l.on_hello(Hello{kProtocol, kBuildId, 1});
    l.cancel();
    CHECK(l.state() == LobbyState::Idle && !l.ready());
}

static void test_lobby_join_lost_before_hello() {
    Lobby l;
    l.join();
    l.on_connected(0);
    l.on_lost();
    CHECK(l.state() == LobbyState::Failed && l.status() == "CONNECTION LOST");
}

static void test_lobby_join_timeout_setting() {
    Lobby l;
    l.set_join_timeout(300000);
    l.join();
    l.tick(0);
    l.tick(20000);
    CHECK(l.state() == LobbyState::Joining);
    l.tick(300001);
    CHECK(l.status() == "COULD NOT CONNECT TO HOST");
}

static void test_address_editor_saved_hostname() {
    AddressEditor a;
    a.load("friend.ddns.net");
    CHECK(a.target() == "friend.ddns.net" && a.label() == "FRIEND.DDNS.NET");
    a.editing = true;
    a.input(kPadUp, kPadUp);
    CHECK(a.target() == a.text() && a.label() != "FRIEND.DDNS.NET");
    // A host name typed on the keyboard (any case) is kept with its port.
    AddressEditor h;
    h.editing = true;
    h.begin_typing();
    for (int i = 0; i < 20; ++i) h.type_backspace();
    h.type_text("Relay.Example-1.net:27070");
    CHECK(h.label() == std::string("RELAY.EXAMPLE-1.NET:27070") + kCaret);
    CHECK(h.end_typing() && h.target() == "relay.example-1.net" && h.port == 27070 && h.label() == "RELAY.EXAMPLE-1.NET:27070");
    AddressEditor b;
    b.load("10.0.0.5");
    CHECK(b.target() == "10.0.0.5" && b.label() == "10.0.0.5");
    AddressEditor c;
    c.load("");
    CHECK(c.target() == "192.168.1.2");
}

static void test_browse() {
    const std::vector<uint8_t> b = encode_browse(7, 4, 3);
    CHECK(message_type(b.data(), b.size()) == (uint8_t)Msg::Browse);
    uint8_t round = 0, level = 0, state = 0;
    CHECK(decode_browse(b.data(), b.size(), &round, &level, &state) && level == 4 && state == 3 && round == 7);
    CHECK(!decode_browse(b.data(), b.size() - 1, &round, &level, &state));
    const std::vector<uint8_t> bad_state = encode_browse(7, 1, 9);
    CHECK(!decode_browse(bad_state.data(), bad_state.size(), &round, &level, &state));
    const std::vector<uint8_t> bad_level = encode_browse(7, 0x13, 2);
    CHECK(!decode_browse(bad_level.data(), bad_level.size(), &round, &level, &state));

    // A mod level's entry goes as 0x80 | its index.
    const std::vector<uint8_t> mod = encode_browse(7, 0x81, 2);
    CHECK(decode_browse(mod.data(), mod.size(), &round, &level, &state) && level == 0x81);
    const std::vector<uint8_t> bad_mod = encode_browse(7, 0xFF, 2);
    CHECK(!decode_browse(bad_mod.data(), bad_mod.size(), &round, &level, &state));
}

static void test_pick_and_ready() {
    const std::vector<uint8_t> p = encode_pick(7, 2);
    CHECK(message_type(p.data(), p.size()) == (uint8_t)Msg::Pick);
    uint8_t round = 0;
    uint8_t v = 0xAA;
    CHECK(decode_pick(p.data(), p.size(), &round, &v) && v == 2 && round == 7);
    CHECK(!decode_pick(p.data(), p.size() - 1, &round, &v));
    const std::vector<uint8_t> bad = encode_pick(7, 0x13);
    CHECK(!decode_pick(bad.data(), bad.size(), &round, &v));
    const std::vector<uint8_t> mod = encode_pick(7, 0x80);
    CHECK(decode_pick(mod.data(), mod.size(), &round, &v) && v == 0x80);
    const std::vector<uint8_t> r = encode_ready(7, 8);
    CHECK(message_type(r.data(), r.size()) == (uint8_t)Msg::Ready);
    CHECK(decode_ready(r.data(), r.size(), &round, &v) && v == 8 && round == 7);
    const std::vector<uint8_t> back = encode_ready(7, 0xFF);
    CHECK(decode_ready(back.data(), back.size(), &round, &v) && v == 0xFF);
    const std::vector<uint8_t> nine = encode_ready(7, 9);
    CHECK(!decode_ready(nine.data(), nine.size(), &round, &v));
    CHECK(!decode_ready(p.data(), p.size(), &round, &v));
}

static void test_address_editor_input() {
    AddressEditor a;
    CHECK(!a.input(kPadUp, kPadUp));
    a.editing = true;
    CHECK(a.input(kPadUp, kPadUp) && a.octet[0] == 193);
    CHECK(a.input(kPadRight, kPadRight) && a.cursor == 1);
    CHECK(a.input(kPadDown, kPadDown) && a.octet[1] == 167);
    // Held: nothing for 11 more frames, then a step every 3 frames, by 10 from frame 45.
    for (int f = 0; f < 10; ++f) {
        a.input(0, kPadDown);
    }
    CHECK(a.octet[1] == 167);
    a.input(0, kPadDown);
    CHECK(a.octet[1] == 166);
    for (int f = 0; f < 40; ++f) {
        a.input(0, kPadDown);
    }
    const int before = a.octet[1];
    a.input(0, kPadDown);
    a.input(0, kPadDown);
    a.input(0, kPadDown);
    CHECK(before - a.octet[1] == 10);
    // Idle frames are still taken while editing, so the menu never sees a stray press.
    CHECK(a.input(0, 0));
    // B and A both end editing and are taken.
    CHECK(a.input(kPadB, kPadB) && !a.editing);
    CHECK(!a.input(kPadB, kPadB));
    a.editing = true;
    CHECK(a.input(kPadA, kPadA) && !a.editing);
}

static void test_address_editor_light_flick_steps() {
    AddressEditor a;
    a.editing = true;
    const int before = a.octet[0];
    CHECK(a.input(kPadUp, 0) && a.octet[0] == before + 1);
    CHECK(a.input(kPadDown, 0) && a.octet[0] == before);
}

static void test_discovery_messages() {
    const std::vector<uint8_t> q = encode_discovery_query();
    CHECK(is_discovery_query(q.data(), q.size()));
    DiscoveryReply r;
    r.port = 27064;
    r.name[0] = 'A';
    r.name[1] = 'B';
    r.name[2] = 'C';
    const std::vector<uint8_t> b = encode_discovery_reply(r);
    CHECK(!is_discovery_query(b.data(), b.size()));
    DiscoveryReply out;
    CHECK(decode_discovery_reply(b.data(), b.size(), &out));
    CHECK(out.port == 27064 && out.build == kBuildId && out.name[0] == 'A' && out.name[2] == 'C');
    CHECK(!decode_discovery_reply(q.data(), q.size(), &out));
    CHECK(!decode_discovery_reply(b.data(), b.size() - 1, &out));
    // Game traffic is never mistaken for discovery.
    const std::vector<uint8_t> h = encode_hello(Hello{});
    CHECK(!is_discovery_query(h.data(), h.size()) && !decode_discovery_reply(h.data(), h.size(), &out));
}

static void test_skip_message() {
    const std::vector<uint8_t> b = encode_skip(0x0102);
    CHECK(message_type(b.data(), b.size()) == (uint8_t)Msg::Skip);
    uint16_t scene = 0;
    CHECK(decode_skip(b.data(), b.size(), &scene) && scene == 0x0102);
    CHECK(!decode_skip(b.data(), b.size() - 1, &scene));
    const std::vector<uint8_t> h = encode_hello(Hello{});
    CHECK(!decode_skip(h.data(), h.size(), &scene));
}

static void test_shot_message() {
    const std::vector<uint8_t> b = encode_shot(9, "Camera_CM_1", "Sayline_Hey");
    CHECK(message_type(b.data(), b.size()) == (uint8_t)Msg::Shot);
    uint8_t e = 0;
    std::string cam, trig;
    CHECK(decode_shot(b.data(), b.size(), &e, &cam, &trig) && e == 9 && cam == "Camera_CM_1" && trig == "Sayline_Hey");
    CHECK(!decode_shot(b.data(), b.size() - 1, &e, &cam, &trig));
    const std::vector<uint8_t> no_cam = encode_shot(9, "", "t");
    CHECK(!decode_shot(no_cam.data(), no_cam.size(), &e, &cam, &trig));
    const std::vector<uint8_t> no_trig = encode_shot(9, "c", "");
    CHECK(!decode_shot(no_trig.data(), no_trig.size(), &e, &cam, &trig));
    const std::vector<uint8_t> t = encode_trigger(9, 1, true);
    CHECK(!decode_shot(t.data(), t.size(), &e, &cam, &trig));
}

static void test_trigger_message() {
    const std::vector<uint8_t> b = encode_trigger(9, 0x2A, true);
    CHECK(message_type(b.data(), b.size()) == (uint8_t)Msg::Trigger);
    uint8_t e = 0;
    uint16_t ev = 0;
    bool enter = false;
    CHECK(decode_trigger(b.data(), b.size(), &e, &ev, &enter) && e == 9 && ev == 0x2A && enter);
    const std::vector<uint8_t> x = encode_trigger(9, 0x2A, false);
    CHECK(decode_trigger(x.data(), x.size(), &e, &ev, &enter) && !enter);
    CHECK(!decode_trigger(b.data(), b.size() - 1, &e, &ev, &enter));
    std::vector<uint8_t> bad_flag = b;
    bad_flag.back() = 2;
    CHECK(!decode_trigger(bad_flag.data(), bad_flag.size(), &e, &ev, &enter));
    const std::vector<uint8_t> wide = encode_trigger(9, 0x1000, true);
    CHECK(!decode_trigger(wide.data(), wide.size(), &e, &ev, &enter));
    const std::vector<uint8_t> k = encode_skip(0x0102);
    CHECK(!decode_trigger(k.data(), k.size(), &e, &ev, &enter));
}

static void test_tow_trip_message() {
    const float at[3] = {120.5f, -8.25f, -3300.0f};
    const std::vector<uint8_t> b = encode_tow_trip(4, 317, at);
    CHECK(message_type(b.data(), b.size()) == (uint8_t)Msg::TowTrip);
    uint8_t e = 0;
    uint16_t item = 0;
    float pos[3] = {};
    CHECK(decode_tow_trip(b.data(), b.size(), &e, &item, &pos) && e == 4 && item == 317 && pos[0] == at[0] && pos[1] == at[1] && pos[2] == at[2]);
    item = 9;
    CHECK(!decode_tow_trip(b.data(), b.size() - 1, &e, &item, &pos) && item == 9);
    const std::vector<uint8_t> p = encode_pickup(4, 317);
    CHECK(!decode_tow_trip(p.data(), p.size(), &e, &item, &pos));
}

static void test_hit_and_rules_messages() {
    const std::vector<uint8_t> h = encode_hit(4, 39);
    CHECK(message_type(h.data(), h.size()) == (uint8_t)Msg::Hit);
    uint8_t e = 0;
    uint16_t damage = 0;
    CHECK(decode_hit(h.data(), h.size(), &e, &damage) && e == 4 && damage == 39);
    CHECK(!decode_hit(h.data(), h.size() - 1, &e, &damage));
    const std::vector<uint8_t> r = encode_rules(true);
    CHECK(message_type(r.data(), r.size()) == (uint8_t)Msg::Rules);
    bool ff = false;
    CHECK(decode_rules(r.data(), r.size(), &ff) && ff);
    const std::vector<uint8_t> off = encode_rules(false);
    CHECK(decode_rules(off.data(), off.size(), &ff) && !ff);
    CHECK(!decode_rules(h.data(), h.size(), &ff));
    const std::vector<uint8_t> p = encode_progress(15, kShipFalcon | kShipTie, 0x10200);
    CHECK(message_type(p.data(), p.size()) == (uint8_t)Msg::Progress);
    uint8_t highest = 0, ships = 0;
    uint32_t upgrades = 0;
    CHECK(decode_progress(p.data(), p.size(), &highest, &ships, &upgrades) && highest == 15 && ships == 6 && upgrades == 0x10200);
    const std::vector<uint8_t> bad_ships = encode_progress(15, 8, 0);
    CHECK(!decode_progress(bad_ships.data(), bad_ships.size(), &highest, &ships, &upgrades));
    const std::vector<uint8_t> bad_upgrades = encode_progress(15, 0, 0x80000);
    CHECK(!decode_progress(bad_upgrades.data(), bad_upgrades.size(), &highest, &ships, &upgrades));
    CHECK(!handshake_message((uint8_t)Msg::Hit) && !handshake_message((uint8_t)Msg::Rules));
}

static void test_upgrades_message() {
    const std::vector<uint8_t> b = encode_upgrades(7, 0x800u | 0x10000u);
    CHECK(message_type(b.data(), b.size()) == (uint8_t)Msg::Upgrades);
    uint8_t e = 0;
    uint32_t bits = 0;
    CHECK(decode_upgrades(b.data(), b.size(), &e, &bits) && e == 7 && bits == 0x10800u);
    CHECK(!decode_upgrades(b.data(), b.size() - 1, &e, &bits));
    // Only power-up bits: no craft unlocks, no settings, never empty.
    const std::vector<uint8_t> unlock = encode_upgrades(7, 0x80000u);
    CHECK(!decode_upgrades(unlock.data(), unlock.size(), &e, &bits));
    const std::vector<uint8_t> none = encode_upgrades(7, 0);
    CHECK(!decode_upgrades(none.data(), none.size(), &e, &bits));
    const std::vector<uint8_t> k = encode_skip(0x0102);
    CHECK(!decode_upgrades(k.data(), k.size(), &e, &bits));
    const std::vector<uint8_t> p = encode_pickup(9, 0x1234);
    CHECK(message_type(p.data(), p.size()) == (uint8_t)Msg::Pickup);
    uint16_t item = 0;
    CHECK(decode_pickup(p.data(), p.size(), &e, &item) && e == 9 && item == 0x1234);
    CHECK(!decode_pickup(p.data(), p.size() - 1, &e, &item));
    CHECK(!decode_pickup(b.data(), b.size(), &e, &item) && !decode_upgrades(p.data(), p.size(), &e, &bits));
}

static void test_briefing_done_message() {
    const std::vector<uint8_t> b = encode_briefing_done();
    CHECK(message_type(b.data(), b.size()) == (uint8_t)Msg::BriefingDone);
    CHECK(decode_briefing_done(b.data(), b.size()));
    const std::vector<uint8_t> k = encode_skip(0x0102);
    uint16_t scene = 0;
    CHECK(!decode_briefing_done(k.data(), k.size()) && !decode_skip(b.data(), b.size(), &scene));
}

static void test_tow_seg_message() {
    TowSeg t;
    t.epoch = 3;
    t.phase = 2;
    t.head = 41;
    t.count = 60;
    t.index = 40;
    for (uint32_t k = 0; k < 16; ++k) {
        t.words[k] = 0x3F800000u + k;
    }
    const std::vector<uint8_t> b = encode_tow_seg(t);
    CHECK(message_type(b.data(), b.size()) == (uint8_t)Msg::TowSeg);
    TowSeg out;
    CHECK(decode_tow_seg(b.data(), b.size(), &out) && out.epoch == 3 && out.phase == 2 && out.head == 41 && out.count == 60 && out.index == 40 && out.words[15] == 0x3F80000Fu);
    CHECK(!decode_tow_seg(b.data(), b.size() - 1, &out));
    // A state-only message (a phase change) carries no segment words.
    TowSeg st;
    st.phase = 4;
    const std::vector<uint8_t> s = encode_tow_seg(st);
    CHECK(s.size() == 7 && decode_tow_seg(s.data(), s.size(), &out) && out.index == TowSeg::kNoSegment && out.phase == 4);
    const float at[3] = {};
    const std::vector<uint8_t> k = encode_tow_trip(3, 94, at);
    CHECK(!decode_tow_seg(k.data(), k.size(), &out));
}

static void test_continue_message() {
    const std::vector<uint8_t> c = encode_continue();
    CHECK(message_type(c.data(), c.size()) == (uint8_t)Msg::Continue);
    CHECK(decode_continue(c.data(), c.size()));
    const std::vector<uint8_t> b = encode_briefing_done();
    CHECK(!decode_continue(b.data(), b.size()) && !decode_briefing_done(c.data(), c.size()));
}

static void test_address_editor_typing() {
    const std::string caret(1, kCaret);
    AddressEditor a;
    a.editing = true;
    // Typing starts from the current address, with the caret after it.
    a.begin_typing();
    CHECK(a.typing && a.label() == "192.168.1.2" + caret);
    a.type_backspace();
    a.type_backspace();
    CHECK(a.label() == "192.168.1" + caret);
    a.type_text("0.1#89");
    CHECK(a.label() == "192.168.10.189" + caret);
    // Enter: a valid address replaces the octets; editing ends.
    CHECK(a.end_typing() && !a.typing && !a.editing);
    CHECK(a.text() == "192.168.10.189" && a.target() == "192.168.10.189");
    // An invalid one keeps the old octets.
    a.editing = true;
    a.begin_typing();
    a.type_text("9");
    CHECK(!a.end_typing() && a.text() == "192.168.10.189");
    // At most kMaxTyped characters (a host name and port).
    a.editing = true;
    a.begin_typing();
    for (int i = 0; i < 20; ++i) a.type_backspace();
    CHECK(a.label() == caret);
    const std::string max_digits(AddressEditor::kMaxTyped, '1');
    a.type_text((max_digits + "222").c_str());
    CHECK(a.label() == max_digits + caret);
    // While typing the pad's up/down and left/right do nothing, but A or B still end editing.
    a.input(kPadUp, kPadUp);
    CHECK(a.typing && a.label() == max_digits + caret);
    a.input(kPadB, kPadB);
    CHECK(!a.typing && !a.editing);
    // Leaving the page mid-typing drops the typed text and keeps the address.
    const std::string before = a.text();
    a.editing = true;
    a.begin_typing();
    a.type_text("10.0.0.5");
    a.cancel_typing();
    CHECK(!a.typing && !a.editing && a.typed.empty() && a.text() == before);
    // Cancelling when not typing changes nothing.
    a.cancel_typing();
    CHECK(!a.typing && a.text() == before);
}

static void test_lobby_idle_status() {
    Lobby l;
    CHECK(l.status() == "HOST OR JOIN A GAME");
}

static void test_status_dots() {
    // Waiting states grow ". .. ..." one dot per period, padded to a fixed width so the centred line does not jump.
    // Padding is kDotPad, a blank glyph exactly as wide as a period, so the line keeps one width.
    const std::string pad(1, kDotPad);
    CHECK(status_dots("CONNECTING", 0) == "CONNECTING" + pad + pad + pad);
    CHECK(status_dots("CONNECTING", kDotPeriodMs) == "CONNECTING." + pad + pad);
    CHECK(status_dots("CONNECTING", 2 * kDotPeriodMs) == "CONNECTING.." + pad);
    CHECK(status_dots("CONNECTING", 3 * kDotPeriodMs) == "CONNECTING...");
    CHECK(status_dots("CONNECTING", 4 * kDotPeriodMs) == "CONNECTING" + pad + pad + pad);
    CHECK(waiting_status("SEARCHING") && waiting_status("CONNECTING") && waiting_status("JOINING NEARBY GAME") && waiting_status("PLAYER JOINING") && waiting_status("WAITING FOR PLAYER"));
    CHECK(!waiting_status("CONNECTED") && !waiting_status("HOST OR JOIN A GAME") && !waiting_status("VERSION MISMATCH"));
}

static void test_public_ipv4() {
    CHECK(public_ipv4(0x490C2238u));
    CHECK(!public_ipv4(0x0A0000BDu));
    CHECK(!public_ipv4(0xAC100001u) && !public_ipv4(0xAC1FFFFFu) && public_ipv4(0xAC200000u));
    CHECK(!public_ipv4(0xC0A80101u));
    // Carrier-grade NAT (100.64/10) and link-local are not reachable from the internet either.
    CHECK(!public_ipv4(0x64400001u) && !public_ipv4(0x647FFFFFu) && public_ipv4(0x64800000u));
    CHECK(!public_ipv4(0xA9FE0101u) && !public_ipv4(0x7F000001u) && !public_ipv4(0u));
}

static void test_discovery_allowed() {
    // Any private address when hosting on every address; never a public one.
    CHECK(discovery_allowed(0xC0A80105u, 0) && discovery_allowed(0x7F000001u, 0) && !discovery_allowed(0x490C2238u, 0));
    // Bound to one address: only its /24.
    CHECK(discovery_allowed(0xC0A80105u, 0xC0A80102u) && !discovery_allowed(0xC0A80205u, 0xC0A80102u));
    CHECK(!discovery_allowed(0x490C2238u, 0x490C2201u));
}

static void test_pilot_name() {
    char name[3];
    name[0] = 'L';
    name[1] = 'U';
    name[2] = 'K';
    CHECK(pilot_name(name) == "LUK");
    name[1] = 0;
    CHECK(pilot_name(name) == "L");
    name[1] = '~';
    name[2] = (char)0xFF;
    CHECK(pilot_name(name) == "L");
    name[0] = 7;
    CHECK(pilot_name(name).empty());
}

static void test_address_editor_port() {
    AddressEditor a;
    CHECK(AddressEditor::parse("10.0.0.5:28000", &a));
    CHECK(a.port == 28000 && a.text() == "10.0.0.5:28000" && a.target() == "10.0.0.5" && a.entry() == "10.0.0.5:28000" && a.label() == "10.0.0.5:28000");
    CHECK(AddressEditor::parse("10.0.0.5", &a) && a.port == 0 && a.entry() == "10.0.0.5");
    CHECK(!AddressEditor::parse("10.0.0.5:", &a));
    CHECK(!AddressEditor::parse("10.0.0.5:0", &a));
    CHECK(!AddressEditor::parse("10.0.0.5:65536", &a));
    CHECK(!AddressEditor::parse("10.0.0.5:1:2", &a));
    CHECK(!AddressEditor::parse("10.0.0:5", &a));
    // Typing a port keeps it; typing an address without one clears it.
    AddressEditor t;
    t.editing = true;
    t.begin_typing();
    t.type_text(":27100");
    CHECK(t.end_typing() && t.port == 27100 && t.target() == "192.168.1.2");
    t.editing = true;
    t.begin_typing();
    CHECK(t.typed == "192.168.1.2:27100");
    for (int i = 0; i < 6; ++i) t.type_backspace();
    CHECK(t.end_typing() && t.port == 0);
    // A saved hostname keeps its port apart; an IPv6 literal stays whole.
    AddressEditor h;
    h.load("friend.ddns.net:28000");
    CHECK(h.target() == "friend.ddns.net" && h.port == 28000 && h.entry() == "friend.ddns.net:28000" && !h.ipv4());
    h.load("fe80::1");
    CHECK(h.target() == "fe80::1" && h.port == 0);
    h.load("10.0.0.5:28000");
    CHECK(h.ipv4() == 0x0A000005u && h.port == 28000);
}

static void test_choose_host_address() {
    const std::vector<uint32_t> local = {0xC0A80105u, 0x64400007u};
    // The row is one of this machine's addresses (here a Tailscale one): listen there only.
    HostAddress h = choose_host_address(0x64400007u, local, 0xC0A80105u);
    CHECK(h.bind == 0x64400007u && h.shown == 0x64400007u);
    // Loopback always counts as local.
    h = choose_host_address(0x7F000001u, {}, std::nullopt);
    CHECK(h.bind == 0x7F000001u && h.shown == 0x7F000001u);
    // Another machine's address (the last JOIN), a saved hostname, or 0.0.0.0: every address, the fallback shown.
    h = choose_host_address(0x0A000009u, local, 0xC0A80105u);
    CHECK(h.bind == 0 && h.shown == 0xC0A80105u);
    h = choose_host_address(std::nullopt, local, 0xC0A80105u);
    CHECK(h.bind == 0 && h.shown == 0xC0A80105u);
    h = choose_host_address(0u, local, 0xC0A80105u);
    CHECK(h.bind == 0 && h.shown == 0xC0A80105u);
    h = choose_host_address(0x0A000009u, {}, std::nullopt);
    CHECK(h.bind == 0 && h.shown == 0);
    CHECK(ipv4_text(0x64400007u) == "100.64.0.7");
}

static void test_host_address_label() {
    CHECK(host_address_label(PortMapState::Open, "10.0.0.189", "73.12.34.56", 28000) == "YOUR NET ADDRESS 73.12.34.56:28000");
    CHECK(host_address_label(PortMapState::NoRouter, "10.0.0.189", "", 28000) == "YOUR LAN ADDRESS 10.0.0.189:28000");
    CHECK(host_address_label(PortMapState::Idle, "", "", 28000) == "NO NETWORK ADDRESS");
    CHECK(host_address_label(PortMapState::Open, "10.0.0.189", "73.12.34.56") == "YOUR NET ADDRESS 73.12.34.56");
    CHECK(host_address_label(PortMapState::Working, "10.0.0.189", "") == "YOUR LAN ADDRESS 10.0.0.189");
    CHECK(host_address_label(PortMapState::NoRouter, "10.0.0.189", "") == "YOUR LAN ADDRESS 10.0.0.189");
    CHECK(host_address_label(PortMapState::SharedAddress, "10.0.0.189", "100.64.0.9") == "YOUR LAN ADDRESS 10.0.0.189");
    CHECK(host_address_label(PortMapState::Idle, "", "") == "NO NETWORK ADDRESS");
}

static void test_lobby_start_failed() {
    Lobby h;
    h.host();
    h.on_start_failed();
    CHECK(h.state() == LobbyState::Failed && h.status() == "CANNOT HOST");
    Lobby j;
    j.join();
    j.on_start_failed();
    CHECK(j.state() == LobbyState::Failed && j.status() == "NETWORK ERROR");
}

static void test_player_out() {
    const std::vector<uint8_t> b = encode_out(9);
    CHECK(message_type(b.data(), b.size()) == (uint8_t)Msg::Out);
    uint8_t e = 0;
    CHECK(decode_out(b.data(), b.size(), &e) && e == 9);
    CHECK(!decode_out(b.data(), b.size() - 1, &e));
    const std::vector<uint8_t> life = encode_life_lost(9);
    CHECK(!decode_out(life.data(), life.size(), &e));
}

static void test_damage_batch() {
    std::vector<std::pair<uint16_t, int32_t>> in = {{0, 65}, {17, -8}, {301, 0}};
    const std::vector<uint8_t> b = encode_damage(3, in);
    CHECK(message_type(b.data(), b.size()) == (uint8_t)Msg::Damage);
    uint8_t e = 0;
    std::vector<std::pair<uint16_t, int32_t>> out;
    CHECK(decode_damage(b.data(), b.size(), &e, &out) && e == 3 && out == in);
    CHECK(!decode_damage(b.data(), b.size() - 1, &e, &out));
    std::vector<uint8_t> zero = b;
    zero[3] = 0;
    CHECK(!decode_damage(zero.data(), 4, &e, &out));
    std::vector<std::pair<uint16_t, int32_t>> many(250, {1, 1});
    CHECK(encode_damage(1, many).size() <= kMaxPacket);
}

static void test_list_status() {
    CHECK(list_pages(-1) == 1 && list_pages(0) == 1 && list_pages(6) == 1 && list_pages(7) == 2 && list_pages(13) == 3);
    CHECK(list_status(-1, 0) == "SEARCHING" && waiting_status(list_status(-1, 0)));
    CHECK(list_status(0, 0) == "NO GAMES FOUND");
    CHECK(list_status(1, 0) == "1 GAME FOUND");
    CHECK(list_status(6, 0) == "6 GAMES FOUND");
    CHECK(list_status(7, 0) == "7 GAMES FOUND  PAGE 1 OF 2");
    CHECK(list_status(15, 1) == "15 GAMES FOUND  PAGE 2 OF 3");
}

static void test_link_poll_edges() {
    // first connect
    LinkEdges e = link_poll_edges(true, false, 1, 0);
    CHECK(e.connected && !e.lost);
    // steady
    e = link_poll_edges(true, true, 1, 1);
    CHECK(!e.connected && !e.lost);
    // plain disconnect
    e = link_poll_edges(false, true, 1, 1);
    CHECK(lost_only(e));
    CHECK(!e.connected && e.lost);
    // drop and reconnect between two polls
    e = link_poll_edges(true, true, 2, 1);
    CHECK(!lost_only(e));
    CHECK(e.connected && e.lost);
    // connect and drop between two polls: no phantom peer
    e = link_poll_edges(false, false, 1, 0);
    CHECK(!e.connected && !e.lost);
    // connected, then connect+drop before the next poll
    e = link_poll_edges(false, true, 2, 1);
    CHECK(!e.connected && e.lost);
    // idle
    e = link_poll_edges(false, false, 0, 0);
    CHECK(!e.connected && !e.lost);
}

static std::vector<uint8_t> hex(const char* s) {
    std::vector<uint8_t> v;
    for (; s[0] && s[1]; s += 2) v.push_back((uint8_t)std::strtoul(std::string(s, 2).c_str(), nullptr, 16));
    return v;
}

// draft-irtf-cfrg-cpace-21 B.1 (X25519, SHA-512). Its generator hash has bit 254 set, the case canonical_field handles.
static void test_cpace_vectors() {
    const std::string prs = "Password";
    const std::vector<uint8_t> ci = hex("0b415f696e69746961746f720b425f726573706f6e646572");
    const std::vector<uint8_t> sid = hex("7e4b4791d6a8ef019b936c79fb7f2c57");
    uint8_t g[32];
    Cpace::generator(g, prs, ci, sid);
    CHECK(std::vector<uint8_t>(g, g + 32) == hex("d04bf6d41f6a289632a2e929fa29bebd51092512a7829fdde7d314b62f05a73f"));

    // The draft's vectors use ADa = "ADa", ADb = "ADb"; ours are empty, so only Ya, Yb and the shared key's agreement are checked here.
    const std::vector<uint8_t> ya = hex("21b4f4bd9e64ed355c3eb676a28ebedaf6d8f17bdc365995b319097153044080");
    const std::vector<uint8_t> yb = hex("848b0779ff415f0af4ea14df9dd1d3c29ac41d836c7808896c4eba19c51ac40a");
    Cpace a, b;
    CHECK(a.begin(true, prs, ci, sid, ya.data()));
    CHECK(b.begin(false, prs, ci, sid, yb.data()));
    CHECK(std::vector<uint8_t>(a.point(), a.point() + 32) == hex("1d13c89278cdadd826f6d8d7f887701430f8380ddc17611cdd6dc989ce0c9f32"));
    CHECK(std::vector<uint8_t>(b.point(), b.point() + 32) == hex("248cccf6d5cdc3646f0ad593f9e6cef4e69d4945f8372e623512ecea32185623"));
    uint8_t pa[32], pb[32];
    memcpy(pa, a.point(), 32);
    memcpy(pb, b.point(), 32);
    CHECK(a.finish(pb) && b.finish(pa));
    CHECK(memcmp(a.isk(), b.isk(), 64) == 0);
    CHECK(a.check(b.tag()) && b.check(a.tag()));
    const SessionKeys ka = a.keys(), kb = b.keys();
    CHECK(memcmp(ka.send, kb.recv, 32) == 0 && memcmp(ka.recv, kb.send, 32) == 0 && memcmp(ka.send, ka.recv, 32) != 0);

    // B.1.5: the ISK with the draft's own ADa = "ADa", ADb = "ADb".
    const std::vector<uint8_t> ada = {'A', 'D', 'a'}, adb = {'A', 'D', 'b'};
    Cpace va, vb;
    CHECK(va.begin(true, prs, ci, sid, ya.data(), ada) && vb.begin(false, prs, ci, sid, yb.data(), adb));
    CHECK(va.finish(pb, adb) && vb.finish(pa, ada));
    const std::vector<uint8_t> isk = hex("6e19b875f7a561d6b3ca3dbb9ef42ac55de3e717881018204b8922b4d5e53bb2aa82c300bea7b65d2b671da71922ddf6472301b79bc270adfa8bf413285f2263");
    CHECK(std::vector<uint8_t>(va.isk(), va.isk() + 64) == isk && std::vector<uint8_t>(vb.isk(), vb.isk() + 64) == isk);
    CHECK(va.check(vb.tag()) && vb.check(va.tag()));

    // B.1.10: low-order points must abort.
    for (const char* u : {"0000000000000000000000000000000000000000000000000000000000000000", "0100000000000000000000000000000000000000000000000000000000000000",
                          "ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f", "e0eb7a7c3b41b8ae1656e3faf19fc46ada098deb9c32b1fd866205165f49b800",
                          "5f9c95bca3508c24b1d0b1559c83ef5b04445cc4581c8e86d8224eddd09f1157", "edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
                          "eeffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f"}) {
        Cpace c;
        CHECK(c.begin(false, prs, ci, sid, yb.data()));
        CHECK(!c.finish(hex(u).data()));
    }

    // A wrong password: both sides finish, neither tag checks.
    Cpace c, d;
    CHECK(c.begin(true, "123456", ci, sid) && d.begin(false, "123457", ci, sid));
    memcpy(pa, c.point(), 32);
    memcpy(pb, d.point(), 32);
    CHECK(c.finish(pb) && d.finish(pa));
    CHECK(!c.check(d.tag()) && !d.check(c.tag()));
}

static void test_cipher() {
    SessionKeys a, b;
    for (int i = 0; i < 32; ++i) {
        a.send[i] = (uint8_t)i;
        a.recv[i] = (uint8_t)(100 + i);
    }
    memcpy(b.send, a.recv, 32);
    memcpy(b.recv, a.send, 32);
    Cipher x, y;
    x.install(a);
    y.install(b);
    const std::vector<uint8_t> msg = encode_launch("hello");
    std::vector<uint8_t> out;

    // Round trip both classes.
    std::vector<uint8_t> r0 = x.seal(msg, true);
    CHECK(r0.size() == msg.size() + kSealOverhead);
    CHECK(y.open(r0.data(), r0.size(), &out) == Cipher::Open::Ok && out == msg);
    std::vector<uint8_t> u0 = x.seal(msg, false);
    std::vector<uint8_t> u1 = x.seal(msg, false);
    std::vector<uint8_t> u2 = x.seal(msg, false);

    // Unreliable: out of order is fine, a replay is dropped.
    CHECK(y.open(u2.data(), u2.size(), &out) == Cipher::Open::Ok);
    CHECK(y.open(u0.data(), u0.size(), &out) == Cipher::Open::Ok);
    CHECK(y.open(u0.data(), u0.size(), &out) == Cipher::Open::Drop);
    CHECK(y.open(u2.data(), u2.size(), &out) == Cipher::Open::Drop);

    // Tampered header, tag or body: an unreliable one is dropped.
    for (size_t at : {(size_t)2, (size_t)12, u1.size() - 1}) {
        std::vector<uint8_t> t = u1;
        t[at] ^= 1;
        CHECK(y.open(t.data(), t.size(), &out) == Cipher::Open::Drop);
    }
    CHECK(y.open(u1.data(), u1.size(), &out) == Cipher::Open::Ok);

    // Far behind the window: dropped.
    std::vector<uint8_t> old = x.seal(msg, false);
    for (int i = 0; i < 70; ++i) {
        std::vector<uint8_t> n = x.seal(msg, false);
        CHECK(y.open(n.data(), n.size(), &out) == Cipher::Open::Ok);
    }
    CHECK(y.open(old.data(), old.size(), &out) == Cipher::Open::Drop);

    // Reliable: a replay, a skipped one or a tampered one ends the session.
    CHECK(y.open(r0.data(), r0.size(), &out) == Cipher::Open::Fail);
    std::vector<uint8_t> r1 = x.seal(msg, true);
    std::vector<uint8_t> r2 = x.seal(msg, true);
    CHECK(y.open(r2.data(), r2.size(), &out) == Cipher::Open::Fail);
    std::vector<uint8_t> t = r1;
    t.back() ^= 1;
    CHECK(y.open(t.data(), t.size(), &out) == Cipher::Open::Fail);
    CHECK(y.open(r1.data(), r1.size(), &out) == Cipher::Open::Ok);

    // Plaintext is refused once sealed; the wrong direction's key does not open.
    CHECK(y.open(msg.data(), msg.size(), &out) == Cipher::Open::Drop);
    std::vector<uint8_t> back = y.seal(msg, false);
    CHECK(y.open(back.data(), back.size(), &out) == Cipher::Open::Drop);
    CHECK(x.open(back.data(), back.size(), &out) == Cipher::Open::Ok && out == msg);

    // Nothing opens without a key.
    Cipher z;
    CHECK(z.open(u1.data(), u1.size(), &out) == Cipher::Open::Drop);
}

// mp.channel: a mod's bytes on a named channel round-trip; out-of-range names and sizes are never encoded, and a truncated or padded message never decodes.
static void test_mod_channel_roundtrip() {
    const uint8_t data[] = {1, 2, 3, 250};
    const std::vector<uint8_t> b = encode_mod("rain.state", data, sizeof data);
    std::string ch;
    std::vector<uint8_t> out;
    CHECK(message_type(b.data(), b.size()) == (uint8_t)Msg::Mod);
    CHECK(decode_mod(b.data(), b.size(), &ch, &out) && ch == "rain.state" && out == std::vector<uint8_t>(data, data + 4));
    const std::vector<uint8_t> empty = encode_mod("x", nullptr, 0);
    CHECK(decode_mod(empty.data(), empty.size(), &ch, &out) && ch == "x" && out.empty());
    CHECK(!decode_mod(b.data(), b.size() - 1, &ch, &out));
    std::vector<uint8_t> padded = b;
    padded.push_back(0);
    CHECK(!decode_mod(padded.data(), padded.size(), &ch, &out));
    const std::vector<uint8_t> big(kModChannelDataMax + 1, 7);
    CHECK(encode_mod("x", big.data(), big.size()).empty() && encode_mod("", data, 1).empty() && encode_mod(nullptr, data, 1).empty());
    CHECK(encode_mod(std::string(kModChannelNameMax + 1, 'a').c_str(), data, 1).empty() && !encode_mod(std::string(kModChannelNameMax, 'a').c_str(), big.data(), kModChannelDataMax).empty());
    CHECK(encode_mod(std::string(kModChannelNameMax, 'a').c_str(), big.data(), kModChannelDataMax).size() <= kMaxPacket);
}

// A session recording goes to strangers in bug reports: a new message type stays out until it is listed on purpose.
static void test_recordable_messages()
{

    for (Msg m : {Msg::Hello, Msg::Auth, Msg::Accept, Msg::Pake1, Msg::Pake2, Msg::Pake3, Msg::Name, Msg::Launch, Msg::Mods, Msg::Mod, Msg::Ship, Msg::Progress}) CHECK(!recordable_message((uint8_t)m));

    int allowed = 0;

    for (int t = 0; t < 256; ++t) allowed += recordable_message((uint8_t)t) ? 1 : 0;

    CHECK(allowed == 18);
    CHECK(recordable_message((uint8_t)Msg::State) && recordable_message((uint8_t)Msg::Damage) && recordable_message((uint8_t)Msg::Bye));
}

int main() {
#ifdef _WIN32
    // Report failed checks on stderr instead of the Debug CRT's modal dialog.
    _set_error_mode(_OUT_TO_STDERR);
    _set_abort_behavior(0, _WRITE_ABORT_MSG | _CALL_REPORTFAULT);
#endif
    test_recordable_messages();
    test_cpace_vectors();
    test_mod_channel_roundtrip();
    test_cipher();
    test_link_poll_edges();
    test_launch_and_bye_roundtrip();
    test_state_roundtrip_and_bounds();
    test_result_presence_and_state_epoch();
    test_obj_snapshot_and_event();
    test_damage_batch();
    test_life_lost();
    test_mission_id();
    test_player_out();
    test_hello_roundtrip();
    test_address_editor();
    test_code_editor();
    test_lobby_join_connects_and_checks_version();
    test_lobby_join_times_out();
    test_lobby_no_hello_after_connect();
    test_lobby_version_mismatch();
    test_mods_differ();
    test_lobby_refuses_other_mods();
    test_lobby_password_guess_delay();
    test_handshake_gate();
    test_tow_seg_ok();
    test_lobby_lost_after_connect();
    test_lobby_cancel_from_anywhere();
    test_lobby_local_build_override();
    test_address_editor_input();
    test_address_editor_light_flick_steps();
    test_lobby_start_failed();
    test_discovery_messages();
    test_skip_message();
    test_briefing_done_message();
    test_continue_message();
    test_tow_seg_message();
    test_upgrades_message();
    test_trigger_message();
    test_shot_message();
    test_tow_trip_message();
    test_hit_and_rules_messages();
    test_address_editor_typing();
    test_lobby_idle_status();
    test_status_dots();
    test_public_ipv4();
    test_discovery_allowed();
    test_pilot_name();
    test_host_address_label();
    test_address_editor_port();
    test_choose_host_address();
    test_lobby_join_lost_before_hello();
    test_lobby_join_timeout_setting();
    test_address_editor_saved_hostname();
    test_pick_and_ready();
    test_browse();
    test_list_status();
    test_lobby_password();
    test_auth_accept_roundtrip();
    test_name_editor();
    test_split_relay_hash();
    printf("net_core_test OK\n");
    return 0;
}
