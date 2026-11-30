#pragma once
// Level rules: "when this happens, do that" for a level, from a mod's assets/level/<folder>/rules.txt (or the older rules.json). No game access here: the host
// feeds events and ticks, and executes the actions take() returns.
#include "json/json.hpp"
#include <algorithm>
#include <climits>
#include <cstdint>
#include <cstdlib>
#include <functional>
#include <map>
#include <memory>
#include <optional>
#include <string>
#include <type_traits>
#include <vector>

namespace rs64rules {

enum class When { Enter, Leave, PathPoint, Destroyed, HealthBelow, Start, After, ObjectiveDone, ObjectiveFailed, FlagIs, CounterAtLeast, Custom, True, Frame, Run };

struct Cond;

using CondPtr = std::shared_ptr<const Cond>;

struct Param {
    std::string key, value;
};

struct Action {
    std::string kind;
    std::vector<Param> params;

    // "if": its condition and the actions it guards. "set" from a check (set a flag(22)): the check, as a lone test.
    std::vector<Action> body;
    CondPtr cond;
};

// object: the area, path event (a path point, named by the explorer), unit or, for "when run", the rule name; who: the activator ("" anyone,
// "player"; an event that cannot tell matches any); value: health %, objective, flag or counter. id: the "as" name a mod's edit replaces.
struct Rule {
    When when = When::Start;
    std::string object, who, custom;
    int value = 0;

    // counterAtLeast: the count the counter must reach.
    int count = 0;
    float seconds = 0;
    bool every = false;
    std::vector<Action> actions;

    // rules.txt only: the "if" (or a when true: rule's condition), and the header's line.
    CondPtr cond;
    int line = 0;
    std::string id;
};

// Every action of a list, then each "if" body's, in order.
inline void forEachAction(const std::vector<Action>& actions, const std::function<void(const Action&)>& fn)
{

    for (const auto& a : actions)
    {
        fn(a);
        forEachAction(a.body, fn);
    }
}

// The DAT record field (s32, 0 rebel, 1 imperial, 2 civilian) a unit kind spawns its side from, for the kinds that take the side-switch
// message; -1 for kinds that keep their side. Same table as the explorer's UNIT_SIDE_FIELDS and SIDE_SWITCH_UNITS.
inline int unitSideField(uint32_t sub)
{

    switch (sub)
    {
    case 0x0C: case 0x12: case 0x13: case 0x29: case 0x43:
        return 0xB4;
    case 0x0F: case 0x1F: case 0x47: case 0x25: case 0x3B: case 0x3C: case 0x3D: case 0x50:
        return 0xA0;
    case 0x0D: case 0x1E: case 0x28: case 0x41: case 0x42:
        return 0x8C;
    case 0x27: case 0x46:
        return 0xAC;
    case 0x24: case 0x2C: case 0x48: case 0x4D:
        return 0xBC;
    case 0x21: case 0x2F: case 0x30: case 0x31: case 0x34: case 0x35:
        return 0xA4;
    case 0x2B: case 0x2D: case 0x2E: case 0x3E: case 0x40:
        return 0xA8;
    default:
        return -1;
    }
}

struct Event {
    When when = When::Start;
    std::string object, who, custom;
    int value = 0;
};

constexpr int kVersion = 1;

inline const std::map<std::string, When>& whenNames()
{

    static const std::map<std::string, When> k = {
        { "enter", When::Enter }, { "leave", When::Leave }, { "pathPoint", When::PathPoint }, { "destroyed", When::Destroyed },
        { "healthBelow", When::HealthBelow }, { "start", When::Start }, { "after", When::After }, { "objectiveDone", When::ObjectiveDone },
        { "objectiveFailed", When::ObjectiveFailed }, { "flagIs", When::FlagIs }, { "counterAtLeast", When::CounterAtLeast }, { "custom", When::Custom },
    };

    return k;
}

inline std::string paramOf(const Action& a, const std::string& key)
{

    for (const auto& p : a.params)
    {
        if (p.key == key) return p.value;
    }

    return {};
}

// A parameter as text: params are kept as JSON text, so a string comes back quoted and is unquoted here.
inline std::string paramText(const Action& a, const std::string& key)
{

    std::string v = paramOf(a, key);

    if (v.size() >= 2 && v.front() == '"' && v.back() == '"') v = v.substr(1, v.size() - 2);

    return v;
}

// A whole-number parameter, given as a number or a numeric string; fallback when missing or not a number.
inline int paramNumber(const Action& a, const std::string& key, int fallback)
{

    const std::string v = paramText(a, key);
    char* end = nullptr;
    const double d = std::strtod(v.c_str(), &end);

    return v.empty() || !end || *end != '\0' ? fallback : (int)d;
}

// Whens that name a level object, so a rule whose object the level lacks can be dropped.
inline bool namesObject(When w)
{
    return w == When::Enter || w == When::Leave || w == When::PathPoint || w == When::Destroyed || w == When::HealthBelow;
}

// Polled each tick rather than raised by a game event.
inline bool polled(When w)
{
    return w == When::HealthBelow || w == When::FlagIs || w == When::CounterAtLeast || w == When::True;
}

// ---- Conditions: "destroyed(gate) and not objective_done(2) or kills >= 3", read-only checks the runner answers ----
enum class Check { Destroyed, Entered, Health, ObjectiveDone, ObjectiveFailed, Time, Flag, Counter, Variable, Mod, Timer, Distance, Hitpoints, Speed, Difficulty, Restarted, Random };
enum class Op { None, Lt, Le, Gt, Ge, Eq, Ne };

// name: an object, variable or a native mod's check (add_rule_condition); index: an objective, flag or counter; arg: the text inside a mod check's "()".
struct Atom {
    Check check = Check::Variable;
    std::string name;
    int index = 0;
    std::string arg;
};

struct Cond {
    enum class Kind { And, Or, Not, Test };

    Kind kind = Kind::Test;
    std::vector<std::shared_ptr<const Cond>> parts;
    Atom atom;
    Op op = Op::None;
    double rhs = 0;

    // The right side when it is a variable, flag(n) or counter(n) instead of a number.
    std::optional<Atom> rhsAtom;

    // "+ term" / "- term" after each side: a number (atom unset) or a variable, flag(n) or counter(n).
    struct Term {
        double sign = 1, n = 0;
        std::optional<Atom> atom;
    };

    std::vector<Term> lhsTerms, rhsTerms;
};

constexpr int kMaxDepth = 16;
constexpr int kMaxChecksPerCond = 64;

class CondParser {
public:
    explicit CondParser(const std::string& text) : s_(text) {}

    CondPtr parse(std::string& error)
    {

        auto c = parseOr(0);

        skip();

        if (c && pos_ < s_.size()) fail("unexpected \"" + rest() + "\"");

        if (!err_.empty())
        {
            error = err_;
            return nullptr;
        }

        return c;
    }

private:
    const std::string& s_;
    size_t pos_ = 0;
    int checks_ = 0;
    std::string err_;

    void fail(const std::string& e)
    {
        if (err_.empty()) err_ = e;
    }

    void skip()
    {
        while (pos_ < s_.size() && (s_[pos_] == ' ' || s_[pos_] == '\t')) pos_++;
    }

    static bool wordChar(char c)
    {
        return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_';
    }

    std::string rest() const
    {
        return s_.substr(pos_, 24);
    }

    std::string peekWord()
    {

        skip();

        size_t e = pos_;

        while (e < s_.size() && wordChar(s_[e])) e++;

        return s_.substr(pos_, e - pos_);
    }

    bool takeWord(const char* w)
    {

        if (peekWord() != w) return false;

        pos_ += std::char_traits<char>::length(w);

        return true;
    }

    bool takeChar(char c)
    {

        skip();

        if (pos_ >= s_.size() || s_[pos_] != c) return false;

        pos_++;

        return true;
    }

    CondPtr join(Cond::Kind kind, std::vector<CondPtr> parts)
    {

        if (parts.size() == 1) return parts[0];

        auto c = std::make_shared<Cond>();

        c->kind = kind;
        c->parts = std::move(parts);

        return c;
    }

    CondPtr parseOr(int depth)
    {

        std::vector<CondPtr> parts = { parseAnd(depth) };

        while (err_.empty() && takeWord("or")) parts.push_back(parseAnd(depth));

        return err_.empty() ? join(Cond::Kind::Or, std::move(parts)) : nullptr;
    }

