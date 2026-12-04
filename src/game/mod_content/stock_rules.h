#pragma once
// Stock mission scripts as level rules from the player's US v1.0 ROM: the twin of the explorer's stockRules (rs64assets.js), matched line
// for line by test_stock_rules.mjs --cpp. text() writes rules.txt with "as stock_<id>" names; read() parses it with level_rules.h.
#include "level_rules.h"
#include <charconv>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <functional>
#include <regex>
#include <set>
#include <span>
#include <sstream>

namespace rs64stock {

// The four functions a level at 0x8010A450 (init, slot 1, score, every frame); the overlay's ROM image ends at 0x8010B6D0.
constexpr uint32_t kTable = 0x8010A450u;
constexpr uint32_t kImageEnd = 0x8010B6D0u;
constexpr uint32_t kVarsEnd = 0x8010E000u;

// Levels whose derived rules replayed the same as the stock script (tools/debug/recordings/stock-rules-ab.ps1), solo and in co-op.
constexpr int kProven[] = { 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 20 };

namespace detail {

struct Val;
using V = std::shared_ptr<const Val>;

struct Leaf {
    V l;
    std::string op;
    V r;
};

// A number, an atom (flag, counter, var, timer, distance, hitpoints, health, speed, difficulty, restarted, random), a test, an xor,
// a variable plus a number, text only a raw line can hold, a variable less the frame time (a), a sum of signed terms, or a shifted left by n.
struct Val {
    enum class K { Num, Atom, Cmp, Xor, Sum, Text, Countdown, Expr, Shl } k = K::Num;
    double n = 0;
    std::string atom, name, text;
    double i = 0;
    uint32_t at = 0;
    std::shared_ptr<const Leaf> cmp;
    V a, b;
    std::vector<std::pair<double, V>> terms;
};

inline V num(double n)
{

    auto v = std::make_shared<Val>();

    v->n = n;

    return v;
}

inline bool isNum(const V& v)
{
    return v && v->k == Val::K::Num;
}

inline bool isAtom(const V& v)
{
    return v && v->k == Val::K::Atom;
}

inline bool truthy(const V& v)
{
    return v && (v->k != Val::K::Num || (v->n != 0 && !std::isnan(v->n)));
}

// JavaScript's ToInt32 and ToUint32.
inline int32_t toInt32(double d)
{

    if (!std::isfinite(d)) return 0;

    const double m = std::fmod(std::trunc(d), 4294967296.0);

    return (int32_t)(uint32_t)(int64_t)(m < 0 ? m + 4294967296.0 : m);
}

inline uint32_t toUint32(double d)
{
    return (uint32_t)toInt32(d);
}

// JavaScript's String(number) for the values the scripts hold.
inline std::string jsNum(double d)
{

    if (std::isnan(d)) return "NaN";

    if (d == std::trunc(d) && std::fabs(d) < 1e21)
    {
        char b[32];

        std::snprintf(b, sizeof b, "%.0f", d == 0 ? 0.0 : d);

        return b;
    }

    char b[64];

#if defined(__APPLE__)

    // Floating-point std::to_chars needs macOS 13.3. The shortest %g that reads back exactly matches it, except one-digit values like 0.0005 stay fixed as in JavaScript.
    for (int precision = 1; precision <= 17; ++precision) {
        std::snprintf(b, sizeof b, "%.*g", precision, d);

        if (std::strtod(b, nullptr) == d) break;
    }

    return b;

#else
    const auto r = std::to_chars(b, b + sizeof b, d);

    return std::string(b, r.ptr);
#endif
}

inline double precision6(double d)
{

    char b[64];

    std::snprintf(b, sizeof b, "%.6g", d);

    return std::strtod(b, nullptr);
}

inline std::string hex(uint32_t n)
{

    char b[16];

    std::snprintf(b, sizeof b, "%08x", n);

    return b;
}

// Structural equality, as the explorer's JSON.stringify comparison.
inline std::string key(const V& v)
{

    if (!v) return "u";

    switch (v->k)
    {
        case Val::K::Num: return "n" + jsNum(v->n);
        case Val::K::Atom: return "a" + v->atom + "|" + jsNum(v->i) + "|" + v->name + "|" + std::to_string(v->at);
        case Val::K::Cmp: return "c(" + key(v->cmp->l) + v->cmp->op + key(v->cmp->r) + ")";
        case Val::K::Xor: return "x(" + key(v->a) + "," + key(v->b) + ")";
        case Val::K::Sum: return "s(" + key(v->a) + "," + jsNum(v->n) + ")";
        case Val::K::Text: return "t" + v->text;
        case Val::K::Countdown: return "d(" + key(v->a) + ")";
        case Val::K::Shl: return "h(" + key(v->a) + "," + jsNum(v->n) + ")";
        case Val::K::Expr:
        {
            std::string s = "e(";

            for (const auto& [sign, t] : v->terms) s += (sign < 0 ? "-" : "+") + key(t);

            return s + ")";
        }
    }

    return "?";
}

inline const char* negOp(const std::string& o)
{
    return o == "==" ? "!=" : o == "!=" ? "==" : o == "<" ? ">=" : o == ">=" ? "<" : o == ">" ? "<=" : ">";
}

inline const char* flipOp(const std::string& o)
{
    return o == "<" ? ">" : o == ">" ? "<" : o == "<=" ? ">=" : o == ">=" ? "<=" : o.c_str();
}

inline std::shared_ptr<const Leaf> negLeaf(const std::shared_ptr<const Leaf>& c)
{
    return std::make_shared<Leaf>(Leaf{ c->l, negOp(c->op), c->r });
}

inline std::optional<std::string> exprText(const std::vector<std::pair<double, V>>& terms);

inline std::optional<std::string> atomText(const V& v)
{

    if (!v) return std::nullopt;

    if (v->k == Val::K::Num) return jsNum(v->n);

    if (v->k == Val::K::Text) return v->text;

    if (v->k == Val::K::Sum) return atomText(v->a).value_or("null") + " + " + jsNum(v->n);

    if (v->k == Val::K::Expr) return exprText(v->terms);

    if (v->k != Val::K::Atom) return std::nullopt;

    const std::string& a = v->atom;

    if (a == "flag" || a == "counter" || a == "timer" || a == "random") return a + "(" + jsNum(v->i) + ")";

    if (a == "distance" || a == "hitpoints" || a == "health") return a + "(" + v->name + ")";

    if (a == "speed" || a == "difficulty") return a + "()";

    if (a == "var") return v->name;

    return std::nullopt;
}

// Sums a condition can hold: each term a number, a flag, a counter or a script variable.
inline std::optional<std::vector<std::pair<double, V>>> termsOf(const V& v)
{

    if (isNum(v) || (isAtom(v) && (v->atom == "flag" || v->atom == "counter" || v->atom == "var"))) return std::vector<std::pair<double, V>>{ { 1, v } };

    if (v && v->k == Val::K::Sum && v->a->atom == "var") return std::vector<std::pair<double, V>>{ { 1, v->a }, { 1, num(v->n) } };

    if (v && v->k == Val::K::Expr) return v->terms;

    return std::nullopt;
}

inline V sumOf(const V& a, const V& c, double sign)
{

    const auto x = termsOf(a);
    const auto y = termsOf(c);

    if (!x || !y) return nullptr;

    auto e = std::make_shared<Val>();

    e->k = Val::K::Expr;
    e->terms = *x;

    for (const auto& [s, t] : *y) e->terms.push_back({ s * sign, t });

    return e;
}

// "counter(10) + counter(11) - 3"; none when it starts with a term taken away.
inline std::optional<std::string> exprText(const std::vector<std::pair<double, V>>& terms)
{

    std::string out;

    for (size_t k = 0; k < terms.size(); k++)
    {
        const auto& [s, t] = terms[k];
        const bool neg = (s < 0) != (isNum(t) && t->n < 0);
        const std::string body = isNum(t) ? jsNum(std::fabs(t->n)) : atomText(t).value_or("null");

        if (!k && neg) return std::nullopt;

        out += k ? std::string(neg ? " - " : " + ") + body : body;
    }

    return out;
}

inline bool leadsWithNumber(const V& v)
{
    return isNum(v) || (v && v->k == Val::K::Expr && isNum(v->terms[0].second));
}

inline std::optional<std::string> leafText(const Leaf& c)
{

    V l = c.l;
    V r = c.r;
    std::string op = c.op;

    if (leadsWithNumber(l) && !leadsWithNumber(r))
    {
        std::swap(l, r);
        op = flipOp(op);
    }

    const bool lExpr = l && l->k == Val::K::Expr;
    const bool rExpr = r && r->k == Val::K::Expr;

    if (lExpr || rExpr)
    {
        const auto lt = leadsWithNumber(l) ? std::nullopt : atomText(l);
        const auto rt = isNum(r) || isAtom(r) || rExpr ? atomText(r) : std::nullopt;

        if (!lt || !rt) return std::nullopt;

        return *lt + " " + op + " " + *rt;
    }

    const bool rZero = isNum(r) && r->n == 0;

    if (isAtom(l) && l->atom == "restarted" && rZero && (op == "==" || op == "!=")) return std::string(op == "==" ? "not restarted()" : "restarted()");

    if (isAtom(l) && l->atom == "flag" && rZero && (op == "!=" || op == "=="))
    {
        return (op == "!=" ? "flag(" : "not flag(") + jsNum(l->i) + ")";
    }

    if (!isAtom(l) || l->atom == "restarted" || !(isNum(r) || (isAtom(r) && r->atom != "restarted"))) return std::nullopt;

    return atomText(l).value_or("null") + " " + op + " " + atomText(r).value_or("null");
}

// Condition trees: a leaf, an and or an or of parts.
struct Cond;
using C = std::shared_ptr<const Cond>;

struct Cond {
    std::shared_ptr<const Leaf> leaf;
    bool isAnd = false;
    std::vector<C> parts;
};

inline C leafCond(const std::shared_ptr<const Leaf>& l)
{

    auto c = std::make_shared<Cond>();

    c->leaf = l;

    return c;
}

inline C join(bool isAnd, const C& a, const C& b)
{

    auto c = std::make_shared<Cond>();

    c->isAnd = isAnd;

    for (const auto& x : { a, b })
    {
        if (!x->leaf && x->isAnd == isAnd) c->parts.insert(c->parts.end(), x->parts.begin(), x->parts.end());
        else c->parts.push_back(x);
    }

    return c;
}

inline std::optional<std::string> condText(const C& c)
{

    if (c->leaf) return leafText(*c->leaf);

    std::string out;

    for (size_t k = 0; k < c->parts.size(); k++)
    {
        const auto& p = c->parts[k];
        auto t = condText(p);

        if (!t) return std::nullopt;

        if (c->isAnd && !p->leaf && !p->isAnd) t = "(" + *t + ")";

        out += (k ? (c->isAnd ? " and " : " or ") : "") + *t;
    }

    return out;
}

// One action: its kind and rules.txt line, or an "if" with its condition and actions. n / var: what a flag, counter, set or add writes.
struct Act {
    std::string kind, line, cond;
    std::vector<Act> body;
    double n = 0;
    std::string var;
};

inline Act act(const std::string& kind, const std::string& line, double n = 0, const std::string& var = "")
{
    return Act{ kind, line, "", {}, n, var };
}

struct Edge {
    uint32_t to = 0;
    bool tested = false;
    std::shared_ptr<const Leaf> test;
    struct Block* node = nullptr;
};

struct Watch {
    uint32_t fn = 0, site = 0;
    V flag, value, counter, atLeast;
};

struct Op {
    enum class K { Action, Raw, Score, Watch, Timer, Call } k = K::Raw;
    Act action;
    std::string raw;
    Watch watch;
    V after;
    uint32_t fn = 0;
};

using State = std::map<std::string, V>;

struct Block {
    uint32_t at = 0, to = 0;
    double idx = 0;
    std::vector<Edge> succ;
    std::vector<Block*> preds;
    std::vector<Op> ops, takenOps;
    std::string end;
    bool dead = false, hasTaken = false;
    State taken;
};

struct Fn {
    uint32_t start = 0, end = 0;
    bool loop = false;
    std::vector<std::unique_ptr<Block>> blocks, clones;
    std::map<uint32_t, Block*> byAt;
    std::set<const Block*> exit;
    std::map<const Block*, std::vector<Block*>> pd;
};

struct Ctx {
    bool init = false, record = true, guarded = false;
    int depth = 0;
};

class Reader {
public:
    Reader(std::span<const uint8_t> rom, int level) : rom_(rom), level_(level), frameFns_{ slot(3) } {}

