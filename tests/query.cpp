// Standalone query regression tests. Link the application's query.obj and re2.lib.
#include "query.h"
#include <iostream>
#include <random>
#include <string>
#include <thread>
#include <vector>
using namespace std;

namespace {
#define CHECK(expr)                                                                                          \
    do {                                                                                                     \
        if (!(expr))                                                                                         \
            throw runtime_error(string(__FILE__) + ":" + to_string(__LINE__) + " " #expr);                   \
    } while (0)

template <class F> void fails(const char* prefix, F f) {
    try {
        f();
    } catch (const runtime_error& e) {
        CHECK(string_view(e.what()).starts_with(prefix));
        return;
    }
    throw runtime_error("expected exception");
}

Json single(string term, Json opts = Json::object()) {
    opts["rules"] = Json::array({{{"text", term}}});
    return opts;
}

void combinations() {
    CHECK(!Query(Json::object()).active());
    CHECK(!Query(single(" 　 \t")).active());
    CHECK(!Query(single("error", {{"sensitive", true}})).matches("ERROR"));
    CHECK(Query(single("  错误Error　")).matches("警告　错误ERROR!"));
    CHECK(Query(single("k")).matches("K"));
    CHECK(Query(single("i")).matches("İ"));
    CHECK(!Query(single("k", {{"wholeWord", true}})).matches("κ 准备 İ- K"));
    CHECK(Query(single("x")).find("İ x", 0, true)["start"] == 3);
    CHECK(Query(single("é")).matches("É"));
    CHECK(!Query(single("s")).matches("ſ"));
    CHECK(Query(single("ος")).matches("ΟΣ"));
    CHECK(!Query(single(string(210, 'x'))).matches(string(200, 'x')));
    CHECK(!Query(single(string(210, 'x'))).matches(string(199, 'x')));
    CHECK(Query(single("a.b", {{"wholeWord", true}})).matches("a.b:retry"));
    CHECK(!Query(single("a.b", {{"wholeWord", true}})).matches("axb:retry"));
    Query mixedFlags(Json::parse(
        R"({"rules":[{"text":"Case","sensitive":true},{"text":"xx|tt|fsd|fsdfs|fsdjhjj|osj|jiosjdf|154651|654561|sfsdfds","regex":true,"join":"all"},{"text":"log","wholeWord":true,"join":"all"}]})"));
    CHECK(mixedFlags.matches("Case TT log"));
    CHECK(!mixedFlags.matches("case TT log"));
    CHECK(!mixedFlags.matches("Case TT logging"));
    CHECK(mixedFlags.ranges("Case TT log").size() == 3);
    CHECK(Query(single(string(400, 'x') + "|END", {{"regex", true}})).matches("END"));
    const auto regex = Query(single(R"(err\d+)", {{"regex", true}, {"wholeWord", true}}));
    for (auto s : {"err1", " err01 ", "ERROR, ERR3!"})
        CHECK(regex.matches(s));
    for (auto s : {"失败err3", "err3四", "err3_abc", "1err3", "err3Ⅸ"})
        CHECK(!regex.matches(s));
    const Query literal(single("error", {{"wholeWord", true}}));
    CHECK(!literal.matches("errors error_code 错误error"));
    CHECK(literal.matches("ERROR: retry"));
    CHECK(Query(single("(a+)+$", {{"regex", true}})).matches(string(16384, 'a')));
    CHECK(!Query(single("(a+)+$", {{"regex", true}})).matches(string(16384, 'a') + "!"));
    CHECK(Query(single("^", {{"regex", true}})).matches(""));
    CHECK(Query(single("^", {{"regex", true}})).ranges("text").empty());
    fails("text0261", [] { Query q(single("[", {{"regex", true}})); });
    Json many = single("a");
    for (int i = 0; i < 30; ++i)
        many["rules"].push_back({{"text", "b"}});
    fails("text0123", [&] { Query q(many); });
    Json rules = Json::array({{{"text", "a"}},
                              {{"text", "["}, {"disabled", true}},
                              {{"text", "b"}, {"join", "any"}},
                              {{"text", "c"}, {"join", "all"}, {"negate", true}}});
    for (bool re : {true, false})
        for (bool word : {true, false}) {
            Query q({{"rules", rules}, {"regex", re}, {"wholeWord", word}, {"mode", "all"}});
            for (int bits = 0; bits < 8; ++bits) {
                string s;
                if (bits & 1)
                    s += "A ";
                if (bits & 2)
                    s += "B ";
                if (bits & 4)
                    s += "C ";
                CHECK(q.matches(s) == (bool(bits & 3) && !(bits & 4)));
            }
        }
    Query excluded({{"rules", Json::array({{{"text", "tmp"}, {"negate", true}}})}});
    CHECK(excluded.matches("root"));
    CHECK(!excluded.matches("root/TMP"));
}

void headers() {
    Query debug({{"level", "D"}});
    for (string s :
         {"12-04 12:34:56.123 123 456 I Tag: message",
          "2026-12-04 12:34:56.123456 1000 123 456 F Tag: message",
          "04-19 17:02:14.735 5394 5394 E A03200/test_server/testTag: msg", "I/ActivityManager( 585): ok",
          "D/Tag: ok", "A/Tag(123): assertion", "12-04 12:34:56.123 E/Tag(123): message",
          "12:34:56.123 123 D Tag: message", "2026-12-04T12:34:56.123+08:00 [WARNING] message",
          "[2026-12-04 12:34:56.123] [DEBUG] message",
          "2026-12-04 12:34:56.123 INFO [worker] app.Logger - message"})
        CHECK(debug.matches(s));
    for (string s : {"V/Tag: nope", "ERROR failed", "[ERROR] failed", "E/Tag without colon",
                     "12-04 25:34:56.123 123 456 E Tag: message", "13-04 12:34:56.123 123 456 E Tag: message",
                     "12-04 12:34:56.123 123 456 E    : message", "12-04 12:34:56.123 123 456 E missing-tag",
                     "[12:34:56.123 [ERROR] broken", "12:34:56.123] [ERROR] broken",
                     "12:34:56.123 [TRACE] trace", "prefix 12-04 12:34:56.123 123 456 E Tag: message"})
        CHECK(!debug.matches(s));
    // 跨午夜包含两端，旧的 PID/TID 字段不再影响命中。
    Json fields = {{"from", "23:00:00"}, {"until", "01:00:00"}, {"pid", {"42"}},
                   {"tid", {"87"}}, {"tidOr", true}};
    Query dimensions({{"fields", fields}});
    CHECK(dimensions.matches("12-09 23:00:00.123 42 1 I App: ok"));
    CHECK(dimensions.matches("2026-12-09 01:00:00.999 1 87 I App: ok"));
    CHECK(!dimensions.matches("12:00:00.000 42 87 I App: no"));
    CHECK(dimensions.matches("00:00:00.000 87 42 I App: ok"));
    CHECK(!dimensions.matches("no timestamp"));
    Query byPid({{"pid", "1200"}});
    CHECK(!byPid.matches("message mentions 1200"));
    CHECK(byPid.matches("12-09 10:20:30.123  1200  1201 D App: ERROR beta"));
    CHECK(byPid.matches("12-09 10:20:30.123  1200  1201 D/App: ERROR beta"));
    CHECK(!byPid.matches("10:20:30.123  1200  1201 D/App: ERROR beta"));
    Query combined(single("beta", {{"pid", 1200}, {"level", "E"}}));
    CHECK(!combined.matches("10:20:30.123  1200  1201 D App: ERROR beta"));
    CHECK(!combined.matches("10:20:30.123  1201  1200 E App: ERROR beta"));
    CHECK(combined.matches("10:20:30.123  1200  1201 E App: ERROR beta"));
    CHECK(!combined.matches("10:20:30.123  1200  1201 E App: ERROR"));
    // PID 之间取并集，级别与关键词仍约束整条日志。不能把线程号或正文当成 PID。
    Query multi(single("beta", {{"pids", {"1200", 15, 15}}, {"level", "E"}}));
    CHECK(multi.matches("10:20:30.123  1200  1201 E App: beta"));
    CHECK(multi.matches("12-09 10:20:30.123  15  1201 E App: beta"));
    CHECK(!multi.matches("10:20:30.123  150  15 E App: 1200 beta"));
    CHECK(!multi.matches("10:20:30.123  15  1201 D App: beta"));
    CHECK(!multi.matches("10:20:30.123  15  1201 E App: other"));
    auto ids = Query::processIds({{"pids", {0, "x", 1, "1", 2, 3, 4, 5, 6, 7, 8, 9, 10, 11}}});
    CHECK(ids.size() == 10 && ids.front() == "1" && ids.back() == "10");
}

void positions() {
    Query q({{"query", "中a"}, {"options", {{"scope", "word"}}}});
    string s = "😀中A! 中a  中A";
    CHECK((q.find(s, 0, true) == Json{{"start", 2}, {"end", 4}}));
    CHECK((q.find(s, 3, true) == Json{{"start", 6}, {"end", 8}}));
    CHECK((q.find(s, 10, false) == Json{{"start", 6}, {"end", 8}}));
    CHECK((q.find(s, 11, false) == Json{{"start", 10}, {"end", 12}}));
    CHECK(q.find(s, 11, true).is_null());
    CHECK(q.find(s, 2, false).is_null());
    Query overlap({{"regex", true},
                   {"rules", Json::array({{{"text", "er"}, {"color", "#112233"}},
                                          {{"text", "error"}, {"color", "#abcdef"}},
                                          {{"text", "retry"}, {"negate", true}},
                                          {{"text", "retry"}, {"disabled", true}}})}});
    auto r = overlap.ranges("😀ERROR retry Error");
    CHECK((r.size() == 2 && r[0] == Json{{"start", 2}, {"end", 7}, {"color", "#abcdef"}}));
    CHECK((r[1] == Json{{"start", 14}, {"end", 19}, {"color", "#abcdef"}}));
    CHECK(overlap.ranges("error error", 1).size() == 1);
    CHECK(Query(single("x")).ranges("x").is_null());
    Json data = {{"query", " "}, {"rows", Json::array({{{"id", 4}, {"text", "hello   bye"}}})}};
    CHECK(Query::findPage(data)["matches"].size() == 3);
    data["options"] = {{"scope", "line"}};
    CHECK(Query::findPage(data)["matches"].empty());
    data["query"] = "hello   bye";
    CHECK(Query::findPage(data)["matches"].size() == 1);
    data["query"] = "a";
    data["options"] = Json::object();
    data["rows"][0]["text"] = string(10001, 'a');
    auto cap = Query::findPage(data);
    CHECK(cap["matches"].size() == 10000 && cap["truncated"] == true);
    fails("text0152", [] { Query q({{"query", string(65537, 'a')}}); });
    fails("text0151", [&] {
        data["rows"][0]["text"] = string(17001, 'a');
        Query::findPage(data);
    });
}

void randomLiterals() {
    mt19937 random(52757);
    auto word = [&](size_t n) {
        string result;
        static constexpr string_view alphabet = "aBbA@_-[hH0123>";
        for (size_t i = 0; i < n; ++i)
            result += alphabet[random() % alphabet.size()];
        return result;
    };
    auto lower = [](string s) {
        for (auto& c : s)
            if (c >= 'A' && c <= 'Z')
                c += 32;
        return s;
    };
    for (size_t n = 1; n < 128; ++n) {
        auto term = word(n % 11 + 1);
        Query q(single(term));
        for (size_t i = 0; i < 80; ++i) {
            auto text = word(n);
            if (i % 3)
                text.insert(random() % (n + 1), term);
            auto pos = lower(text).find(lower(term));
            CHECK(q.matches(text) == (pos != string::npos));
            auto found = q.find(text, 0, true);
            if (pos == string::npos)
                CHECK(found.is_null());
            else
                CHECK(found["start"] == pos && found["end"] == pos + term.size());
        }
    }
}

void parallel() {
    const Query q(single("错[误字]", {{"regex", true}}));
    vector<jthread> workers;
    for (int n = 0; n < 8; ++n)
        workers.emplace_back([&] {
            for (int i = 0; i < 3000; ++i) {
                CHECK(q.matches("错误：连接失败"));
                CHECK(!q.matches("连接成功"));
                CHECK(q.find("😀错字", 0, true)["start"] == 2);
            }
        });
}

// Optional differential test. One request per compiled set of rules avoids
// both a process per line and any test-only code in the shipped application.
void compare() {
    ios::sync_with_stdio(false);
    string line;
    while (getline(cin, line)) {
        auto data = Json::parse(line);
        Query q(data.at(0));
        Json results = Json::array();
        for (const auto& row : data.at(1)) {
            const auto& text = row.get_ref<const string&>();
            results.push_back(Json::array({q.matches(text), q.ranges(text), q.find(text, 0, true)}));
        }
        cout << results.dump() << '\n';
    }
}
} // namespace

int main(int argc, char* argv[]) {
    try {
        if (argc == 2 && string_view(argv[1]) == "--compare") {
            compare();
            return 0;
        }
        combinations();
        headers();
        positions();
        randomLiterals();
        parallel();
    } catch (const exception& e) {
        cerr << e.what() << endl;
        return 1;
    }
    cout << "Query tests passed\n";
}