    CondPtr parseAnd(int depth)
    {

        std::vector<CondPtr> parts = { parseUnary(depth) };

        while (err_.empty() && takeWord("and")) parts.push_back(parseUnary(depth));

        return err_.empty() ? join(Cond::Kind::And, std::move(parts)) : nullptr;
    }

    CondPtr parseUnary(int depth)
    {

        if (depth > kMaxDepth)
        {
            fail("nested more than " + std::to_string(kMaxDepth) + " deep");
            return nullptr;
        }

        if (takeWord("not"))
        {
            auto c = std::make_shared<Cond>();

            c->kind = Cond::Kind::Not;
            c->parts = { parseUnary(depth + 1) };

            return err_.empty() ? c : nullptr;
        }

        if (takeChar('('))
        {
            auto c = parseOr(depth + 1);

            if (err_.empty() && !takeChar(')')) fail("a \"(\" is never closed");

            return err_.empty() ? c : nullptr;
        }

        return parseTest();
    }

    // A number, or true / false as 1 / 0.
    bool number(double& out)
    {

        if (takeWord("true"))
        {
            out = 1;
            return true;
        }

        if (takeWord("false"))
        {
            out = 0;
            return true;
        }

        skip();

        const size_t start = pos_;

        if (pos_ < s_.size() && s_[pos_] == '-') pos_++;

        const size_t digits = pos_;

        while (pos_ < s_.size() && ((s_[pos_] >= '0' && s_[pos_] <= '9') || s_[pos_] == '.')) pos_++;

        if (pos_ == digits)
        {
            pos_ = start;
            return false;
        }

        out = std::strtod(s_.substr(start, pos_ - start).c_str(), nullptr);

        return true;
    }

    Op op()
    {

        skip();

        static const std::pair<const char*, Op> kOps[] = { { "<=", Op::Le }, { ">=", Op::Ge }, { "==", Op::Eq }, { "!=", Op::Ne }, { "<", Op::Lt }, { ">", Op::Gt } };

        for (const auto& [text, o] : kOps)
        {
            if (s_.compare(pos_, std::char_traits<char>::length(text), text) == 0)
            {
                pos_ += std::char_traits<char>::length(text);
                return o;
            }
        }

        return Op::None;
    }

    // The text inside a check's parentheses: a name (to the ")"), or a whole number in lo-hi.
    bool inner(Atom& a, int lo, int hi)
    {

        if (!takeChar('('))
        {
            fail("expected \"(\" after the check");
            return false;
        }

        // Stock names can hold parentheses (CIV_Hut_(NEW)_01), so the name ends at the matching ")".
        size_t close = pos_;

        for (int open = 1; close < s_.size(); close++)
        {
            if (s_[close] == '(') open++;
            else if (s_[close] == ')' && --open == 0) break;
        }

        if (close >= s_.size())
        {
            fail("a \"(\" is never closed");
            return false;
        }

        std::string text = s_.substr(pos_, close - pos_);

        pos_ = close + 1;

        while (!text.empty() && (text.front() == ' ' || text.front() == '\t')) text.erase(text.begin());

        while (!text.empty() && (text.back() == ' ' || text.back() == '\t')) text.pop_back();

        if (hi < 0)
        {
            a.arg = text;
            return true;
        }

        if (text.empty())
        {
            fail("nothing inside \"()\"");
            return false;
        }

        if (hi == 0)
        {
            a.name = text;
            return true;
        }

        char* end = nullptr;
        const long n = std::strtol(text.c_str(), &end, 10);

        if (*end != '\0' || n < lo || n > hi)
        {
            fail("\"" + text + "\" is not a number from " + std::to_string(lo) + " to " + std::to_string(hi));
            return false;
        }

        a.index = (int)n;

        return true;
    }

    CondPtr parseTest()
    {

        const std::string w = peekWord();

        if (w.empty() || (w[0] >= '0' && w[0] <= '9'))
        {
            fail(pos_ < s_.size() ? "expected a check at \"" + rest() + "\"" : "the condition ends too soon");
            return nullptr;
        }

        static const std::map<std::string, std::pair<Check, int>> kChecks = {
            { "destroyed", { Check::Destroyed, 0 } }, { "entered", { Check::Entered, 0 } }, { "health", { Check::Health, 0 } },
            { "objective_done", { Check::ObjectiveDone, 4 } }, { "objective_failed", { Check::ObjectiveFailed, 4 } },
            { "flag", { Check::Flag, 128 } }, { "counter", { Check::Counter, 128 } },
            { "timer", { Check::Timer, 7 } }, { "distance", { Check::Distance, 0 } }, { "hitpoints", { Check::Hitpoints, 0 } },
            { "random", { Check::Random, 32767 } }, { "speed", { Check::Speed, -1 } }, { "difficulty", { Check::Difficulty, -1 } },
            { "restarted", { Check::Restarted, -1 } },
        };

        static const char* const kReserved[] = { "and", "or", "not", "true", "false" };

        for (const char* r : kReserved)
        {
            if (w == r)
            {
                fail("\"" + w + "\" is not a check");
                return nullptr;
            }
        }

        pos_ += w.size();

        if (++checks_ > kMaxChecksPerCond)
        {
            fail("more than " + std::to_string(kMaxChecksPerCond) + " checks");
            return nullptr;
        }

        auto c = std::make_shared<Cond>();
        auto found = kChecks.find(w);

        skip();

        // The checks added with stock mission scripts (timer and after) need their "(": without one the word stays a variable name.
        if (found != kChecks.end() && found->second.first >= Check::Timer && (pos_ >= s_.size() || s_[pos_] != '(')) found = kChecks.end();

        // Any other word followed by "(" is a check a native mod adds; its argument may be empty.
        const bool modCheck = w != "time" && found == kChecks.end() && pos_ < s_.size() && s_[pos_] == '(';

        if (w == "time") c->atom.check = Check::Time;
        else if (modCheck)
        {
            c->atom = { Check::Mod, w, 0, "" };

            if (!inner(c->atom, 0, -1)) return nullptr;
        }
        else if (found == kChecks.end()) c->atom = { Check::Variable, w, 0 };
        else
        {
            c->atom.check = found->second.first;

            if (!inner(c->atom, found->second.first == Check::Timer ? 0 : 1, found->second.second)) return nullptr;

            if (found->second.second < 0 && !c->atom.arg.empty())
            {
                fail("\"" + w + "()\" takes nothing inside \"()\"");
                return nullptr;
            }
        }

        if (!terms(c->lhsTerms)) return nullptr;

        c->op = op();

        const Check k = c->atom.check;
        const bool needsOp = k == Check::Health || k == Check::Counter || k == Check::Time || (k >= Check::Timer && k != Check::Restarted);

        if (c->op == Op::None && needsOp)
        {
            fail("\"" + w + "\" needs a comparison, like " + w + (w == "time" ? "" : "(...)") + " > 10");
            return nullptr;
        }

        if (c->op != Op::None && !number(c->rhs))
        {
            Atom rhs;

            if (!rhsAtom(rhs))
            {
                fail("expected a number after the comparison");
                return nullptr;
            }

            c->rhsAtom = rhs;
        }

        if (c->op != Op::None && !terms(c->rhsTerms)) return nullptr;

        return c;
    }

    // "+ <term>" / "- <term>": a sign with a space after it, then a number, a variable, flag(n) or counter(n).
    bool terms(std::vector<Cond::Term>& out)
    {

        for (skip(); pos_ + 1 < s_.size() && (s_[pos_] == '+' || s_[pos_] == '-') && s_[pos_ + 1] == ' '; skip())
        {
            Cond::Term t;

            t.sign = s_[pos_] == '-' ? -1 : 1;
            pos_++;
            skip();

            Atom a;

            if (pos_ < s_.size() && s_[pos_] >= '0' && s_[pos_] <= '9' && number(t.n)) out.push_back(t);
            else if (rhsAtom(a))
            {
                t.atom = a;
                out.push_back(t);
            }
            else
            {
                fail("expected a number, a variable, flag(n) or counter(n) after \"+\" or \"-\"");
                return false;
            }
        }

        return true;
    }