    bool ok() const
    {
        return rom_.size() >= 0x200000 && word(kTable) == 0x80101090u && level_ >= 0 && level_ <= 20;
    }

    // The rules as text, start and every frame first, the others as the walk made them; ids adds "as stock_<id>" to each header.
    std::string text(bool ids)
    {

        if (!ok()) return {};

        Rule start{ "start", "", 0, 0, id(slot(0)), {} };

        rules_.push_back(std::make_shared<Rule>(start));

        const auto startRule = rules_.back();

        startRule->actions = body(slot(0), Ctx{ true });

        rules_.push_back(std::make_shared<Rule>(Rule{ "frame", "", 0, 0, id(slot(3)), {} }));

        const auto frameRule = rules_.back();

        frameRule->actions = body(slot(3), Ctx{});
        body(slot(2), Ctx{ false, false });

        // Script variables in the overlay's ROM image start at their ROM value.
        std::vector<Act> inits;

        for (const auto& [a, w] : varWidth_)
        {
            if (a >= kImageEnd) continue;

            const double v = w == 1 ? byte(a) : w == 2 ? (double)(int16_t)(word(a) >> 16) : (double)(int32_t)word(a);

            if (v != 0) inits.push_back(act("set", "set var_" + hex(a) + " " + jsNum(v), 0, "var_" + hex(a)));
        }

        startRule->actions.insert(startRule->actions.begin(), inits.begin(), inits.end());

        std::string out;
        std::vector<std::shared_ptr<Rule>> ordered = { startRule, frameRule };

        for (const auto& r : rules_)
        {
            if (r != startRule && r != frameRule) ordered.push_back(r);
        }

        for (const auto& r : ordered)
        {
            out += (out.empty() ? "" : "\n\n") + header(*r, ids) + "\n";

            write(r->actions, 1, out);
            out += "end";
        }

        return out.empty() ? out : named(out + "\n");
    }

    // The script's variables under names from the rules text: by what they count or hold, a once-only guard by the most telling action it
    // guards, else value_1, value_2. The explorer's reader (stockVariableNames in rs64assets.js) names them the same way.
    static std::string named(const std::string& text)
    {

        static const std::regex kVariable(R"(\b(?:var|random)_[0-9a-f]{8}\b)");

        std::vector<std::string> lines;
        std::istringstream in(text);

        for (std::string l; std::getline(in, l);) lines.push_back(l);

        const auto trim = [](const std::string& s) {

            const size_t a = s.find_first_not_of(' ');

            return a == std::string::npos ? std::string() : s.substr(a);
        };

        const auto indent = [](const std::string& s) { return s.find_first_not_of(' ') == std::string::npos ? s.size() : s.find_first_not_of(' '); };
        const auto words = [](const std::string& s) {

            std::vector<std::string> w;
            std::istringstream ws(s);

            for (std::string x; ws >> x;) w.push_back(x);

            return w;
        };

        const auto guarded = [&](const std::string& v) -> std::optional<std::string> {

            size_t at = 0;

            while (at < lines.size() && !(trim(lines[at]).rfind("if ", 0) == 0 && lines[at].find(v + " == 0") != std::string::npos)) at++;

            if (at == lines.size()) return std::nullopt;

            std::vector<std::vector<std::string>> said;
            bool sets = false;

            for (size_t i = at + 1; i < lines.size() && indent(lines[i]) > indent(lines[at]); i++)
            {
                said.push_back(words(lines[i]));
                sets |= trim(lines[i]) == "set " + v + " 1";
            }

            if (!sets) return std::nullopt;

            static const std::pair<const char*, int> kKinds[] = { { "win", 0 }, { "fail", 0 }, { "voice", 1 }, { "camera", 2 }, { "complete", 3 }, { "song", 4 }, { "flag", 5 }, { "counter", 6 }, { "sound", 7 }, { "timer", 8 } };

            for (const auto& [word, kind] : kKinds)
            {
                for (const auto& w : said)
                {
                    if (w.empty() || w[0] != word) continue;

                    std::string arg = w.size() > 1 ? w[1] : "";

                    if (kind == 2) std::transform(arg.begin(), arg.end(), arg.begin(), [](unsigned char c) { return (char)std::tolower(c); });

                    switch (kind)
                    {
                        case 0: return std::string("mission_over");
                        case 1: return "voice_" + arg + "_played";
                        case 2: return arg + "_shown";
                        case 3: return "objective_" + (w.size() > 2 ? w[2] : "") + "_done";
                        case 4: return std::string("music_set");
                        case 5: return "flag_" + arg + "_set";
                        case 6: return "counter_" + arg + "_added";
                        case 7: return "sound_" + arg + "_played";
                        default: return "timer_" + arg + "_set";
                    }
                }
            }

            return std::string("done");
        };

        std::map<std::string, std::string> names;
        std::map<std::string, int> used;

        for (auto it = std::sregex_iterator(text.begin(), text.end(), kVariable); it != std::sregex_iterator(); ++it)
        {
            const std::string v = it->str();

            if (names.count(v)) continue;

            std::string base = "value";

            const auto any = [&](const std::function<bool(const std::string&)>& f) { return std::any_of(lines.begin(), lines.end(), [&](const std::string& l) { return f(trim(l)); }); };

            if (any([&](const std::string& l) { return l == "count_down " + v; })) base = "countdown";
            else if (any([&](const std::string& l) { return l.rfind("song state ", 0) == 0 && l.size() > v.size() && l.compare(l.size() - v.size() - 1, v.size() + 1, " " + v) == 0; })) base = "music_state";
            else if (v.rfind("random_", 0) == 0) base = "random_pick";
            else base = guarded(v).value_or("value");

            const int n = ++used[base];

            names[v] = base == "value" ? "value_" + std::to_string(n) : (n > 1 ? base + "_" + std::to_string(n) : base);
        }

        std::string out;
        auto last = text.cbegin();

        for (auto it = std::sregex_iterator(text.begin(), text.end(), kVariable); it != std::sregex_iterator(); ++it)
        {
            out.append(last, text.cbegin() + it->position());
            out += names[it->str()];
            last = text.cbegin() + it->position() + it->length();
        }

        return out.append(last, text.cend());
    }

private:
    struct Rule {
        std::string when, cond;
        double value = 0, count = 0;
        std::string id, name;
        std::vector<Act> actions;
    };

    std::span<const uint8_t> rom_;
    int level_;
    std::vector<std::shared_ptr<Rule>> rules_;
    std::map<std::string, std::shared_ptr<Rule>> runRules_, watchRules_;
    std::vector<std::pair<uint32_t, int>> varWidth_;
    std::map<uint32_t, std::unique_ptr<Fn>> decoded_;

    // Functions entered with the frame's seconds in $f12, the step the objective timers advance by: the every frame function and what it calls with $f12 untouched.
    std::set<uint32_t> frameFns_;

    static std::string id(uint32_t a)
    {
        return "stock_" + hex(a);
    }

    bool inRom(uint32_t a) const
    {

        const int64_t o = (int64_t)a - 0x7FFFF400;

        return o >= 0 && o + 4 <= (int64_t)rom_.size();
    }

    uint32_t word(uint32_t a) const
    {

        if (!inRom(a)) return 0;

        const size_t o = a - 0x7FFFF400u;

        return (uint32_t)rom_[o] << 24 | (uint32_t)rom_[o + 1] << 16 | (uint32_t)rom_[o + 2] << 8 | rom_[o + 3];
    }

    uint32_t byte(uint32_t a) const
    {
        return inRom(a) ? rom_[a - 0x7FFFF400u] : 0;
    }

    uint32_t slot(int k) const
    {
        return word(kTable + (uint32_t)level_ * 16u + (uint32_t)k * 4u);
    }

    // A float from its bits; a denormal is a small integer register reused as a float, which the game reads as 0.
    static double f32(uint32_t bits)
    {

        float f;

        std::memcpy(&f, &bits, 4);

        const double v = f;

        return std::fabs(v) < 1e-30 ? 0 : (v == std::trunc(v) ? v : precision6(v));
    }

    double f64(uint32_t a) const
    {

        const uint64_t bits = (uint64_t)word(a) << 32 | word(a + 4);
        double d;

        std::memcpy(&d, &bits, 8);

        return precision6(d);
    }

    std::optional<std::string> cstr(uint32_t a) const
    {

        std::string t;

        for (uint32_t k = 0; k < 64 && inRom(a + k); k++)
        {
            const uint8_t c = rom_[a + k - 0x7FFFF400u];

            if (!c) return t.size() >= 2 ? std::optional<std::string>(t) : std::nullopt;

            if (c < 0x20 || c > 0x7E) return std::nullopt;

            t += (char)c;
        }

        return std::nullopt;
    }

    static std::string header(const Rule& r, bool ids)
    {

        std::string s;

        if (r.when == "start") s = "when start";
        else if (r.when == "frame") s = "every frame";
        else if (r.when == "run") s = "when run " + r.name;
        else if (r.when == "flagIs") s = "when flag " + jsNum(r.value);
        else if (r.when == "counterAtLeast") s = "when counter " + jsNum(r.value) + " reaches " + jsNum(r.count);
        else s = "when true: " + r.cond;

        if (!r.cond.empty() && r.when != "true") s += " if " + r.cond;

        if (ids) s += " as " + r.id;

        return s;
    }

    static void write(const std::vector<Act>& list, int depth, std::string& out)
    {

        const std::string pad((size_t)depth * 4, ' ');

        for (const auto& a : list)
        {
            if (a.kind != "if")
            {
                out += pad + a.line + "\n";
                continue;
            }

            out += pad + "if " + a.cond + "\n";
            write(a.body, depth + 1, out);
            out += pad + "end\n";
        }
    }

    Block* node(Fn& fn, const Edge& e) const
    {

        if (e.node) return e.node;

        const auto it = fn.byAt.find(e.to);

        return it == fn.byAt.end() ? nullptr : it->second;
    }

    static bool isBranch(uint32_t i)
    {

        const uint32_t op = i >> 26;
        const uint32_t rt = (i >> 16) & 31;

        return (op >= 4 && op <= 7) || (op >= 0x14 && op <= 0x17) || (op == 1 && rt <= 3) || (op == 0x11 && ((i >> 21) & 31) == 8);
    }

    V varAt(uint32_t a, int width)
    {

        if (a < kTable || a >= kVarsEnd) return nullptr;

        const auto it = std::find_if(varWidth_.begin(), varWidth_.end(), [&](const auto& p) { return p.first == a; });

        if (it == varWidth_.end()) varWidth_.push_back({ a, width });
        else it->second = width;

        auto v = std::make_shared<Val>();

        v->k = Val::K::Atom;
        v->atom = "var";
        v->name = "var_" + hex(a);
        v->at = a;

        return v;
    }