    // A comparison's right side that is not a number: a variable, flag(n) or counter(n).
    bool rhsAtom(Atom& a)
    {

        static const char* const kNotVariables[] = { "and", "or", "not", "true", "false", "time", "destroyed", "entered", "health", "objective_done", "objective_failed" };

        const std::string w = peekWord();

        if (w.empty() || (w[0] >= '0' && w[0] <= '9')) return false;

        for (const char* r : kNotVariables)
        {
            if (w == r) return false;
        }

        pos_ += w.size();
        skip();

        if (w == "flag" || w == "counter")
        {
            a.check = w == "flag" ? Check::Flag : Check::Counter;

            return ++checks_ <= kMaxChecksPerCond && inner(a, 1, 128);
        }

        if (pos_ < s_.size() && s_[pos_] == '(') return false;

        a = { Check::Variable, w, 0 };

        return ++checks_ <= kMaxChecksPerCond;
    }
};

inline CondPtr parseCondition(const std::string& text, std::string& error)
{
    return CondParser(text).parse(error);
}

inline bool evalCondition(const CondPtr& c, const std::function<double(const Atom&)>& value)
{

    if (!c) return true;

    switch (c->kind)
    {
        case Cond::Kind::Not: return !evalCondition(c->parts[0], value);
        case Cond::Kind::And:
            for (const auto& p : c->parts)
            {
                if (!evalCondition(p, value)) return false;
            }

            return true;
        case Cond::Kind::Or:
            for (const auto& p : c->parts)
            {
                if (evalCondition(p, value)) return true;
            }

            return false;
        case Cond::Kind::Test: break;
    }

    const auto sum = [&](double base, const std::vector<Cond::Term>& terms) {

        for (const auto& t : terms) base += t.sign * (t.atom ? value(*t.atom) : t.n);

        return base;
    };

    const double v = sum(value(c->atom), c->lhsTerms);
    const double rhs = sum(c->rhsAtom ? value(*c->rhsAtom) : c->rhs, c->rhsTerms);

    switch (c->op)
    {
        case Op::None: return v != 0;
        case Op::Lt: return v < rhs;
        case Op::Le: return v <= rhs;
        case Op::Gt: return v > rhs;
        case Op::Ge: return v >= rhs;
        case Op::Eq: return v == rhs;
        case Op::Ne: return v != rhs;
    }

    return false;
}

struct CondRefs {
    std::vector<std::string> objects, variables, mods;
    bool objectives = false;
    int checks = 0;
};

inline void condRefsInto(const CondPtr& c, CondRefs& out)
{

    if (!c) return;

    for (const auto& p : c->parts) condRefsInto(p, out);

    if (c->kind != Cond::Kind::Test) return;

    const auto add = [](std::vector<std::string>& list, const std::string& n) {

        if (std::find(list.begin(), list.end(), n) == list.end()) list.push_back(n);
    };

    const Check k = c->atom.check;

    out.checks++;

    if (k == Check::Destroyed || k == Check::Entered || k == Check::Health || k == Check::Distance || k == Check::Hitpoints) add(out.objects, c->atom.name);
    else if (k == Check::Variable) add(out.variables, c->atom.name);
    else if (k == Check::Mod) add(out.mods, c->atom.name);
    else if (k == Check::ObjectiveDone || k == Check::ObjectiveFailed) out.objectives = true;

    if (c->rhsAtom && c->rhsAtom->check == Check::Variable) add(out.variables, c->rhsAtom->name);

    for (const auto* terms : { &c->lhsTerms, &c->rhsTerms })
    {
        for (const auto& t : *terms)
        {
            if (t.atom && t.atom->check == Check::Variable) add(out.variables, t.atom->name);
        }
    }
}

inline CondRefs condRefs(const CondPtr& c)
{

    CondRefs out;

    condRefsInto(c, out);

    return out;
}

// A field read from a hand-written file: the expected type, a number given as a numeric string, or the fallback with one error
// (nlohmann's value() would throw on a mistyped field).
template <class T>
inline T field(const nlohmann::json& e, const char* key, T fallback, const std::string& where, std::vector<std::string>& errors)
{

    if (!e.is_object() || !e.contains(key)) return fallback;

    const auto& v = e[key];

    if constexpr (std::is_same_v<T, std::string>)
    {
        if (v.is_string()) return v.get<std::string>();
    }
    else if constexpr (std::is_same_v<T, bool>)
    {
        if (v.is_boolean()) return v.get<bool>();
    }
    else
    {
        if (v.is_number()) return v.get<T>();

        if (v.is_string())
        {
            const std::string s = v.get<std::string>();
            char* end = nullptr;
            const double d = std::strtod(s.c_str(), &end);

            if (!s.empty() && end && *end == '\0') return (T)d;
        }
    }

    errors.push_back(where + ": \"" + key + "\" has the wrong type; ignored");

    return fallback;
}

inline std::vector<Rule> parseRules(const std::string& text, std::vector<std::string>& errors)
{

    std::vector<Rule> out;
    const auto doc = nlohmann::json::parse(text, nullptr, false);

    if (doc.is_discarded() || !doc.is_object() || !doc.contains("rules") || !doc["rules"].is_array())
    {
        errors.push_back("rules.json is not { \"version\": 1, \"rules\": [...] }");
        return out;
    }

    const int version = field(doc, "version", kVersion, "rules.json", errors);

    if (version != kVersion)
    {
        errors.push_back("rules.json version " + std::to_string(version) + " is newer than this build reads");
        return out;
    }

    for (size_t i = 0; i < doc["rules"].size(); i++)
    {
        const auto& e = doc["rules"][i];
        const std::string where = "rule " + std::to_string(i + 1);
        const auto w = e.is_object() && e.contains("when") && e["when"].is_string() ? whenNames().find(e["when"].get<std::string>()) : whenNames().end();

        if (w == whenNames().end())
        {
            errors.push_back(where + ": unknown \"when\"");
            continue;
        }

        Rule r;
        r.when = w->second;
        r.object = field(e, "object", std::string(), where, errors);
        r.who = field(e, "who", std::string(), where, errors);
        r.custom = field(e, "custom", std::string(), where, errors);
        r.value = field(e, "value", 0, where, errors);
        r.count = field(e, "count", 0, where, errors);
        r.seconds = field(e, "seconds", 0.0f, where, errors);
        r.every = field(e, "every", false, where, errors);

        const auto& acts = e.contains("actions") ? e["actions"] : nlohmann::json::array();

        if (!acts.is_array())
        {
            errors.push_back(where + ": \"actions\" is not a list; ignored");
        }

        for (const auto& a : acts.is_array() ? acts : nlohmann::json::array())
        {
            if (!a.is_object() || !a.contains("do") || !a["do"].is_string())
            {
                errors.push_back(where + ": an action without a \"do\" name; skipped");
                continue;
            }

            Action act{ a["do"].get<std::string>() };

            for (const auto& [k, v] : a.items())
            {
                if (k != "do") act.params.push_back({ k, v.is_string() ? v.get<std::string>() : v.dump() });
            }

            r.actions.push_back(std::move(act));
        }

        out.push_back(std::move(r));
    }

    return out;
}

// ---- rules.txt: "when <event> [if <condition>] [every time]", one action a line, "end". See docs/guides/modding.md "Level rules". ----
constexpr size_t kMaxFileBytes = 256 * 1024;
constexpr int kMaxRules = 512;
constexpr size_t kMaxLine = 1024;
constexpr int kMaxChecksPerFile = 2048;
constexpr int kMaxVariables = 256;

namespace script {

inline std::string trim(const std::string& s)
{

    const size_t a = s.find_first_not_of(' ');

    return a == std::string::npos ? std::string() : s.substr(a, s.find_last_not_of(' ') - a + 1);
}

inline std::vector<std::string> words(const std::string& s)
{

    std::vector<std::string> out;

    for (size_t i = 0; i < s.size();)
    {
        const size_t e = s.find(' ', i);
        const size_t end = e == std::string::npos ? s.size() : e;

        if (end > i) out.push_back(s.substr(i, end - i));

        i = end + 1;
    }

    return out;
}

// The text after the first n words.
inline std::string after(const std::string& s, int n)
{

    size_t i = 0;

    for (int k = 0; k < n && i < s.size(); k++)
    {
        i = s.find_first_not_of(' ', i);
        i = i == std::string::npos ? s.size() : s.find(' ', i);
        i = i == std::string::npos ? s.size() : i;
    }

    return trim(s.substr(std::min(i, s.size())));
}

inline bool wholeNumber(const std::string& s, int lo, int hi, int& out)
{

    char* end = nullptr;
    const long n = std::strtol(s.c_str(), &end, 10);

    if (s.empty() || *end != '\0' || n < lo || n > hi) return false;

    out = (int)n;

    return true;
}

inline bool seconds(const std::string& s, float& out)
{

    char* end = nullptr;
    const double d = std::strtod(s.c_str(), &end);

    if (s.empty() || *end != '\0' || !(d >= 0) || d > 86400) return false;

    out = (float)d;

    return true;
}

inline bool variableName(const std::string& s)
{

    static const char* const kReserved[] = { "and", "or", "not", "time", "true", "false" };

    if (s.empty() || (s[0] >= '0' && s[0] <= '9')) return false;

    for (const char c : s)
    {
        if (!((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_')) return false;
    }

    return std::none_of(std::begin(kReserved), std::end(kReserved), [&](const char* r) { return s == r; });
}

// A rule name for "as", "run" and "remove": stock_ and 8 lowercase hex digits (a stock handler's address), or a variable-style name.
inline bool ruleId(const std::string& s, bool stockOnly = false)
{

    if (s.rfind("stock_", 0) == 0) return s.size() == 14 && std::all_of(s.begin() + 6, s.end(), [](char c) { return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'); });

    return !stockOnly && variableName(s);
}

inline bool endsWith(const std::string& s, const std::string& tail)
{
    return s.size() >= tail.size() && s.compare(s.size() - tail.size(), tail.size(), tail) == 0;
}

inline bool header(const std::string& line)
{

    const auto w = words(line);

    return !w.empty() && (w[0] == "when" || w[0] == "every");
}

inline bool parseHeader(std::string t, Rule& r, std::string& err)
{

    bool everyTime = false;

    if (endsWith(t, " every time"))
    {
        everyTime = true;
        t = trim(t.substr(0, t.size() - 11));
    }

    const auto tw = words(t);

    if (tw.size() >= 3 && tw[tw.size() - 2] == "as")
    {
        r.id = tw.back();
        t = trim(t.substr(0, t.rfind(" as ")));

        if (!ruleId(r.id))
        {
            err = "expected \"as stock_<8 hex digits>\" or a name";
            return false;
        }
    }

    if (t.rfind("when true:", 0) == 0)
    {
        const std::string c = trim(t.substr(10));
        const auto cw = words(c);

        if (std::find(cw.begin(), cw.end(), "if") != cw.end())
        {
            err = "\"when true:\" is its own condition; it takes no \"if\"";
            return false;
        }

        r.when = When::True;
        r.every = everyTime;
        r.cond = parseCondition(c, err);

        return r.cond != nullptr;
    }

    std::string head = t;
    const size_t ifAt = t.find(" if ");

    if (ifAt != std::string::npos)
    {
        head = trim(t.substr(0, ifAt));
        r.cond = parseCondition(trim(t.substr(ifAt + 4)), err);

        if (!r.cond) return false;
    }

    const auto w = words(head);
    const std::string kind = w.size() > 1 ? w[1] : "";
    const std::string rest = after(head, 2);

    r.every = everyTime;

    if (w[0] == "every" && kind == "frame")
    {
        if (w.size() != 2) err = "expected \"every frame\"";
        else if (everyTime) err = "\"every frame\" already repeats; drop \"every time\"";

        r.when = When::Frame;
        r.every = true;

        return err.empty();
    }

    if (w[0] == "every")
    {
        if (everyTime) err = "\"every N seconds\" already repeats; drop \"every time\"";
        else if (w.size() != 3 || w[2] != "seconds" || !seconds(w[1], r.seconds) || r.seconds <= 0) err = "expected \"every <seconds> seconds\"";

        r.when = When::After;
        r.every = true;

        return err.empty();
    }

    static const std::map<std::string, When> kNamed = {
        { "enter", When::Enter }, { "leave", When::Leave }, { "point", When::PathPoint }, { "destroyed", When::Destroyed },
    };

    const auto named = kNamed.find(kind);

    if (named != kNamed.end())
    {
        r.when = named->second;
        r.object = rest;

        if (rest.empty()) err = "\"when " + kind + "\" needs a name";
    }
    else if (kind == "health")
    {
        const size_t below = rest.rfind(" below ");

        r.when = When::HealthBelow;
        r.object = below == std::string::npos ? "" : trim(rest.substr(0, below));

        if (r.object.empty() || !wholeNumber(trim(rest.substr(below + 7)), 0, 100, r.value)) err = "expected \"when health <unit> below <percent>\"";
    }
    else if (kind == "start" && w.size() == 2) r.when = When::Start;
    else if (kind == "after")
    {
        r.when = When::After;

        if (w.size() != 3 || !seconds(w[2], r.seconds)) err = "expected \"when after <seconds>\"";
    }
    else if (kind == "objective")
    {
        const bool done = w.size() == 4 && w[3] == "done";

        r.when = done ? When::ObjectiveDone : When::ObjectiveFailed;

        if (w.size() != 4 || !(done || w[3] == "failed") || !wholeNumber(w[2], 1, 4, r.value)) err = "expected \"when objective <1-4> done\" or \"failed\"";
    }
    else if (kind == "flag")
    {
        r.when = When::FlagIs;

        if (w.size() != 3 || !wholeNumber(w[2], 1, 128, r.value)) err = "expected \"when flag <1-128>\"";
    }
    else if (kind == "counter")
    {
        r.when = When::CounterAtLeast;

        if (w.size() != 5 || w[3] != "reaches" || !wholeNumber(w[2], 1, 128, r.value) || !wholeNumber(w[4], -2147483647, 2147483647, r.count))
        {
            err = "expected \"when counter <1-128> reaches <count>\"";
        }
    }
    else if (kind == "run")
    {
        r.when = When::Run;
        r.object = rest;

        if (w.size() != 3 || !ruleId(w[2])) err = "expected \"when run <name>\"";
    }
    else if (kind == "custom")
    {
        const size_t forAt = rest.find(" for ");

        r.when = When::Custom;
        r.custom = forAt == std::string::npos ? rest : trim(rest.substr(0, forAt));
        r.object = forAt == std::string::npos ? "" : trim(rest.substr(forAt + 5));

        if (r.custom.empty() || r.custom.find(' ') != std::string::npos) err = "expected \"when custom <event> [for <object>]\"";
    }
    else err = "\"" + (kind.empty() ? w[0] : kind) + "\" is not something a rule can wait for";

    return err.empty();
}

// A mod action or spawn: "<name> key=value ...", each value running to the next " key=" or the end of the line.
inline bool parseGeneric(const std::string& name, const std::string& rest, Action& a, std::string& err)
{

    std::vector<size_t> keys;

    for (size_t i = 0; i < rest.size(); i++)
    {
        if (i > 0 && rest[i - 1] != ' ') continue;

        size_t e = i;

        while (e < rest.size() && ((rest[e] >= 'a' && rest[e] <= 'z') || (rest[e] >= 'A' && rest[e] <= 'Z') || (rest[e] >= '0' && rest[e] <= '9') || rest[e] == '_')) e++;

        if (e > i && e < rest.size() && rest[e] == '=') keys.push_back(i);
    }

    const bool nameOk = std::all_of(name.begin(), name.end(), [](char c) { return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_' || c == '.'; });

    if (!nameOk || (!rest.empty() && (keys.empty() || keys[0] != 0)))
    {
        err = "\"" + name + "\" is not an action";
        return false;
    }

    a.kind = name;

    for (size_t k = 0; k < keys.size(); k++)
    {
        const size_t eq = rest.find('=', keys[k]);
        const size_t end = k + 1 < keys.size() ? keys[k + 1] : rest.size();

        a.params.push_back({ rest.substr(keys[k], eq - keys[k]), trim(rest.substr(eq + 1, end - eq - 1)) });
    }

    return true;
}

inline bool parseAction(const std::string& line, Action& a, std::string& err)
{

    const auto w = words(line);
    const std::string& k = w[0];
    const std::string rest = after(line, 1);
    int n = 0;
    int v = 0;
    float s = 0;

    const auto one = [&](const char* kind, const char* key, bool ok) {

        if (!ok) err = "expected \"" + k + " <" + key + ">\"";

        a = { kind, { { key, rest } } };

        return ok;
    };

    if (k == "voice")
    {
        const bool ok = (w.size() == 2 || (w.size() == 4 && w[2] == "after" && seconds(w[3], s))) && wholeNumber(w[1], 0, 65535, n);

        a = { "voice", { { "id", w.size() > 1 ? w[1] : "" } } };

        if (w.size() == 4) a.params.push_back({ "after", w[3] });

        if (!ok) err = "expected \"voice <id>\" or \"voice <id> after <seconds>\"";

        return ok;
    }

    if (k == "stop" && w.size() == 2 && w[1] == "voices")
    {
        a = { "stopVoices", {} };
        return true;
    }

    // The stock mission script's own calls (show or hide an objective's line, a sound cue, damage, a mission timer, the music, tracking, an effect, a path).
    const auto num = [](const std::string& t, double& out) {

        char* end = nullptr;

        out = std::strtod(t.c_str(), &end);

        return !t.empty() && *end == '\0';
    };

    // Words from..(size - tail) as one name (unit and music item names hold no runs of spaces).
    const auto join = [&](size_t from, size_t tail) {

        std::string out;

        for (size_t i = from; i + tail < w.size(); i++) out += (out.empty() ? "" : " ") + w[i];

        return out;
    };

    double d0 = 0;
    double d1 = 0;
    const std::string lastWord = w.size() > 1 ? w.back() : "";

    if ((k == "show" || k == "hide") && w.size() >= 2 && w[1] == "objective")
    {
        const bool ok = w.size() == 3 && wholeNumber(w[2], 1, 4, n);

        a = { k == "show" ? "objectiveShow" : "objectiveHide", { { "objective", w.size() > 2 ? w[2] : "" } } };

        if (!ok) err = "expected \"" + k + " objective <1-4>\"";

        return ok;
    }

    if (k == "sound") return one("sound", "cue", w.size() == 2 && wholeNumber(w[1], 0, 255, n));

    if (k == "tracking") return one("tracking", "scale", w.size() == 2 && seconds(w[1], s) && s > 0);

    if (k == "damage")
    {
        const bool ok = w.size() >= 3 && wholeNumber(lastWord, 0, 2147483647, n);

        a = { "damage", { { "unit", join(1, 1) }, { "amount", lastWord } } };

        if (!ok) err = "expected \"damage <unit> <amount>\"";

        return ok;
    }

    if (k == "side")
    {
        const bool ok = w.size() >= 3 && (lastWord == "rebel" || lastWord == "imperial" || lastWord == "civilian");

        a = { "side", { { "unit", join(1, 1) }, { "side", lastWord } } };

        if (!ok) err = "expected \"side <unit> rebel, imperial or civilian\"";

        return ok;
    }

    if (k == "timer")
    {
        const bool ok = w.size() == 3 && wholeNumber(w[1], 0, 7, n) && seconds(w[2], s);

        a = { "timer", { { "timer", w.size() > 1 ? w[1] : "" }, { "seconds", w.size() > 2 ? w[2] : "" } } };

        if (!ok) err = "expected \"timer <0-7> <seconds>\"";

        return ok;
    }

    if (k == "song" && w.size() >= 2 && w[1] == "variable")
    {
        const bool ok = w.size() == 4 && wholeNumber(w[2], 0, 31, n) && wholeNumber(w[3], 0, 255, v);

        a = { "songVariable", { { "index", w.size() > 2 ? w[2] : "" }, { "value", w.size() > 3 ? w[3] : "" } } };

        if (!ok) err = "expected \"song variable <0-31> <0-255>\"";

        return ok;
    }

    if (k == "song" && w.size() >= 2 && (w[1] == "state" || w[1] == "ambient"))
    {
        const bool ok = w.size() >= 4 && (wholeNumber(lastWord, 0, 255, v) || (w[1] == "state" && variableName(lastWord)));

        a = { w[1] == "state" ? "songState" : "songAmbient", { { "name", join(2, 1) }, { "value", lastWord } } };

        if (!ok) err = w[1] == "state" ? "expected \"song state <music item> <0-255 or a variable>\"" : "expected \"song ambient <music item> <0-255>\"";

        return ok;
    }

    if (k == "count_down")
    {
        const bool ok = w.size() == 2 && variableName(w[1]);

        a = { "countDown", { { "variable", w.size() > 1 ? w[1] : "" } } };

        if (!ok) err = "expected \"count_down <variable>\"";

        return ok;
    }

    if (k == "effect")
    {
        const bool five = w.size() >= 5;
        const bool ok = five && num(w[w.size() - 3], d0) && wholeNumber(w[w.size() - 2], -32768, 32767, n) && num(w.back(), d1);

        a = { "effect", { { "unit", join(1, 3) }, { "a", five ? w[w.size() - 3] : "" }, { "b", five ? w[w.size() - 2] : "" }, { "c", lastWord } } };

        if (!ok) err = "expected \"effect <unit> <number> <whole number> <number>\"";

        return ok;
    }

    if (k == "send")
    {
        const size_t to = line.find(" to ");
        const std::string unit = to == std::string::npos ? "" : trim(line.substr(w[0].size(), to - w[0].size()));
        const std::string path = to == std::string::npos ? "" : trim(line.substr(to + 4));
        const bool ok = !unit.empty() && !path.empty();

        a = { "send", { { "unit", unit }, { "path", path } } };

        if (!ok) err = "expected \"send <unit> to <path>\"";

        return ok;
    }

    if (k == "counter" && w.size() == 4 && w[2] == "=")
    {
        const bool ok = wholeNumber(w[1], 1, 128, n) && wholeNumber(w[3], -2147483647, 2147483647, v);

        a = { "counterSet", { { "counter", w[1] }, { "value", w[3] } } };

        if (!ok) err = "expected \"counter <1-128> = <value>\"";

        return ok;
    }

    if (k == "music") return one("music", "song", w.size() == 2 && wholeNumber(w[1], 0, 255, n));

    if (k == "wait") return one("wait", "seconds", w.size() == 2 && seconds(w[1], s));

    if (k == "recording") return one("recording", "file", !rest.empty());

    if (k == "camera") return one("camera", "camera", !rest.empty());

    if (k == "destroy") return one("destroy", "unit", !rest.empty());

    if ((k == "win" || k == "fail" || k == "stop") && w.size() == 1)
    {
        a = { k, {} };
        return true;
    }

    if (k == "run")
    {
        const bool ok = (w.size() == 2 || (w.size() == 4 && w[2] == "after" && seconds(w[3], s))) && ruleId(w[1]);

        a = { "run", { { "name", w.size() > 1 ? w[1] : "" }, { "after", w.size() == 4 ? w[3] : "0" } } };

        if (!ok) err = "expected \"run <name>\" or \"run <name> after <seconds>\"";

        return ok;
    }

    if ((k == "complete" || k == "fail") && w.size() == 3 && w[1] == "objective" && wholeNumber(w[2], 1, 4, n))
    {
        a = { k == "complete" ? "objectiveDone" : "objectiveFail", { { "objective", w[2] } } };
        return true;
    }

    if (k == "complete" || k == "fail")
    {
        err = "expected \"" + k + " objective <1-4>\"";
        return false;
    }

    if (k == "message")
    {
        a = { "message", { { "seconds", w.size() > 1 ? w[1] : "" }, { "text", after(line, 2) } } };

        if (w.size() < 3 || !wholeNumber(w[1], 1, 10, n)) err = "expected \"message <1-10 seconds> <text>\"";

        return err.empty();
    }

    if (k == "flag" || k == "counter")
    {
        const char* amount = k == "flag" ? "value" : "add";

        a = { k, { { k, w.size() > 1 ? w[1] : "" }, { amount, w.size() > 2 ? w[2] : "1" } } };

        if (w.size() < 2 || w.size() > 3 || !wholeNumber(w[1], 1, 128, n) || (w.size() == 3 && !wholeNumber(w[2], -2147483647, 2147483647, v)))
        {
            err = "expected \"" + k + " <1-128> [" + amount + "]\"";
        }

        return err.empty();
    }

    if (k == "set" || k == "add")
    {
        const std::string value = w.size() == 3 ? (w[2] == "true" ? "1" : (w[2] == "false" ? "0" : w[2])) : "";
        bool ok = w.size() == 3 && variableName(w[1]) && wholeNumber(value, -2147483647, 2147483647, v) && (k == "set" || value == w[2]);

        a = { k, { { "variable", w.size() > 1 ? w[1] : "" }, { "value", value } } };

        // set <variable> <variable | flag(n) | counter(n)>: the value is read when the action runs.
        if (!ok && k == "set" && w.size() == 3 && variableName(w[1]))
        {
            const std::string& src = w[2];
            const bool isFlag = src.rfind("flag(", 0) == 0;
            const bool isCounter = src.rfind("counter(", 0) == 0;
            const bool isRandom = src.rfind("random(", 0) == 0;
            auto c = std::make_shared<Cond>();

            if ((isFlag || isCounter || isRandom) && src.back() == ')')
            {
                const size_t open = src.find('(');

                c->atom.check = isFlag ? Check::Flag : (isCounter ? Check::Counter : Check::Random);
                ok = wholeNumber(src.substr(open + 1, src.size() - open - 2), 1, isRandom ? 32767 : 128, c->atom.index);
            }
            else if (variableName(src))
            {
                c->atom = { Check::Variable, src, 0 };
                ok = true;
            }

            a.cond = ok ? c : nullptr;
        }

        if (!ok) err = k == "set" ? "expected \"set <variable> <number, true, false, a variable, flag(n), counter(n) or random(n)>\"" : "expected \"add <variable> <number>\"";

        return ok;
    }

    return parseGeneric(k, rest, a, err);
}

}

// removes: where "remove stock_<id>" lines go (unset: they are still read and checked, then dropped).
inline std::vector<Rule> parseScript(const std::string& input, std::vector<std::string>& errors, std::vector<std::string>* removes = nullptr)
{

    std::vector<Rule> out;

    const auto report = [&](int line, const std::string& e) { errors.push_back("line " + std::to_string(line) + ": " + e); };

    if (input.size() > kMaxFileBytes)
    {
        report(1, "the file is over 256 KB; not read");
        return out;
    }

    std::string text = input.compare(0, 3, "\xEF\xBB\xBF") == 0 ? input.substr(3) : input;
    std::vector<std::string> variables;
    int checks = 0;
    bool open = false;
    bool bad = false;
    bool skipping = false;
    Rule cur;

    // A finished rule joins the list unless it is bad or would pass a cap. Returns false once the rule cap is reached.
    const auto close = [&]() {

        open = false;

        if (bad) return true;

        auto refs = condRefs(cur.cond);
        std::vector<std::string> fresh;

        forEachAction(cur.actions, [&](const Action& a) {

            if (a.kind == "set" || a.kind == "add" || a.kind == "countDown") refs.variables.push_back(paramOf(a, "variable"));

            condRefsInto(a.cond, refs);
        });

        for (const auto& v : refs.variables)
        {
            if (std::find(variables.begin(), variables.end(), v) == variables.end() && std::find(fresh.begin(), fresh.end(), v) == fresh.end()) fresh.push_back(v);
        }

        if (variables.size() + fresh.size() > (size_t)kMaxVariables)
        {
            report(cur.line, "more than " + std::to_string(kMaxVariables) + " variables in this level's rules");
            return true;
        }

        if (checks + refs.checks > kMaxChecksPerFile)
        {
            report(cur.line, "more than " + std::to_string(kMaxChecksPerFile) + " checks in this level's rules");
            return true;
        }

        if ((int)out.size() >= kMaxRules)
        {
            report(cur.line, "more than " + std::to_string(kMaxRules) + " rules; the rest are not read");
            return false;
        }

        variables.insert(variables.end(), fresh.begin(), fresh.end());
        checks += refs.checks;
        out.push_back(std::move(cur));

        return true;
    };

    // The open "if"s of the current rule, innermost last, with their lines.
    std::vector<std::pair<Action, int>> ifs;

    // A rule left open is dropped; the report names its innermost open "if" if it has one.
    const auto unclosed = [&]() {

        if (ifs.empty()) report(cur.line, "no \"end\" for this rule");
        else report(ifs.back().second, "no \"end\" for this \"if\"");

        ifs.clear();
    };

    int n = 0;

    for (size_t at = 0; at < text.size(); )
    {
        const size_t nl = std::min(text.find('\n', at), text.size());
        std::string line = text.substr(at, nl - at);

        at = nl + 1;
        n++;

        std::replace(line.begin(), line.end(), '\t', ' ');

        if (!line.empty() && line.back() == '\r') line.pop_back();

        line = script::trim(line);

        if (line.empty() || line[0] == '#') continue;

        if (line.size() > kMaxLine)
        {
            report(n, "the line is over " + std::to_string(kMaxLine) + " characters");
            bad = bad || open;
            skipping = !open;
            continue;
        }

        std::string err;
        const auto w = script::words(line);

        // Actions go to the innermost open "if", else to the rule.
        auto& into = ifs.empty() ? cur.actions : ifs.back().first.body;

        if (script::header(line))
        {
            if (open) unclosed();

            cur = Rule{};
            cur.line = n;
            open = true;
            skipping = false;
            bad = !script::parseHeader(line, cur, err);

            if (bad) report(n, err);
        }
        else if (line == "end" && open && !ifs.empty())
        {
            Action done = std::move(ifs.back().first);

            ifs.pop_back();
            (ifs.empty() ? cur.actions : ifs.back().first.body).push_back(std::move(done));
        }
        else if (line == "end")
        {
            if (open)
            {
                if (!close()) return out;
            }
            else if (!skipping) report(n, "\"end\" without a rule");

            skipping = false;
        }
        else if (open && w[0] == "if")
        {
            Action a{ "if", {} };

            if ((int)ifs.size() >= kMaxDepth) err = "\"if\" nested more than " + std::to_string(kMaxDepth) + " deep";
            else if (w.size() < 2) err = "expected \"if <condition>\"";
            else a.cond = parseCondition(script::after(line, 1), err);

            if (!bad && !err.empty())
            {
                report(n, err);
                bad = true;
            }

            ifs.push_back({ std::move(a), n });
        }
        else if (open)
        {
            Action a;

            if (!bad && !script::parseAction(line, a, err))
            {
                report(n, err);
                bad = true;
            }
            else if (!bad && a.kind == "wait" && !ifs.empty())
            {
                report(n, "\"wait\" cannot be inside \"if\"; use \"run <name> after <seconds>\"");
                bad = true;
            }

            into.push_back(std::move(a));
        }
        else if (w[0] == "remove")
        {
            if (w.size() == 2 && script::ruleId(w[1], true))
            {
                if (removes) removes->push_back(w[1]);
            }
            else report(n, "expected \"remove stock_<8 hex digits>\"");

            skipping = false;
        }
        else if (!skipping)
        {
            report(n, "expected \"when\" or \"every\" to start a rule");
            skipping = true;
        }
    }

    if (open) unclosed();

    return out;
}

// A MORT voice stream of seconds of silence (8 kHz, 50 frames a second), what a message plays so its subtitle stays up that long.
// Header "MORT", u16 frames, u16 rate, u32 words with the header; then silence runs (bit 1, 4 bits n-1), packed LSB-first in BE words.
inline std::vector<uint8_t> silentMort(int seconds)
{

    const uint32_t frames = (uint32_t)seconds * 50u;
    std::vector<uint32_t> words = { 0x4D4F5254u, frames << 16 | 8000u, 0 };
    uint32_t bit = 96;

    const auto put = [&](uint32_t v, int n) {

        for (int i = 0; i < n; i++, bit++)
        {
            if ((bit >> 5) >= words.size()) words.push_back(0);

            if ((v >> i) & 1u) words[bit >> 5] |= 1u << (bit & 31);
        }
    };

    for (uint32_t left = frames; left > 0;)
    {
        const uint32_t n = left < 16 ? left : 16;

        put(1, 1);
        put(n - 1, 4);
        left -= n;
    }

    // The player reads ahead past the frame count; an uncounted silence run keeps that silent.
    put(1, 1);
    put(15, 4);
    words[2] = (uint32_t)words.size();

    std::vector<uint8_t> out;

    for (const uint32_t w : words)
    {
        for (int s = 24; s >= 0; s -= 8) out.push_back((uint8_t)(w >> s));
    }

    return out;
}

// Levels whose model package another level also loads, from assets/level/<folder>/packages.json: { "version": 1, "levels": ["lv_2"] }.
// Only stock level folders pass, since a name becomes an asset path.
inline std::vector<std::string> parsePackages(const std::string& text, std::vector<std::string>& errors)
{

    std::vector<std::string> out;
    const auto doc = nlohmann::json::parse(text, nullptr, false);

    if (doc.is_discarded() || !doc.is_object() || !doc.contains("levels") || !doc["levels"].is_array())
    {
        errors.push_back("packages.json is not { \"version\": 1, \"levels\": [...] }");
        return out;
    }

    for (const auto& level : doc["levels"])
    {
        const std::string name = level.is_string() ? level.get<std::string>() : "";
        const bool stock = name.size() == 4 && name.rfind("lv_", 0) == 0 && ((name[3] >= '0' && name[3] <= '9') || (name[3] >= 'a' && name[3] <= 'z'));

        if (stock)
        {
            out.push_back(name);
        }
        else
        {
            errors.push_back("packages.json names \"" + name + "\", which is not a stock level folder");
        }
    }

    return out;
}

// The rules folder of a level: the mod level's folder, else the stock level's (lv_ + base-36 id).
inline std::string rulesFolder(const std::string& modFolder, int level)
{

    if (!modFolder.empty()) return modFolder;

    return std::string("lv_") + (char)(level < 10 ? '0' + level : 'a' + level - 10);
}

// What the runner asks the game each tick. health is a percentage; flag is the flag's byte (a stock script compares it with == 1); an
// unset function reads as 0 / false.
struct Facts {
    std::function<int(const std::string&)> health;
    std::function<int(int)> flag;
    std::function<int32_t(int)> counter;

    // A native mod's check: (name, arg).
    std::function<double(const std::string&, const std::string&)> mod;

    // Mission timer seconds, distance to the player and hit points of a unit, the craft's scaled speed, the difficulty, the mission's first frame, a random 0 to n-1.
    std::function<double(int)> timer;
    std::function<double(const std::string&)> distance;
    std::function<int(const std::string&)> hitpoints;
    std::function<double()> speed;
    std::function<int()> difficulty;
    std::function<bool()> restarted;
    std::function<int(int)> random;
};

class Runner {
public:
    // Drops, with one message each: rules naming an object known() rejects (in the when or the condition), objective rules on a
    // level without its own objectives, rules reading a variable no rule sets, and rules using a mod check knownMod rejects (unset: all known).
    std::vector<std::string> reset(std::vector<Rule> rules, const std::function<bool(const std::string&)>& known, bool objectives = true, const std::function<bool(const std::string&)>& knownMod = {})
    {

        std::vector<std::string> dropped;
        std::vector<std::string> written;

        for (const auto& r : rules)
        {
            forEachAction(r.actions, [&](const Action& a) {

                if (a.kind == "set" || a.kind == "add" || a.kind == "countDown") written.push_back(paramOf(a, "variable"));
            });
        }

        rules_.clear();

        for (auto& r : rules)
        {
            auto refs = condRefs(r.cond);
            bool objectiveActions = false;

            forEachAction(r.actions, [&](const Action& a) {

                condRefsInto(a.cond, refs);
                objectiveActions = objectiveActions || a.kind == "objectiveDone" || a.kind == "objectiveFail";
            });

            const auto unknown = std::find_if(refs.objects.begin(), refs.objects.end(), [&](const std::string& n) { return !known(n); });
            const auto unset = std::find_if(refs.variables.begin(), refs.variables.end(), [&](const std::string& v) { return std::find(written.begin(), written.end(), v) == written.end(); });
            const auto noMod = std::find_if(refs.mods.begin(), refs.mods.end(), [&](const std::string& m) { return knownMod && !knownMod(m); });
            const bool usesObjectives = refs.objectives || r.when == When::ObjectiveDone || r.when == When::ObjectiveFailed || objectiveActions;
            const std::string where = r.line ? "line " + std::to_string(r.line) + ": " : "";

            if (namesObject(r.when) && !known(r.object)) dropped.push_back(where + "rule on \"" + r.object + "\": no such object in the level");
            else if (unknown != refs.objects.end()) dropped.push_back(where + "\"" + *unknown + "\": no such object in the level");
            else if (!objectives && usesObjectives) dropped.push_back(where + "uses objectives, but this level has none of its own");
            else if (unset != refs.variables.end()) dropped.push_back(where + "no rule sets \"" + *unset + "\"");
            else if (noMod != refs.mods.end()) dropped.push_back(where + "no mod adds the check \"" + *noMod + "\"");
            else rules_.push_back(std::move(r));
        }

        fired_.assign(rules_.size(), false);
        held_.assign(rules_.size(), false);
        nextAt_.assign(rules_.size(), 0.0f);
        pending_.clear();
        timers_.clear();
        queued_.clear();
        out_.clear();
        vars_.clear();
        destroyed_.clear();
        entered_.clear();
        objDone_ = 0;
        objFailed_ = 0;
        started_ = false;
        slots_.assign(kSlots, Slot{});

        // With slots, each polled rule holds a handler slot from the start, in file order, as a mission script registers its watchers.
        for (size_t i = 0; slotsOn_ && i < rules_.size(); i++)
        {
            if (polled(rules_[i].when)) takeSlot(Slot{ true, (int)i });
        }

        return dropped;
    }

    // Before reset. On: polled rules and "run … after" live in the game's 48 handler slots, walked in order each tickWatchers as
    // checkObjectiveHandles walks a script's; a new timer takes the lowest free slot, so one past the walk's place counts down this tick.
    void setSlots(bool on)
    {
        slotsOn_ = on;
    }

    // Set: actions run as they are reached, so a later test in the same run sees an earlier write; take() then returns nothing.
    void setExecutor(std::function<void(const Action&)> exec)
    {
        exec_ = std::move(exec);
    }

    // Remembered for the conditions, and matched against the rules on the next tick.
    void event(const Event& e)
    {

        const auto remember = [&](std::vector<std::string>& list) {

            if (std::find(list.begin(), list.end(), e.object) == list.end()) list.push_back(e.object);
        };

        if (e.when == When::Destroyed) remember(destroyed_);

        if (e.when == When::Enter) remember(entered_);

        if (e.when == When::ObjectiveDone && e.value >= 1 && e.value <= 32) objDone_ |= 1u << (e.value - 1);

        if (e.when == When::ObjectiveFailed && e.value >= 1 && e.value <= 32) objFailed_ |= 1u << (e.value - 1);

        queued_.push_back(e);
    }

    // dt and elapsed are game time; facts answers the game reads. Everything: the watchers, then the "every frame" rules.
    void tick(float dt, float elapsed, const Facts& facts)
    {

        tickWatchers(dt, elapsed, facts);
        tickFrame(dt, facts);
    }

    // Events, waits, start, timed, polled and "run … after" rules: everything but "every frame".
    void tickWatchers(float dt, float elapsed, const Facts& facts)
    {

        begin(facts);
        elapsed_ = elapsed;
        dt_ = dt;

        // "run … after" counts down from the tick after the one that started it, as the game's handler slots do (a new timer takes the slot just
        // freed, which this tick's walk has passed); it fires once the time left is 0 or less.
        auto timers = std::move(timers_);

        timers_.clear();

        for (auto& t : timers)
        {
            t.second -= dt;

            if (t.second <= 0) call(t.first, 0);
            else timers_.push_back(t);
        }

        const auto events = std::move(queued_);

        queued_.clear();

        for (const auto& e : events)
        {
            for (size_t i = 0; i < rules_.size(); i++)
            {
                if (matches(rules_[i], e) && holds(rules_[i])) fire(i);
            }
        }

        auto due = std::move(pending_);

        pending_.clear();

        for (auto& p : due)
        {
            p.left -= dt;

            if (p.left <= 0) run(p.rule, p.next);
            else pending_.push_back(p);
        }

        for (size_t i = 0; i < rules_.size(); i++)
        {
            const auto& r = rules_[i];

            if (r.when == When::Start && !started_ && holds(r)) fire(i);

            const float at = nextAt_[i] > 0 ? nextAt_[i] : r.seconds;

            // A once-only rule whose "if" fails keeps waiting; a repeating one skips that interval.
            if (r.when == When::After && elapsed >= at && (r.every || !fired_[i]))
            {
                const bool ok = holds(r);

                if (r.every || ok) nextAt_[i] = at + (r.seconds > 0 ? r.seconds : 1e9f);

                if (ok) fire(i);
            }

            if (!polled(r.when) || slotsOn_) continue;

            const bool now = triggered(r);

            // Every-time polled rules fire when the condition turns true again, not on each tick it holds.
            if (now && !held_[i]) fire(i);

            held_[i] = now;
        }

        // The handler slots in order: a slot is freed before its rule or timer runs, so what that starts can take it again.
        for (size_t s = 0; slotsOn_ && s < slots_.size(); s++)
        {
            Slot& slot = slots_[s];

            if (!slot.active) continue;

            if (slot.rule >= 0)
            {
                if (!triggered(rules_[(size_t)slot.rule])) continue;

                slot.active = false;
                fire((size_t)slot.rule);
                continue;
            }

            slot.left -= dt;

            if (slot.left > 0) continue;

            slot.active = false;
            call(slot.timer, 0);
        }

        started_ = true;
    }

    // The "every frame" rules, in file order, each run from the top.
    void tickFrame(float dt, const Facts& facts)
    {

        begin(facts);
        dt_ = dt;

        for (size_t i = 0; i < rules_.size(); i++)
        {
            if (rules_[i].when == When::Frame && holds(rules_[i])) run(i, 0);
        }
    }

    // The "when start" rules now, as a mission script's init runs; later ticks fire none of them again.
    void start(const Facts& facts)
    {

        begin(facts);

        for (size_t i = 0; i < rules_.size(); i++)
        {
            if (rules_[i].when == When::Start && holds(rules_[i])) fire(i);
        }

        started_ = true;
    }

    // "run <name>": every "when run <name>" rule now, or once the seconds pass.
    void call(const std::string& name, float after)
    {

        if (after > 0 && slotsOn_)
        {
            takeSlot(Slot{ true, -1, name, after });
            return;
        }

        if (after > 0)
        {
            timers_.push_back({ name, after });
            return;
        }

        // A rule that runs itself stops here rather than recursing without end.
        if (depth_ >= kMaxDepth) return;

        depth_++;

        for (size_t i = 0; i < rules_.size(); i++)
        {
            if (rules_[i].when == When::Run && rules_[i].object == name && holds(rules_[i])) run(i, 0);
        }

        depth_--;
    }

    std::vector<Action> take()
    {
        return std::move(out_);
    }

    int32_t variable(const std::string& name) const
    {

        return (int32_t)variableValue(name);
    }

    // A variable can hold a fraction once count_down has run on it.
    double variableValue(const std::string& name) const
    {

        const auto it = vars_.find(name);

        return it == vars_.end() ? 0 : it->second;
    }

    // A native mod's write; rules reading it see the value on their next check.
    void setVariable(const std::string& name, int32_t value)
    {
        vars_[name] = value;
    }

private:
    struct Pending {
        size_t rule, next;
        float left;
    };

    // A handler slot: a polled rule (rule >= 0) or a "run … after" timer with its time left.
    struct Slot {
        bool active = false;
        int rule = -1;
        std::string timer;
        float left = 0;
    };

    static constexpr size_t kSlots = 48;

    // The lowest free slot, as addBooleanCountHandle / addTimerHandle take one; with none free the handler is dropped, as in the game.
    void takeSlot(const Slot& s)
    {

        const auto free = std::find_if(slots_.begin(), slots_.end(), [](const Slot& x) { return !x.active; });

        if (free != slots_.end()) *free = s;
    }

    // A polled rule's own test (its flag, counter or health, or the when true: condition) and its "if".
    bool triggered(const Rule& r)
    {

        bool now = r.when == When::True;

        if (r.when == When::HealthBelow) now = value({ Check::Health, r.object, 0 }) < r.value;
        else if (r.when == When::FlagIs) now = value({ Check::Flag, "", r.value }) != 0;
        else if (r.when == When::CounterAtLeast) now = value({ Check::Counter, "", r.value }) >= r.count;

        return now && holds(r);
    }

    void begin(const Facts& facts)
    {

        facts_ = &facts;
        health_.clear();
    }

    double value(const Atom& a)
    {

        const auto has = [](const std::vector<std::string>& list, const std::string& n) { return std::find(list.begin(), list.end(), n) != list.end(); };

        if (!facts_) return a.check == Check::Variable ? variableValue(a.name) : 0;

        const Facts& facts = *facts_;

        switch (a.check)
        {
            case Check::Destroyed: return has(destroyed_, a.name);
            case Check::Entered: return has(entered_, a.name);
            case Check::Health:
                if (has(destroyed_, a.name)) return 0;

                if (!health_.count(a.name)) health_[a.name] = facts.health ? facts.health(a.name) : 0;

                return health_[a.name];
            case Check::ObjectiveDone: return (objDone_ >> (a.index - 1)) & 1u;
            case Check::ObjectiveFailed: return (objFailed_ >> (a.index - 1)) & 1u;
            case Check::Time: return elapsed_;
            case Check::Flag: return facts.flag ? facts.flag(a.index) : 0;
            case Check::Counter: return facts.counter ? facts.counter(a.index) : 0;
            case Check::Variable: return variableValue(a.name);
            case Check::Mod: return facts.mod ? facts.mod(a.name, a.arg) : 0;
            case Check::Timer: return facts.timer ? facts.timer(a.index) : 0;
            case Check::Distance: return facts.distance ? facts.distance(a.name) : 0;
            case Check::Hitpoints: return has(destroyed_, a.name) ? 0 : (facts.hitpoints ? facts.hitpoints(a.name) : 0);
            case Check::Speed: return facts.speed ? facts.speed() : 0;
            case Check::Difficulty: return facts.difficulty ? facts.difficulty() : 0;
            case Check::Restarted: return facts.restarted && facts.restarted();
            case Check::Random: return facts.random ? facts.random(a.index) : 0;
        }

        return 0;
    }

    bool holds(const CondPtr& c)
    {
        return evalCondition(c, [&](const Atom& a) { return value(a); });
    }

    bool holds(const Rule& r)
    {
        return holds(r.cond);
    }

    static bool matches(const Rule& r, const Event& e)
    {

        if (r.when != e.when || polled(r.when) || r.when == When::Start || r.when == When::After) return false;

        // A custom when without an object matches its event from any object.
        const bool anyObject = r.when == When::Custom && r.object.empty();

        if ((!anyObject && r.object != e.object) || (!r.who.empty() && !e.who.empty() && r.who != e.who) || (r.when == When::Custom && r.custom != e.custom)) return false;

        const bool byValue = r.when == When::ObjectiveDone || r.when == When::ObjectiveFailed;

        return !byValue || r.value == e.value;
    }

    void fire(size_t i)
    {

        if (fired_[i] && !rules_[i].every) return;

        fired_[i] = true;
        run(i, 0);
    }

    // A rule's actions from one index on; a "wait" (top level only) parks the rest, a "stop" ends the run.
    void run(size_t i, size_t from)
    {

        const auto& acts = rules_[i].actions;

        for (size_t k = from; k < acts.size(); k++)
        {
            const auto& a = acts[k];

            if (a.kind == "wait")
            {
                pending_.push_back({ i, k + 1, std::strtof(paramOf(a, "seconds").c_str(), nullptr) });
                return;
            }

            if (!step(a)) return;
        }
    }

    // One action; false once a "stop" ends the rule's run.
    bool step(const Action& a)
    {

        if (a.kind == "stop") return false;

        if (a.kind == "if")
        {
            if (!holds(a.cond)) return true;

            for (const auto& b : a.body)
            {
                if (!step(b)) return false;
            }

            return true;
        }

        if (a.kind == "set" || a.kind == "add")
        {
            const double base = a.kind == "add" ? variableValue(paramOf(a, "variable")) : 0;
            const double amount = a.cond ? value(a.cond->atom) : (double)paramNumber(a, "value", 0);

            vars_[paramOf(a, "variable")] = std::clamp<double>(base + amount, INT32_MIN, INT32_MAX);

            return true;
        }

        // In float, as the stock scripts' countdowns are, so a stock countdown ends on the same frame.
        if (a.kind == "countDown")
        {
            const std::string name = paramOf(a, "variable");

            vars_[name] = (double)((float)variableValue(name) - dt_);

            return true;
        }

        if (a.kind == "songState" && script::variableName(paramOf(a, "value")))
        {
            Action sent = a;

            for (auto& p : sent.params)
            {
                if (p.key == "value") p.value = std::to_string(variable(paramOf(a, "value")));
            }

            if (exec_) exec_(sent);
            else out_.push_back(sent);

            return true;
        }

        if (a.kind == "run")
        {
            call(paramOf(a, "name"), std::strtof(paramOf(a, "after").c_str(), nullptr));
            return true;
        }

        if (exec_) exec_(a);
        else out_.push_back(a);

        return true;
    }

    std::vector<Rule> rules_;
    std::vector<bool> fired_, held_;
    std::vector<float> nextAt_;
    std::vector<Pending> pending_;
    std::vector<std::pair<std::string, float>> timers_;
    std::vector<Slot> slots_;
    std::vector<Event> queued_;
    std::vector<Action> out_;
    std::map<std::string, double> vars_;
    std::map<std::string, int> health_;
    std::vector<std::string> destroyed_, entered_;
    std::function<void(const Action&)> exec_;
    const Facts* facts_ = nullptr;
    float elapsed_ = 0;
    float dt_ = 0;
    int depth_ = 0;
    unsigned objDone_ = 0, objFailed_ = 0;
    bool started_ = false;
    bool slotsOn_ = false;
};

}