    void exec(Fn& fn, Block& b, State& st);
    Fn& decode(uint32_t start);
    Block* ipdom(Fn& fn, Block* b);
    std::vector<Act> body(uint32_t fnAt, Ctx ctx);
    std::vector<Act> ops(Fn& fn, Block* b, Ctx ctx, bool top);
    std::vector<Act> seq(Fn& fn, Block* b, Block* stop, Ctx ctx, bool tail, int depth = 0);
    std::string runRule(uint32_t fnAt, Ctx ctx);
    std::string watchRule(const Watch& w, Ctx ctx, bool armedFromStart);
};

inline void Reader::exec(Fn& fn, Block& b, State& st)
{

    State* cur = &st;

    const auto get = [&](const std::string& k) -> V {

        if (k == "r0") return num(0);

        const auto it = cur->find(k);

        return it == cur->end() ? nullptr : it->second;
    };

    const auto set = [&](const std::string& k, const V& v) {

        if (k == "r0") return;

        if (!v) cur->erase(k);
        else (*cur)[k] = v;
    };

    const auto r = [](uint32_t n) { return "r" + std::to_string(n); };
    const auto f = [](uint32_t n) { return "f" + std::to_string(n); };

    const auto text = [](const std::string& t) {

        auto v = std::make_shared<Val>();

        v->k = Val::K::Text;
        v->text = t;

        return V(v);
    };

    const auto bin = [&](const V& a, const std::string& o, const V& c) -> V {

        if (!a || !c) return nullptr;

        return text("(" + atomText(a).value_or("?") + " " + o + " " + atomText(c).value_or("?") + ")");
    };

    const auto cmpVal = [](const V& l, const std::string& o, const V& rr) -> V {

        if (!l || !rr) return nullptr;

        if (isNum(l) && isNum(rr)) return num(o == "<" ? l->n < rr->n : o == "<=" ? l->n <= rr->n : l->n == rr->n);

        auto v = std::make_shared<Val>();

        v->k = Val::K::Cmp;
        v->cmp = std::make_shared<Leaf>(Leaf{ l, o, rr });

        return v;
    };

    const auto xorVal = [](const V& a, const V& c) {

        auto v = std::make_shared<Val>();

        v->k = Val::K::Xor;
        v->a = a;
        v->b = c;

        return V(v);
    };

    const auto clobber = [&]() {

        for (const uint32_t k : { 1u, 2u, 3u, 4u, 5u, 6u, 7u, 8u, 9u, 10u, 11u, 12u, 13u, 14u, 15u, 24u, 25u, 31u }) set(r(k), nullptr);

        for (uint32_t k = 0; k < 20; k++) set(f(k), nullptr);

        set("fcc", nullptr);
    };

    const auto raw = [&](const std::string& t) { b.ops.push_back(Op{ Op::K::Raw, {}, t }); };

    const auto pushAct = [&](const Act& a) {

        Op o;

        o.k = Op::K::Action;
        o.action = a;
        b.ops.push_back(o);
    };

    const auto call = [&](uint32_t to, uint32_t pc) {

        static const std::map<uint32_t, std::string> kCalls = {
            { 0x800C7540u, "setObjectiveBoolean" }, { 0x800C759Cu, "getObjectiveBoolean" }, { 0x800C75ECu, "increaseObjectiveCount" },
            { 0x800C761Cu, "getObjectiveCount" }, { 0x800C75C0u, "setObjectiveCount" }, { 0x800C7568u, "setObjectiveBooleans" },
            { 0x800C7830u, "addBooleanCountHandleWrapper" }, { 0x800C7864u, "addTimerHandleWrapper" }, { 0x800C7884u, "setHudFlagBit40AndStoreArg" },
            { 0x800C7CF8u, "playObjectiveVoiceLine1" }, { 0x800C7D1Cu, "playObjectiveVoiceLine2" }, { 0x800C76B0u, "activateObjectiveCompleteFlag" },
            { 0x800C7738u, "setHudEnableBit4" }, { 0x800C776Cu, "setHudEnableBit8" }, { 0x800C7660u, "setObjectiveHiddenFlag" },
            { 0x800C7D98u, "triggerSoundCueByType" }, { 0x800C7390u, "dealDamagetoDatItem" }, { 0x800C76FCu, "setObjectiveTimer" },
            { 0x800C76E0u, "getObjectiveTimer" }, { 0x800C7648u, "getAndSetByteAtLevelStateTable" }, { 0x800C7D60u, "delegateToLevelStageTick" },
            { 0x800C7D7Cu, "triggerNamedAssetCue" }, { 0x800C7CECu, "setLevelObjectTrackingScalar" }, { 0x800C7978u, "spawnEffectOnNamedDatItem" },
            { 0x800C7AB0u, "initAnchoredActorTowardNamedDatItem" }, { 0x800C7D44u, "dispatchHudEffectUpdate" }, { 0x800C77B0u, "setFriendliesSaved" },
            { 0x800C78A0u, "calculateDatItemDistanceToPlayer" }, { 0x800C7B60u, "getDatItemHealth" }, { 0x800C7C28u, "getDatItemHealthPercentage" },
            { 0x800C794Cu, "getScaledPlayerCraftSpeed" }, { 0x800C7514u, "getSceneStatePtr" }, { 0x800C77A0u, "isLevelStateByteZero" },
            { 0x800C77D0u, "randMod" },
        };

        // Reads that become checks: check, takes a name, returns a float.
        static const std::map<std::string, std::tuple<std::string, bool, bool>> kGetters = {
            { "getObjectiveBoolean", { "flag", false, false } }, { "getObjectiveCount", { "counter", false, false } },
            { "getObjectiveTimer", { "timer", false, true } }, { "randMod", { "random", false, false } },
            { "calculateDatItemDistanceToPlayer", { "distance", true, true } }, { "getDatItemHealth", { "hitpoints", true, false } },
            { "getDatItemHealthPercentage", { "health", true, true } }, { "getScaledPlayerCraftSpeed", { "speed", false, true } },
            { "getSceneStatePtr", { "difficulty", false, false } }, { "isLevelStateByteZero", { "restarted", false, false } },
        };

        const auto named = kCalls.find(to);
        const std::string name = named == kCalls.end() ? "" : named->second;
        const V A[4] = { get("r4"), get("r5"), get("r6"), get("r7") };
        const auto fl = [&](const V& v) { return isNum(v) ? num(f32(toUint32(v->n))) : v; };
        const auto str = [&](const V& v) { return isNum(v) ? cstr(toUint32(v->n)) : std::nullopt; };
        const auto n = [&](const V& v) { return jsNum(v->n); };

        const auto known = [&](std::initializer_list<bool> vs, const Act& a) {

            if (std::all_of(vs.begin(), vs.end(), [](bool x) { return x; })) pushAct(a);
            else raw(name + "(\xE2\x80\xA6) at " + hex(pc));
        };

        const auto getter = kGetters.find(name);

        if (getter != kGetters.end())
        {
            const auto& [check, isNamed, isFloat] = getter->second;
            auto v = std::make_shared<Val>();
            V res;

            v->k = Val::K::Atom;
            v->atom = check;

            if (isNamed)
            {
                const auto s = str(A[0]);

                v->name = s.value_or("");
                res = s ? V(v) : nullptr;
            }
            else if (check == "speed" || check == "difficulty" || check == "restarted") res = v;
            else if (isNum(A[0]))
            {
                v->i = A[0]->n;
                res = v;
            }

            clobber();
            set(isFloat ? "f0" : "r2", res);

            return;
        }

        if (name == "addBooleanCountHandleWrapper")
        {
            Op o;

            o.k = Op::K::Watch;
            o.watch = Watch{ isNum(A[0]) ? toUint32(A[0]->n) : 0u, pc, A[1], A[2], A[3], get("s16") };
            b.ops.push_back(o);
        }
        else if (name == "addTimerHandleWrapper")
        {
            Op o;

            o.k = Op::K::Timer;
            o.fn = isNum(A[0]) ? toUint32(A[0]->n) : 0u;
            o.after = fl(A[1]);
            b.ops.push_back(o);
        }
        else if (name == "setObjectiveBoolean" && A[0] && A[0]->k == Val::K::Sum && A[0]->a->atom == "random" && isNum(A[1]))
        {
            // A flag picked at random: one draw into a variable, then the flag for each value it can take.
            const std::string pick = "random_" + hex(pc);
            const int count = (int)A[0]->a->i;

            pushAct(act("set", "set " + pick + " random(" + jsNum(A[0]->a->i) + ")", 0, pick));

            for (int k = 0; k < count; k++)
            {
                Act x;
                const double flag = A[0]->n + k;

                x.kind = "if";
                x.cond = pick + " == " + std::to_string(k);
                x.body = { act("flag", "flag " + jsNum(flag) + " " + n(A[1]), flag) };
                pushAct(x);
            }
        }
        else if (name == "setObjectiveBoolean") known({ isNum(A[0]), isNum(A[1]) }, isNum(A[0]) && isNum(A[1]) ? act("flag", "flag " + n(A[0]) + " " + n(A[1]), A[0]->n) : Act{});
        else if (name == "setObjectiveBooleans" && isNum(A[0]) && isNum(A[1]))
        {
            uint32_t a = toUint32(A[0]->n);

            for (int k = 0; byte(a) && k < 128; a++, k++) pushAct(act("flag", "flag " + std::to_string(byte(a)) + " " + n(A[1]), byte(a)));
        }
        else if (name == "increaseObjectiveCount") known({ isNum(A[0]), isNum(A[1]) }, isNum(A[0]) && isNum(A[1]) ? act("counter", "counter " + n(A[0]) + " " + n(A[1]), A[0]->n) : Act{});
        else if (name == "setObjectiveCount") known({ isNum(A[0]), isNum(A[1]) }, isNum(A[0]) && isNum(A[1]) ? act("counterSet", "counter " + n(A[0]) + " = " + n(A[1]), A[0]->n) : Act{});
        else if (name == "playObjectiveVoiceLine1") known({ isNum(A[0]) }, isNum(A[0]) ? act("voice", "voice " + n(A[0])) : Act{});
        else if (name == "playObjectiveVoiceLine2")
        {
            const V after = fl(A[1]);
            const bool ok = isNum(A[0]) && isNum(A[1]);

            known({ isNum(A[0]), isNum(A[1]) }, ok ? act("voice", "voice " + n(A[0]) + (truthy(after) ? " after " + n(after) : "")) : Act{});
        }
        else if (name == "setHudFlagBit40AndStoreArg") known({ str(A[0]).has_value() }, act("camera", "camera " + str(A[0]).value_or("")));
        else if (name == "activateObjectiveCompleteFlag") known({ isNum(A[0]) }, isNum(A[0]) ? act("objectiveDone", "complete objective " + n(A[0])) : Act{});
        else if (name == "setHudEnableBit4" || name == "setHudEnableBit8") pushAct(act(name == "setHudEnableBit4" ? "fail" : "win", name == "setHudEnableBit4" ? "fail" : "win"));
        else if (name == "setObjectiveHiddenFlag")
        {
            const bool ok = isNum(A[0]) && isNum(A[1]);

            known({ isNum(A[0]), isNum(A[1]) }, ok ? act("objectiveHide", std::string(truthy(A[0]) ? "hide" : "show") + " objective " + n(A[1])) : Act{});
        }
        else if (name == "triggerSoundCueByType") known({ isNum(A[0]) }, isNum(A[0]) ? act("sound", "sound " + n(A[0])) : Act{});
        else if (name == "dealDamagetoDatItem") known({ str(A[0]).has_value(), isNum(A[1]) }, isNum(A[1]) ? act("damage", "damage " + str(A[0]).value_or("") + " " + n(A[1])) : Act{});
        else if (name == "setObjectiveTimer")
        {
            const bool ok = isNum(A[0]) && isNum(A[1]);

            known({ isNum(A[0]), isNum(A[1]) }, ok ? act("timer", "timer " + n(A[0]) + " " + n(fl(A[1]))) : Act{});
        }
        else if (name == "getAndSetByteAtLevelStateTable") known({ isNum(A[0]), isNum(A[1]) }, isNum(A[0]) && isNum(A[1]) ? act("songVariable", "song variable " + n(A[0]) + " " + n(A[1])) : Act{});
        else if (name == "delegateToLevelStageTick" || name == "triggerNamedAssetCue")
        {
            const std::string kind = name == "delegateToLevelStageTick" ? "state" : "ambient";

            const bool byVar = kind == "state" && isAtom(A[1]) && A[1]->atom == "var";
            const bool ok = isNum(A[1]) || byVar;

            known({ str(A[0]).has_value(), ok }, ok ? act("song", "song " + kind + " " + str(A[0]).value_or("") + " " + (byVar ? A[1]->name : n(A[1]))) : Act{});
        }
        else if (name == "setLevelObjectTrackingScalar")
        {
            const V s = get("f12");

            known({ isNum(s) }, isNum(s) ? act("tracking", "tracking " + n(s)) : Act{});
        }
        else if (name == "spawnEffectOnNamedDatItem")
        {
            const bool ok = isNum(A[1]) && isNum(A[2]) && isNum(A[3]);

            known({ str(A[0]).has_value(), isNum(A[1]), isNum(A[2]), isNum(A[3]) },
                ok ? act("effect", "effect " + str(A[0]).value_or("") + " " + n(fl(A[1])) + " " + n(A[2]) + " " + n(fl(A[3]))) : Act{});
        }
        else if (name == "initAnchoredActorTowardNamedDatItem")
        {
            known({ str(A[0]).has_value(), str(A[1]).has_value() }, act("send", "send " + str(A[0]).value_or("") + " to " + str(A[1]).value_or("")));
        }
        else if (name == "dispatchHudEffectUpdate") pushAct(act("stopVoices", "stop voices"));
        else if (name == "setFriendliesSaved") b.ops.push_back(Op{ Op::K::Score });
        else if (to >= 0x80100000u && to < kTable)
        {
            Op o;

            if (isAtom(get("f12")) && get("f12")->atom == "frametime") frameFns_.insert(to);

            o.k = Op::K::Call;
            o.fn = to;
            b.ops.push_back(o);
        }
        else raw((name.empty() ? "call " + hex(to) : name) + "(\xE2\x80\xA6)");

        clobber();
    };

    const auto one = [&](uint32_t i, uint32_t pc) {

        (void)pc;

        const uint32_t op = i >> 26;
        const uint32_t rs = (i >> 21) & 31;
        const uint32_t rt = (i >> 16) & 31;
        const uint32_t rd = (i >> 11) & 31;
        const uint32_t sa = (i >> 6) & 31;
        const uint32_t fn6 = i & 63;
        const int32_t imm = (int16_t)(i & 0xFFFF);
        const uint32_t uimm = i & 0xFFFF;
        const V a = get(r(rs));
        const V c = get(r(rt));

        if (i == 0) return;

        if (op == 9 || op == 8)
        {
            if (isNum(a)) return set(r(rt), num(toInt32(a->n + imm)));

            if (imm == 0) return set(r(rt), a);

            if (isAtom(a) && (a->atom == "var" || a->atom == "random"))
            {
                auto s = std::make_shared<Val>();

                s->k = Val::K::Sum;
                s->a = a;
                s->n = imm;

                return set(r(rt), s);
            }

            return set(r(rt), bin(a, "+", num(imm)));
        }

        if (op == 0x0F) return set(r(rt), num((int32_t)(uimm << 16)));

        if (op == 0x0D) return set(r(rt), isNum(a) ? num(toInt32(a->n) | (int32_t)uimm) : uimm == 0 ? a : bin(a, "|", num(uimm)));

        if (op == 0x0C) return set(r(rt), isNum(a) ? num(toInt32(a->n) & (int32_t)uimm) : (uimm == 0xFF || uimm == 0xFFFF) ? a : bin(a, "&", num(uimm)));

        if (op == 0x0E) return set(r(rt), isNum(a) ? num(toInt32(a->n) ^ (int32_t)uimm) : !a ? nullptr : xorVal(a, num(uimm)));

        if (op == 0x0A || op == 0x0B)
        {
            if (op == 0x0B && imm == 1 && a)
            {
                if (a->k == Val::K::Cmp)
                {
                    auto v = std::make_shared<Val>(*a);

                    v->cmp = negLeaf(a->cmp);

                    return set(r(rt), v);
                }

                return set(r(rt), a->k == Val::K::Xor ? cmpVal(a->a, "==", a->b) : cmpVal(a, "==", num(0)));
            }

            return set(r(rt), cmpVal(a, "<", num(imm)));
        }

        if (op == 0)
        {
            if (fn6 == 0x21 || fn6 == 0x25 || fn6 == 0x20)
            {
                if (rt == 0 || rs == 0) return set(r(rd), rt == 0 ? a : c);

                if (isNum(a) && isNum(c)) return set(r(rd), num(fn6 == 0x25 ? (toInt32(a->n) | toInt32(c->n)) : toInt32(a->n + c->n)));

                if (fn6 == 0x25) return set(r(rd), bin(a, "|", c));

                const V s = sumOf(a, c, 1);

                return set(r(rd), s ? s : bin(a, "+", c));
            }

            if (fn6 == 0x23 || fn6 == 0x22)
            {
                if (isNum(a) && isNum(c)) return set(r(rd), num(toInt32(a->n - c->n)));

                const V s = sumOf(a, c, -1);

                return set(r(rd), s ? s : bin(a, "-", c));
            }

            if (fn6 == 0x26) return set(r(rd), !a || !c ? nullptr : xorVal(a, c));

            if (fn6 == 0x24) return set(r(rd), bin(a, "&", c));

            if (fn6 == 0x2A || fn6 == 0x2B)
            {
                if (fn6 == 0x2B && rs == 0 && c) return set(r(rd), c->k == Val::K::Cmp ? c : c->k == Val::K::Xor ? cmpVal(c->a, "!=", c->b) : cmpVal(c, "!=", num(0)));

                return set(r(rd), cmpVal(a, "<", c));
            }

            // A shift left then an arithmetic shift right by the same amount is a cast to a narrower signed type, which leaves a game value as it is.
            if (fn6 == 0 && isAtom(c))
            {
                auto s = std::make_shared<Val>();

                s->k = Val::K::Shl;
                s->a = c;
                s->n = sa;

                return set(r(rd), s);
            }

            if (fn6 == 3 && c && c->k == Val::K::Shl && c->n == sa) return set(r(rd), c->a);

            if (fn6 == 0 || fn6 == 2 || fn6 == 3)
            {
                if (!isNum(c)) return set(r(rd), bin(c, fn6 == 0 ? "<<" : ">>", num(sa)));

                return set(r(rd), num(fn6 == 0 ? (double)(int32_t)((uint32_t)toInt32(c->n) << sa) : fn6 == 2 ? (double)(toUint32(c->n) >> sa) : (double)(toInt32(c->n) >> sa)));
            }

            if (fn6 == 9)
            {
                raw("indirect call");
                clobber();

                return;
            }

            if (fn6 == 8) return;
        }

        // Loads: stack slots by offset, script variables by address, floats and doubles from rodata.
        if (op == 0x20 || op == 0x21 || op == 0x23 || op == 0x24 || op == 0x25 || op == 0x31 || op == 0x35)
        {
            const std::string dst = op == 0x31 || op == 0x35 ? f(rt) : r(rt);

            if (rs == 29) return set(dst, get("s" + std::to_string(imm)));

            const V base = get(r(rs));

            if (!isNum(base)) return set(dst, nullptr);

            const uint32_t at = toUint32(base->n + imm);

            if ((op == 0x31 || op == 0x35) && at < kTable) return set(dst, num(op == 0x35 ? f64(at) : f32(word(at))));

            if (op == 0x23 && at >= 0x800A5130u && at < kTable) return set(dst, num((int32_t)word(at)));

            return set(dst, varAt(at, op == 0x20 || op == 0x24 ? 1 : op == 0x21 || op == 0x25 ? 2 : 4));
        }

        if (op == 0x28 || op == 0x29 || op == 0x2B || op == 0x39)
        {
            const V v = op == 0x39 ? get(f(rt)) : c;

            if (rs == 29) return set("s" + std::to_string(imm), v);

            const V base = get(r(rs));
            const V target = isNum(base) ? varAt(toUint32(base->n + imm), op == 0x28 ? 1 : op == 0x29 ? 2 : 4) : nullptr;

            if (!target) return raw("store to an unknown address");

            if (v && v->k == Val::K::Sum && v->a->name == target->name) return pushAct(act("add", "add " + target->name + " " + jsNum(v->n), 0, target->name));

            if (v && v->k == Val::K::Countdown && v->a->name == target->name) return pushAct(act("countDown", "count_down " + target->name, 0, target->name));

            if (isNum(v) || (isAtom(v) && (v->atom == "flag" || v->atom == "counter" || v->atom == "var")))
            {
                return pushAct(act("set", "set " + target->name + " " + (isNum(v) ? jsNum(v->n) : atomText(v).value_or("")), 0, target->name));
            }

            const std::string what = atomText(v) ? *atomText(v) : (v && v->k == Val::K::Cmp) ? "a test" : (v && v->k == Val::K::Xor) ? "an xor" : "an unknown value";

            return raw("set " + target->name + " to " + what + " at " + hex(b.at));
        }

        if (op == 0x11)
        {
            const std::string fs = f(rd);
            const std::string ft = f(rt);
            const std::string fd = f(sa);

            if (rs == 4) return set(fs, isNum(c) ? num(f32(toUint32(c->n))) : c);

            // mfc1: a GPR holds the float's bit pattern, which a call taking a float in a GPR reads back.
            if (rs == 0)
            {
                const V x = get(fs);

                if (!isNum(x)) return set(r(rt), x);

                const float fv = (float)x->n;
                int32_t bits;

                std::memcpy(&bits, &fv, 4);

                return set(r(rt), num(bits));
            }

            if (rs == 0x10 || rs == 0x11 || rs == 0x14)
            {
                const V x = get(fs);
                const V y = get(ft);

                if (fn6 == 1 && isAtom(x) && x->atom == "var" && isAtom(y) && y->atom == "frametime")
                {
                    auto d = std::make_shared<Val>();

                    d->k = Val::K::Countdown;
                    d->a = x;

                    return set(fd, d);
                }

                if (fn6 <= 3)
                {
                    static const char* const kOps[] = { "+", "-", "*", "/" };

                    if (isNum(x) && isNum(y)) return set(fd, num(fn6 == 0 ? x->n + y->n : fn6 == 1 ? x->n - y->n : fn6 == 2 ? x->n * y->n : x->n / y->n));

                    return set(fd, bin(x, kOps[fn6], y));
                }

                if (fn6 == 6 || fn6 == 0x20 || fn6 == 0x21 || fn6 == 0x24 || fn6 == 0x0D || fn6 == 5) return set(fd, x);

                if (fn6 == 7) return set(fd, isNum(x) ? num(-x->n) : nullptr);

                if (fn6 >= 0x30)
                {
                    const uint32_t k = fn6 & 7;
                    const char* o = (k == 2 || k == 3) ? "==" : (k == 4 || k == 5) ? "<" : (k == 6 || k == 7) ? "<=" : nullptr;

                    // A countdown is stored back to its variable before the branch reads the test (in its delay slot), so the test reads the variable.
                    const auto stored = [](const V& v) { return v && v->k == Val::K::Countdown ? v->a : v; };

                    return set("fcc", o ? cmpVal(stored(x), o, stored(y)) : nullptr);
                }
            }
        }

        if (rt) set(r(rt), nullptr);
    };

    for (uint32_t pc = b.at; pc < b.to; pc += 4)
    {
        const uint32_t i = word(pc);
        const uint32_t op = i >> 26;
        const uint32_t rs = (i >> 21) & 31;
        const uint32_t rt = (i >> 16) & 31;
        const bool likely = (op >= 0x14 && op <= 0x17) || (op == 1 && (rt & 2)) || (op == 0x11 && rs == 8 && (rt & 2));

        if (op == 3)
        {
            one(word(pc + 4), pc + 4);
            call(0x80000000u | ((i & 0x03FFFFFFu) << 2), pc);
            pc += 4;
            continue;
        }

        if (op == 2)
        {
            one(word(pc + 4), pc + 4);
            b.succ.push_back(Edge{ 0x80000000u | ((i & 0x03FFFFFFu) << 2) });
            b.end = "jump";

            return;
        }

        if (i == 0x03E00008u)
        {
            one(word(pc + 4), pc + 4);
            b.end = "ret";

            return;
        }

        if (isBranch(i))
        {
            const uint32_t to = pc + 4 + (uint32_t)((int32_t)(int16_t)(i & 0xFFFF) << 2);
            const V a = rs ? (st.count(r(rs)) ? st.at(r(rs)) : nullptr) : num(0);
            const V c = rt ? (st.count(r(rt)) ? st.at(r(rt)) : nullptr) : num(0);
            const uint32_t base = op & 3;
            std::shared_ptr<const Leaf> t;
            int known = -1;

            if (op == 0x11)
            {
                const V fcc = st.count("fcc") ? st.at("fcc") : nullptr;

                if (fcc && fcc->k == Val::K::Cmp) t = (rt & 1) ? fcc->cmp : negLeaf(fcc->cmp);
            }
            else if (op == 1)
            {
                if (a) t = std::make_shared<Leaf>(Leaf{ a, (rt & 1) ? ">=" : "<", num(0) });
            }
            else if (base == 0 || base == 1)
            {
                const bool eq = base == 0;

                if (isNum(a) && isNum(c)) known = (a->n == c->n) == eq;
                else if (a && c)
                {
                    const bool cZero = isNum(c) && c->n == 0;
                    const bool aZero = isNum(a) && a->n == 0;
                    const V x = cZero ? a : aZero ? c : a;
                    const V y = cZero ? c : aZero ? a : c;
                    const bool yZero = isNum(y) && y->n == 0;

                    if (yZero && x->k == Val::K::Cmp) t = eq ? negLeaf(x->cmp) : x->cmp;
                    else if (yZero && x->k == Val::K::Xor) t = std::make_shared<Leaf>(Leaf{ x->a, eq ? "==" : "!=", x->b });
                    else t = std::make_shared<Leaf>(Leaf{ x, eq ? "==" : "!=", y });
                }
            }
            else if (a) t = std::make_shared<Leaf>(Leaf{ a, base == 2 ? "<=" : ">", num(0) });

            // A likely branch runs its delay slot only when taken: the taken edge leaves with its own state.
            if (!likely) one(word(pc + 4), pc + 4);
            else
            {
                const size_t before = b.ops.size();

                b.taken = st;
                b.hasTaken = true;
                cur = &b.taken;
                one(word(pc + 4), pc + 4);
                cur = &st;
                b.takenOps.assign(b.ops.begin() + (std::ptrdiff_t)before, b.ops.end());
                b.ops.resize(before);
            }

            // Past an equality test with a constant, a register holding the tested value holds that constant on the edge where it held.
            const V held = isAtom(a) && isNum(c) ? a : isAtom(c) && isNum(a) ? c : nullptr;
            const V value = held == a ? c : a;

            if (held && t && (base == 0 || base == 1) && op != 1)
            {
                const auto pin = [&](State& s) {

                    const std::string k0 = key(held);

                    for (auto& [k, v] : s)
                    {
                        if (key(v) == k0) v = value;
                    }
                };

                if (!b.hasTaken)
                {
                    b.taken = st;
                    b.hasTaken = true;
                }

                pin(base == 0 ? b.taken : st);
            }

            if (known == 1) b.succ.push_back(Edge{ to });
            else if (known == 0) b.succ.push_back(Edge{ pc + 8 });
            else
            {
                b.succ.push_back(Edge{ to, true, t });
                b.succ.push_back(Edge{ pc + 8, true, t ? negLeaf(t) : nullptr });
            }

            b.end = b.succ.size() == 2 ? "branch" : "jump";

            return;
        }

        one(i, pc);
    }

    if (b.to < fn.end) b.succ.push_back(Edge{ b.to });
}

inline Fn& Reader::decode(uint32_t start)
{

    const auto found = decoded_.find(start);

    if (found != decoded_.end()) return *found->second;

    std::set<uint32_t> leaders = { start };
    uint32_t end = start;

    for (uint32_t pc = start, reach = start; pc < start + 0x8000; pc += 4)
    {
        const uint32_t i = word(pc);

        if (isBranch(i) || i >> 26 == 2)
        {
            const uint32_t to = i >> 26 == 2 ? 0x80000000u | ((i & 0x03FFFFFFu) << 2) : pc + 4 + (uint32_t)((int32_t)(int16_t)(i & 0xFFFF) << 2);

            leaders.insert(to);
            leaders.insert(pc + 8);
            reach = std::max(reach, to);

        }

        if (i == 0x03E00008u && pc >= reach)
        {
            end = pc + 8;
            break;
        }
    }

    auto fnp = std::make_unique<Fn>();
    Fn& fn = *fnp;

    fn.start = start;
    fn.end = end;

    std::vector<uint32_t> starts;

    for (const uint32_t a : leaders)
    {
        if (a >= start && a < end) starts.push_back(a);
    }

    for (size_t k = 0; k < starts.size(); k++)
    {
        auto b = std::make_unique<Block>();

        b->at = starts[k];
        b->to = k + 1 < starts.size() ? starts[k + 1] : end;
        b->idx = (double)k;
        fn.byAt[b->at] = b.get();
        fn.blocks.push_back(std::move(b));
    }

    // Where a block can go, from its last branch, jump or return.
    const auto exitsOf = [&](const Block& b) {

        for (uint32_t pc = b.at; pc < b.to; pc += 4)
        {
            const uint32_t i = word(pc);

            if (i >> 26 == 2) return std::vector<uint32_t>{ 0x80000000u | ((i & 0x03FFFFFFu) << 2) };

            if (i == 0x03E00008u) return std::vector<uint32_t>{};

            if (isBranch(i)) return std::vector<uint32_t>{ pc + 4 + (uint32_t)((int32_t)(int16_t)(i & 0xFFFF) << 2), pc + 8 };
        }

        return b.to < end ? std::vector<uint32_t>{ b.to } : std::vector<uint32_t>{};
    };

    // Blocks in reverse postorder from the entry: a tail the compiler shared by jumping back to it is a join like any other, and only an edge
    // back to a block still being walked is a loop.
    std::vector<Block*> order;
    std::set<Block*> seen;

    const std::function<void(Block*)> visit = [&](Block* b) {

        seen.insert(b);

        for (const uint32_t a : exitsOf(*b))
        {
            const auto t = fn.byAt.find(a);

            if (t != fn.byAt.end() && !seen.count(t->second)) visit(t->second);
        }

        order.push_back(b);
    };

    visit(fn.blocks[0].get());
    std::reverse(order.begin(), order.end());

    for (const auto& b : fn.blocks)
    {
        if (!seen.count(b.get())) order.push_back(b.get());
    }

    for (size_t k = 0; k < order.size(); k++) order[k]->idx = (double)k;

    std::sort(fn.blocks.begin(), fn.blocks.end(), [](const auto& p, const auto& q) { return p->idx < q->idx; });

    decoded_[start] = std::move(fnp);

    std::map<const Block*, Block*> idom;
    std::map<const Block*, State> endState;

    // A likely branch whose delay slot does something gets a block of its own on the taken edge.
    const auto virtualize = [&](Block* x) -> Block* {

        if (x->takenOps.empty()) return nullptr;

        Edge& e = x->succ[0];
        auto v = std::make_unique<Block>();

        v->at = x->at;
        v->to = x->to;
        v->idx = x->idx + 0.5;
        v->ops = x->takenOps;
        v->succ.push_back(Edge{ e.to });
        v->end = "jump";
        e.node = v.get();
        idom[v.get()] = x;
        endState[v.get()] = x->taken;
        x->hasTaken = false;
        x->taken.clear();

        Block* out = v.get();

        fn.clones.push_back(std::move(v));

        return out;
    };

    for (size_t bi = 0; bi < fn.blocks.size(); bi++)
    {
        Block* b = fn.blocks[bi].get();
        Block* d = nullptr;

        if (!b->preds.empty())
        {
            d = b->preds[0];

            for (size_t k = 1; k < b->preds.size(); k++)
            {
                Block* x = b->preds[k];
                Block* y = d;

                while (x != y && x && y)
                {
                    if (x->idx > y->idx) x = idom[x];
                    else y = idom[y];
                }

                d = x;
            }
        }
        else if (b->idx != 0)
        {
            b->dead = true;
            continue;
        }

        idom[b] = d;

        // At a join only values every predecessor agrees on are known.
        const auto edgeState = [&](Block* p) -> State& { return p->hasTaken && !p->succ.empty() && p->succ[0].to == b->at ? p->taken : endState[p]; };

        State st;

        if (!d)
        {
            st["r0"] = num(0);

            if (frameFns_.count(start))
            {
                auto t = std::make_shared<Val>();

                t->k = Val::K::Atom;
                t->atom = "frametime";
                st["f12"] = t;
            }
        }
        else
        {
            const State& first = edgeState(b->preds[0]);

            for (const auto& [k, v] : first)
            {
                const std::string kv = key(v);
                bool all = true;

                for (Block* p : b->preds)
                {
                    const State& e = edgeState(p);
                    const auto it = e.find(k);

                    if (it == e.end() || key(it->second) != kv) all = false;
                }

                if (all) st[k] = v;
            }
        }

        exec(fn, *b, st);

        // A block that loops to itself on a test it can work out (a count over constants) runs again, its ops repeated, until the test ends it.
        for (int n = 0; n < 256 && b->succ.size() == 1 && b->succ[0].to == b->at; n++)
        {
            b->succ.clear();
            exec(fn, *b, st);
        }

        // Any other edge back to a block already walked is a loop: it is cut, so its writes are still found (its rules text is one raw line).
        const auto back = [&](const Edge& e) {

            const auto t = fn.byAt.find(e.to);

            return t != fn.byAt.end() && t->second->idx <= b->idx;
        };

        if (std::any_of(b->succ.begin(), b->succ.end(), back))
        {
            std::vector<Edge> fwd;

            for (const auto& e : b->succ)
            {
                if (!back(e)) fwd.push_back(Edge{ e.to });
            }

            fn.loop = true;
            b->succ = fwd;
            b->end = fwd.empty() ? "ret" : "jump";
        }

        endState[b] = st;

        // A join that leaves a call or a test unreadable is copied per incoming path.
        const bool rawOp = std::any_of(b->ops.begin(), b->ops.end(), [](const Op& o) { return o.k == Op::K::Raw || (o.k == Op::K::Timer && !isNum(o.after)); });
        const bool nullTest = std::any_of(b->succ.begin(), b->succ.end(), [](const Edge& e) { return e.tested && !e.test; });
        const bool unreadable = b->preds.size() > 1 && (rawOp || nullTest);
        std::vector<Block*> parts;

        if (!unreadable) parts.push_back(b);
        else
        {
            for (Block* p : b->preds)
            {
                auto c = std::make_unique<Block>();

                c->at = b->at;
                c->to = b->to;
                c->idx = b->idx;
                c->preds.push_back(p);

                State own = edgeState(p);

                exec(fn, *c, own);
                idom[c.get()] = p;
                endState[c.get()] = own;

                for (auto& e : p->succ)
                {
                    if (node(fn, e) == b) e.node = c.get();
                }

                parts.push_back(c.get());
                fn.clones.push_back(std::move(c));
            }

            b->dead = true;
        }

        std::vector<Block*> withVirtual;

        for (Block* y : parts)
        {
            withVirtual.push_back(y);

            if (Block* v = virtualize(y)) withVirtual.push_back(v);
        }

        for (Block* x : withVirtual)
        {
            for (const auto& e : x->succ)
            {
                Block* t = node(fn, e);

                if (t && t->idx > x->idx && std::find(t->preds.begin(), t->preds.end(), x) == t->preds.end()) t->preds.push_back(x);
            }
        }
    }

    // The epilogue: blocks with no ops from which only a return is reachable. Reaching it is returning.
    std::vector<Block*> all;

    for (auto& b : fn.blocks) all.push_back(b.get());

    for (auto& b : fn.clones) all.push_back(b.get());

    std::stable_sort(all.begin(), all.end(), [](const Block* p, const Block* q) { return p->idx > q->idx; });

    for (Block* b : all)
    {
        if (b->dead || !b->ops.empty()) continue;

        const bool toExit = !b->succ.empty() && std::all_of(b->succ.begin(), b->succ.end(), [&](const Edge& e) { return fn.exit.count(node(fn, e)) != 0; });

        if (b->end == "ret" || toExit) fn.exit.insert(b);
    }

    return fn;
}

// Immediate post-dominator (the nearest block every path from b passes through), with the epilogue as the exit (null).
inline Block* Reader::ipdom(Fn& fn, Block* b)
{

    std::function<const std::vector<Block*>&(Block*)> pdoms = [&](Block* x) -> const std::vector<Block*>& {

        static const std::vector<Block*> kNone;

        if (!x || fn.exit.count(x)) return kNone;

        const auto it = fn.pd.find(x);

        if (it != fn.pd.end()) return it->second;

        std::vector<std::vector<Block*>> outs;

        for (const auto& e : x->succ)
        {
            Block* y = node(fn, e);
            std::vector<Block*> s;

            if (y && !fn.exit.count(y))
            {
                s.push_back(y);

                for (Block* z : pdoms(y))
                {
                    if (std::find(s.begin(), s.end(), z) == s.end()) s.push_back(z);
                }
            }

            outs.push_back(s);
        }

        std::vector<Block*> acc;

        if (!outs.empty())
        {
            acc = outs[0];

            for (size_t k = 1; k < outs.size(); k++)
            {
                std::vector<Block*> keep;

                for (Block* v : acc)
                {
                    if (std::find(outs[k].begin(), outs[k].end(), v) != outs[k].end()) keep.push_back(v);
                }

                acc = keep;
            }
        }

        return fn.pd[x] = acc;
    };

    std::vector<Block*> list = pdoms(b);

    std::stable_sort(list.begin(), list.end(), [](const Block* p, const Block* q) { return p->idx < q->idx; });

    return list.empty() ? nullptr : list[0];
}

inline std::vector<Act> Reader::body(uint32_t fnAt, Ctx ctx)
{

    Fn& fn = decode(fnAt);

    if (fn.loop)
    {
        seq(fn, fn.blocks[0].get(), nullptr, ctx, true);

        Act a;

        a.kind = "raw";
        a.line = "loop in function " + hex(fnAt);

        return { a };
    }

    return seq(fn, fn.blocks[0].get(), nullptr, ctx, true);
}

inline std::string Reader::runRule(uint32_t fnAt, Ctx ctx)
{

    const std::string k = id(fnAt);

    if (!runRules_.count(k))
    {
        auto r = std::make_shared<Rule>(Rule{ "run", "", 0, 0, k, k, {} });

        runRules_[k] = r;
        r->actions = body(fnAt, Ctx{ false, true, false, ctx.depth + 1 });
        rules_.push_back(r);
    }
    else if (ctx.depth < 8 && ctx.record) body(fnAt, Ctx{ false, false, false, ctx.depth + 1 });

    return k;
}

inline std::string Reader::watchRule(const Watch& w, Ctx ctx, bool armedFromStart)
{

    const std::string k = id(w.site);
    Rule r{ "true", "", 0, 0, k, "", {} };
    const auto text = [](const V& v) { return isNum(v) ? jsNum(v->n) : v ? atomText(v).value_or("[object Object]") : "undefined"; };

    if (truthy(w.flag) && !truthy(w.counter) && isNum(w.value) && w.value->n == 1)
    {
        r.when = "flagIs";
        r.value = w.flag->n;
    }
    else if (truthy(w.counter) && !truthy(w.flag) && isNum(w.atLeast))
    {
        r.when = "counterAtLeast";
        r.value = w.counter->n;
        r.count = w.atLeast->n;
    }
    else
    {
        std::vector<std::string> parts;

        if (truthy(w.flag)) parts.push_back("flag(" + text(w.flag) + ") == " + text(w.value));

        if (truthy(w.counter)) parts.push_back("counter(" + text(w.counter) + ") >= " + text(w.atLeast));

        for (size_t i = 0; i < parts.size(); i++) r.cond += (i ? " and " : "") + parts[i];
    }

    const std::string armed = armedFromStart ? "" : "armed_" + hex(w.site);

    if (!watchRules_.count(k))
    {
        auto rp = std::make_shared<Rule>(r);

        if (!armed.empty()) rp->cond = rp->when == "true" ? rp->cond + " and " + armed : armed;

        watchRules_[k] = rp;
        rp->actions = body(w.fn, Ctx{ false, true, false, ctx.depth + 1 });
        rules_.push_back(rp);
    }
    else if (ctx.depth < 8 && ctx.record) body(w.fn, Ctx{ false, false, false, ctx.depth + 1 });

    return armed;
}

inline std::vector<Act> Reader::ops(Fn& fn, Block* b, Ctx ctx, bool top)
{

    (void)fn;

    std::vector<Act> out;

    const auto rawAct = [](const std::string& t) {

        Act a;

        a.kind = "raw";
        a.line = t;

        return a;
    };

    for (const auto& o : b->ops)
    {
        if (o.k == Op::K::Action) out.push_back(o.action);
        else if (o.k == Op::K::Raw) out.push_back(rawAct(o.raw));
        else if (o.k == Op::K::Watch)
        {
            const bool okFlag = isNum(o.watch.flag) || !o.watch.flag;
            const bool okCounter = isNum(o.watch.counter) || !o.watch.counter;

            if (!okFlag || !okCounter) out.push_back(rawAct("a watch with unknown arguments"));
            else
            {
                const std::string armed = watchRule(o.watch, ctx, ctx.init && top);

                if (!armed.empty()) out.push_back(act("set", "set " + armed + " 1", 0, armed));
            }
        }
        else if (o.k == Op::K::Timer)
        {
            if (isNum(o.after)) out.push_back(act("run", "run " + runRule(o.fn, ctx) + " after " + jsNum(o.after->n)));
            else out.push_back(rawAct("a timer with an unknown delay"));
        }
        else if (o.k == Op::K::Call)
        {
            // A call with no early return is inlined; one that returns early becomes a named rule it runs.
            std::function<bool(const std::vector<Act>&)> stops = [&](const std::vector<Act>& l) {

                return std::any_of(l.begin(), l.end(), [&](const Act& a) { return a.kind == "stop" || (a.kind == "if" && stops(a.body)); });
            };

            bool inline_ = false;

            if (ctx.depth < 8)
            {
                Ctx probe = ctx;

                probe.depth++;
                probe.record = false;
                inline_ = !stops(body(o.fn, probe));
            }

            if (inline_)
            {
                Ctx inner = ctx;

                inner.depth++;

                const auto got = body(o.fn, inner);

                out.insert(out.end(), got.begin(), got.end());
            }
            else out.push_back(act("run", "run " + runRule(o.fn, ctx)));
        }
    }

    return out;
}

inline std::vector<Act> Reader::seq(Fn& fn, Block* b, Block* stop, Ctx ctx, bool tail, int depth)
{

    std::vector<Act> out;
    const bool top = depth == 0 && !ctx.guarded;

    const auto rawAct = [](const std::string& t) {

        Act a;

        a.kind = "raw";
        a.line = t;

        return a;
    };

    const auto exits = [&](Block* x) { return !x || fn.exit.count(x); };

    while (b && b != stop && !fn.exit.count(b))
    {
        const auto got = ops(fn, b, ctx, top);

        out.insert(out.end(), got.begin(), got.end());

        if (b->end != "branch")
        {
            b = b->end == "ret" || b->succ.empty() ? nullptr : node(fn, b->succ[0]);
            continue;
        }

        struct Arm {
            Block* to;
            C cond;
        };

        std::vector<Arm> arms;

        for (const auto& e : b->succ) arms.push_back(Arm{ node(fn, e), e.test ? leafCond(e.test) : nullptr });

        if (arms.size() < 2 || !arms[0].cond || !arms[1].cond)
        {
            out.push_back(rawAct("a test this cannot read at " + hex(b->at)));
            b = arms.size() > 1 ? arms[1].to : nullptr;
            continue;
        }

        // A test-only block that leads to the other arm folds into an and / or.
        for (bool merged = true; merged;)
        {
            merged = false;

            for (int k = 0; k < 2; k++)
            {
                Block* x = arms[k].to;
                const Arm o = arms[1 - k];

                if (!x || !x->ops.empty() || x->end != "branch" || fn.exit.count(x)) continue;

                if (!std::all_of(x->succ.begin(), x->succ.end(), [](const Edge& e) { return e.test != nullptr; })) continue;

                std::vector<Arm> xs;

                for (const auto& e : x->succ) xs.push_back(Arm{ node(fn, e), leafCond(e.test) });

                const auto toO = std::find_if(xs.begin(), xs.end(), [&](const Arm& e) { return e.to == o.to; });
                const auto other = std::find_if(xs.begin(), xs.end(), [&](const Arm& e) { return e.to != o.to; });

                if (toO == xs.end() || other == xs.end()) continue;

                arms = { Arm{ other->to, join(true, arms[k].cond, other->cond) }, Arm{ o.to, join(false, o.cond, join(true, arms[k].cond, toO->cond)) } };
                merged = true;
                break;
            }
        }

        Block* jn = ipdom(fn, b);
        std::vector<Arm> live;

        for (const auto& a : arms)
        {
            if (a.to != jn && !(a.to == nullptr && jn == nullptr) && !(a.to && fn.exit.count(a.to) && jn == nullptr)) live.push_back(a);
        }

        if (depth >= 15)
        {
            out.push_back(rawAct("tests nested deeper than 16 at " + hex(b->at)));
            b = jn;
            continue;
        }

        const auto arm = [&](const Arm& a, bool last) {

            std::vector<Act> inner = exits(a.to) ? std::vector<Act>{} : seq(fn, a.to, jn, ctx, last, depth + 1);

            if (jn == nullptr && !last) inner.push_back(act("stop", "stop"));

            const auto cond = condText(a.cond);

            if (!cond)
            {
                inner.insert(inner.begin(), rawAct("a test this cannot write at " + hex(b->at)));

                return inner;
            }

            if (inner.empty()) return inner;

            Act x;

            x.kind = "if";
            x.cond = *cond;
            x.body = inner;

            return std::vector<Act>{ x };
        };

        if (live.size() == 1)
        {
            const auto got2 = arm(live[0], jn == nullptr ? tail : false);

            out.insert(out.end(), got2.begin(), got2.end());
        }
        else if (live.size() == 2 && jn == nullptr)
        {
            // Both arms run to the end: the first in the code is guarded and ends in stop, the other runs after it unguarded.
            std::vector<Arm> sorted = live;

            std::stable_sort(sorted.begin(), sorted.end(), [](const Arm& p, const Arm& q) { return p.to->idx < q.to->idx; });

            const auto first = arm(sorted[0], false);

            out.insert(out.end(), first.begin(), first.end());

            Ctx guarded = ctx;

            guarded.guarded = true;

            const auto rest = seq(fn, sorted[1].to, nullptr, guarded, tail, depth);

            out.insert(out.end(), rest.begin(), rest.end());
            b = nullptr;
            continue;
        }
        else if (live.size() == 2)
        {
            // An if / else: the arm that writes nothing the test reads goes first, so the second test sees the same values.
            const auto written = [&](const Arm& a) {

                Ctx quiet = ctx;

                quiet.record = false;

                std::set<std::string> w;
                std::function<void(const std::vector<Act>&)> flat = [&](const std::vector<Act>& l) {

                    for (const auto& x : l)
                    {
                        if (x.kind == "if") flat(x.body);
                        else if (x.kind == "flag") w.insert("flag(" + jsNum(x.n) + ")");
                        else if (x.kind == "counter" || x.kind == "counterSet") w.insert("counter(" + jsNum(x.n) + ")");
                        else if (x.kind == "set" || x.kind == "add" || x.kind == "countDown") w.insert(x.var);
                        else w.insert("");
                    }
                };

                flat(seq(fn, a.to, jn, quiet, false, depth + 1));

                return w;
            };

            std::function<void(const C&, std::vector<std::string>&)> testReads = [&](const C& c, std::vector<std::string>& outR) {

                if (c->leaf)
                {
                    outR.push_back(atomText(c->leaf->l).value_or("\x01null"));
                    outR.push_back(atomText(c->leaf->r).value_or("\x01null"));

                    return;
                }

                for (const auto& p : c->parts) testReads(p, outR);
            };

            const auto clash = [&](const Arm& a, const C& c) {

                std::vector<std::string> rd;

                testReads(c, rd);

                const auto w = written(a);

                return std::any_of(rd.begin(), rd.end(), [&](const std::string& t) { return w.count(t) != 0; });
            };

            std::vector<Arm> order = live;

            if (clash(live[0], live[1].cond)) order = { live[1], live[0] };

            if (clash(order[0], order[1].cond)) out.push_back(rawAct("an if / else whose first arm changes its own test at " + hex(b->at)));

            for (const auto& a : order)
            {
                const auto got3 = arm(a, false);

                out.insert(out.end(), got3.begin(), got3.end());
            }
        }

        b = jn;
    }

    if ((!b || fn.exit.count(b)) && stop != nullptr && !tail) out.push_back(act("stop", "stop"));

    return out;
}

}

// The level's stock mission rules as rules.txt text, or "" for a ROM other than US v1.0. ids: "as stock_<id>" on each header.
inline std::string text(std::span<const uint8_t> rom, int level, bool ids = true)
{
    return detail::Reader(rom, level).text(ids);
}

struct Rules {
    std::vector<rs64rules::Rule> rules;
    bool ok = false;
};

// ok: the ROM is US v1.0 and every rule read (no raw lines).
inline Rules read(std::span<const uint8_t> rom, int level)
{

    Rules out;
    std::vector<std::string> errors;
    const std::string t = text(rom, level);

    out.rules = rs64rules::parseScript(t, errors);
    out.ok = !t.empty() && errors.empty();

    return out;
}

inline bool proven(int level)
{
    return std::find(std::begin(kProven), std::end(kProven), level) != std::end(kProven);
}

}
