// 在临时项目中验证索引复用、查询和实时采集，并记录大文件扫描与读取耗时。
#include "engine.h"
#include <windows.h>
#include <atomic>
#include <fstream>
#include <future>
#include <iostream>
#include <thread>

using namespace std;
namespace fs = std::filesystem;
#define CHECK(expr)                                                                                          \
    do {                                                                                                     \
        if (!(expr))                                                                                         \
            throw runtime_error("line " + to_string(__LINE__) + ": " #expr);                                 \
    } while (false)

namespace {
struct Fixture {
    fs::path dir = fs::temp_directory_path() / (L"LogCatch-native-test-" + to_wstring(GetCurrentProcessId()) +
                                                L"-" + to_wstring(GetTickCount64()));
    fs::path project = dir / L"project";

    Fixture() { CHECK(fs::create_directory(dir)); }

    ~Fixture() {
        error_code ec;
        fs::remove_all(dir, ec);
    }
};

string utf8(const fs::path& p) {
    auto s = p.u8string();
    return string((const char*)s.data(), s.size());
}

string read(const fs::path& p) {
    ifstream f(p, ios::binary);
    return {istreambuf_iterator<char>(f), {}};
}

void write(const fs::path& p, string_view s, bool append = false) {
    ofstream f(p, ios::binary | (append ? ios::app : ios::trunc));
    CHECK(f.write(s.data(), s.size()));
}

Json wait(Engine& e) {
    for (int tries = 0; tries < 30000; ++tries) {
        auto s = e.call("stats");
        if (s.at("indexing") == false) {
            if (s.at("error") != "")
                throw runtime_error(s.dump());
            return s;
        }
        this_thread::sleep_for(1ms);
    }
    throw runtime_error("index timeout");
}

Json rule(const string& word) {
    return {{"rules", Json::array({Json{{"text", word}}})}, {"mode", "any"}};
}

const Json hit = {{"filtered", true}};

void fileCases() {
    Fixture t;
    auto a = t.dir / L"中文 日志.log", b = t.dir / L"first.log", c = t.dir / L"other.txt";
    auto output = t.dir / L"exported.txt";
    write(a, "\xef\xbb\xbf"
             "2026-12-04 12:00:03.000 I/Tag: ERROR 三\r\n\n2026-12-04 12:00:01.000 I/Tag: one\n");
    write(b, "2026-12-04T12:00:02.123 I/Tag: two\nerror   test");
    write(c, "last file\n");
    Json paths = {{"paths", Json::array({utf8(c), utf8(a), utf8(b)})}};
    Json row;
    {
        Engine e(t.project, {});
        // 无法打开的设备路径和丢失文件不影响其余来源。
        e.call("files", {{"paths", Json::array({utf8(t.dir / L"NUL"), utf8(a), utf8(t.dir / L"gone.log")})}});
        CHECK(wait(e)["total"] == 3);
        CHECK(e.call("stats").at("files").size() == 1);
        e.call("rules", rule("error"));
        e.call("files", paths);
        CHECK(wait(e)["total"] == 6);
        auto rows = e.call("page")["rows"];
        CHECK(rows[0]["file"] == utf8(b) && rows[1]["text"] == "error   test");
        CHECK(rows[2]["text"] == "2026-12-04 12:00:03.000 I/Tag: ERROR 三");
        CHECK(rows[3]["text"] == "");
        CHECK(rows[5]["file"] == utf8(c));
        // AND/OR 只改变组合结果，独立行数不受短路影响。
        auto pair = rule("error");
        pair["countKeywords"] = true;
        pair["rules"].push_back({{"text", "Tag"}, {"join", "all"}});
        e.call("rules", pair);
        auto counts = wait(e);
        CHECK(counts["matched"] == 1 && counts["ruleCounts"] == Json::array({2, 3}));
        pair["rules"][1]["join"] = "any";
        e.call("rules", pair);
        counts = wait(e);
        CHECK(counts["matched"] == 4 && counts["ruleCounts"] == Json::array({2, 3}));
        pair["countKeywords"] = false;
        e.call("rules", pair);
        counts = wait(e);
        CHECK(counts["matched"] == 4 && counts["ruleCounts"].empty());
        // 文件筛选按完整路径生效，内容条件在选中文件内继续匹配。
        e.call("rules", {{"sourceFile", utf8(a)}});
        wait(e);
        CHECK(e.call("page", hit)["count"] == 3);
        e.call("rules", {{"sourceFiles", Json::array({utf8(a), utf8(b), utf8(b)})}});
        wait(e);
        CHECK(e.call("page", hit)["count"] == 5);
        auto scoped = rule("error");
        scoped["sourceFile"] = utf8(b);
        e.call("rules", scoped);
        wait(e);
        CHECK(e.call("page", hit)["count"] == 1);
        e.call("rules", rule("error"));
        wait(e);
        CHECK(e.call("page", hit)["count"] == 2);
        CHECK(e.call("locate", {{"direction", "next"}, {"line", 1}})["id"] == 2);
        CHECK(e.call("locate", {{"direction", "prev"}, {"line", 5}})["id"] == 3);
        CHECK(e.call("find-global", {{"query", "ERROR"}, {"anchor", 2}, {"offset", 1}})["match"]["id"] == 3);
        CHECK(e.call("find-global",
                     {{"query", "ERROR"}, {"anchor", 2}, {"offset", 0}, {"direction", -1}})["match"]["id"] ==
              3);
        CHECK(e.call("find-global", {{"query", "ERROR test"}})["whitespaceMismatch"] == true);
        CHECK(e.call("find-global", {{"query", "test"}, {"filtered", true}})["match"]["start"] == 8);
        CHECK(e.call("find-global", {{"query", "one"}, {"filtered", true}})["match"] == nullptr);
        e.call("export-all", {{"destination", utf8(output)}, {"filtered", true}});
        CHECK(read(output) == "error   test\r\n\xef\xbb\xbf"
                              "2026-12-04 12:00:03.000 I/Tag: ERROR 三\r\n");
        // 时间筛选保留续行，分卷按首行时间命名，重复导出不覆盖。
        Json options = {{"destination", utf8(output)},
                        {"autoName", true},
                        {"partBytes", 40},
                        {"from", 1796256000000ULL},
                        {"to", 1796515200000ULL}};
        auto parts = e.call("export-all", options);
        CHECK(parts["count"] == 5 && parts["parts"] >= 3);
        auto single = options;
        single["filtered"] = true;
        single["partBytes"] = 0;
        CHECK(e.call("export-all", single)["count"] == 1);
        single["from"] = 1796515200001ULL;
        CHECK(e.call("export-all", single)["parts"] == 0);
        CHECK(fs::exists(t.dir / L"2026-12-04_12-00-02-123.log"));
        e.call("export-all", options);
        CHECK(fs::exists(t.dir / L"2026-12-04_12-00-02-123_1.log"));
        bool refused = false;
        try {
            e.call("export-all", {{"destination", utf8(a)}});
        } catch (...) {
            refused = true;
        }
        CHECK(refused);
        row = rows[2];
        e.call("annotations", {{"key", row["noteKey"]}, {"text", "note 1"}, {"row", row}});
        e.call("annotation-style",
               {{"key", row["noteKey"]},
                {"value", {{"line", "elbow"}, {"dx", 20}, {"dy", 33}, {"dotColor", "#123456"}}}});
        CHECK(e.call("annotation-default")["dotColor"] == "#123456");
        CHECK(e.call("annotation-jump", {{"key", row["noteKey"]}})["row"]["id"] == 3);
        e.call("files", paths);
        CHECK(wait(e)["cacheReuse"] == "完整复用");
        CHECK(e.call("page", hit)["count"] == 2);
    }
    {
        write(b, " extended\nERROR again", true);
        Engine e(t.project, {});
        e.call("rules", rule("error"));
        e.call("files", paths);
        CHECK(wait(e)["cacheReuse"] == "增量更新");
        CHECK(e.call("page")["rows"][1]["text"] == "error   test extended");
        CHECK(e.call("page", hit)["count"] == 3);
        CHECK(e.call("annotation-jump", {{"key", row["noteKey"]}})["row"]["id"] == 4);
        CHECK(e.call("annotation-list")["notes"].size() == 1);
        e.call("rules", rule("last"));
        wait(e);
        CHECK(e.call("page", hit)["count"] == 1);
        auto recolored = rule("last");
        recolored["rules"][0]["color"] = "#ff44ff";
        e.call("rules", recolored);
        CHECK(e.call("stats")["indexing"] == false);
        CHECK(e.call("page", hit)["count"] == 1);
        write(a, "replacement");
        e.call("files", paths);
        CHECK(wait(e)["cacheReuse"] == "重建索引");
        CHECK(e.call("annotation-list")["notes"].empty());
        CHECK(e.call("page")["count"] == 5);
        e.call("rules", {{"rules", Json::array()}});
        CHECK(e.call("page", hit)["count"] == 0);
        e.call("clear");
        CHECK(read(a) == "replacement");
    }
}

// 滚动回收跨多个块，重开项目后仍能查询和追加。
void rollingCases() {
    Fixture t;
    uint64_t left{};
    {
        Engine e(t.project, {});
        auto q = rule("error");
        q["countKeywords"] = true;
        e.call("rules", q);
        wait(e);
        vector<string> batch(6000, "ERROR" + string(1024, 'a'));
        e.ingest(batch);
        e.call("trim-live", {{"bytes", 3000000}});
        auto stats = wait(e);
        left = stats.at("total");
        CHECK(left && left < batch.size() && stats["matched"] == left);
        CHECK(stats["evicted"] == batch.size() - left);
        CHECK(stats["ruleCounts"] == Json::array({left}));
        CHECK(stats["bytes"] == left * batch.front().size());
    }
    Engine e(t.project, {});
    e.call("rules", rule("error"));
    CHECK(wait(e)["matched"] == left);
    e.ingest({"new ERROR"});
    CHECK(wait(e)["matched"] == left + 1);
    CHECK(wait(e)["latestId"] == 6001);
}

void liveCases() {
    Fixture t;
    {
        Engine e(t.project, {});
        e.call("rules", rule("error"));
        e.ingest({"中文 ERROR", "second", "third ERROR"});
        auto r = e.call("page")["rows"][0];
        CHECK(r["noteKey"] == "07ebeff270b7d41741e04f24d889debb0b49cc2bc1cd9024da273cad3fd7b279");
        e.call("annotations", {{"key", r["noteKey"]}, {"text", "中文备注"}, {"row", r}});
        CHECK(e.call("page", hit)["count"] == 2);
        vector<string> batch(500);
        for (int i = 0; i < 500; ++i)
            batch[i] = i % 2 ? "Network request" : "network failure ERROR";
        for (int i = 0; i < 500; ++i)
            e.ingest(batch);
        CHECK(e.call("page", hit)["count"] == 125002);
        auto rev = e.call("rules", rule("Network"))["revision"];
        for (int i = 0; i < 4; ++i)
            e.ingest(batch);
        CHECK(wait(e)["total"] == 252003);
        CHECK(e.call("page", hit)["count"] == 252000);
        CHECK(e.call("page", {{"page", "last"}, {"size", 50}})["rows"].back()["id"] == 252003);
        auto cleared = e.call("clear-range", {{"scope", "current"}, {"ids", {1, 3}}, {"revision", rev}});
        CHECK(cleared["removed"] == 2);
        CHECK(e.call("annotations").empty());
        CHECK(e.call("locate", {{"edge", "oldest"}})["id"] == 2);
        CHECK(e.call("locate", {{"line", 103}, {"size", 50}, {"filtered", true}})["page"] == 2);
        CHECK(e.call("locate", {{"line", 104}, {"size", 50}, {"filtered", true}})["page"] == 3);
        auto c = e.call("clear-range", {{"scope", "range"},
                                        {"from", 2},
                                        {"to", 4},
                                        {"size", 50},
                                        {"filtered", true},
                                        {"revision", cleared["revision"]}});
        CHECK(c["removed"] == 150);
        CHECK(e.call("page", hit)["count"] == 251850);
        e.ingest({"network after deletion"});
    }
    {
        Engine e(t.project, {});
        CHECK(e.call("stats")["total"] == 251852);
        e.call("rules", rule("network"));
        wait(e);
        CHECK(e.call("page", hit)["count"] == 251851);
        CHECK(e.call("page", {{"page", "last"}})["rows"].back()["text"] == "network after deletion");
        CHECK(e.call("find-global", {{"query", "after deletion"}})["match"]["id"] == 252004);
        e.call("clear");
        CHECK(e.call("stats")["total"] == 0);
        e.call("rules", rule("error"));
        auto packet = e.call("ingest", {{"lines", {"ERROR first", "error 2", "error 3", "error 4"}}});
        CHECK(packet.at("hits").size() == 3);
        CHECK(packet.at("hits")[0]["id"] == 2);
        CHECK(packet.at("hits")[2]["text"] == "error 4");
    }
}

// 追加时保留完整文件顺序；实时块与本地块共同参与检索，标注按原始来源跟随行号变化。
void mixedProject() {
    Fixture t;
    const auto early = t.dir / L"early.log", late = t.dir / L"late.log", newest = t.dir / L"append.log";
    const auto out = t.dir / L"mixed-export.log";
    string earlyText = "2026-12-04 12:00:01.000 ERROR early",
           laterText = "2026-12-04 12:00:03.000 ERROR late";
    string liveFirst = "2026-12-04 12:00:02.000 ERROR live", liveLast = "2026-12-04 12:00:09.000 live last";
    write(early, earlyText + "\r\ncontinuation\n");
    write(late, laterText);
    write(newest, "2026-12-04 12:00:00.000 inserted first\n");
    Json request = {{"paths", {utf8(late), utf8(early)}}, {"includeLive", true}, {"query", rule("error")}};
    Json key;
    {
        Engine e(t.project, {});
        CHECK(e.call("stats").at("includeLive") == false);
        e.ingest({liveFirst, "remove me", liveLast});
        e.call("clear-range", {{"scope", "current"}, {"ids", Json::array({2})}, {"revision", 0}});
        auto old = e.call("page").at("rows").back();
        CHECK(old.at("id") == 3);
        key = old.at("noteKey");
        e.call("annotations", {{"key", key}, {"text", "实时标注"}, {"row", old}});
        CHECK(e.call("stats").at("includeLive") == true);
        e.call("cancel-query");
        e.call("files", request);
        auto s = wait(e);
        CHECK(s.at("fileMode") == true && s.at("includeLive") == true);
        CHECK(s.at("files") == Json::array({utf8(early), utf8(late)}));
        CHECK(s.at("progress") == s.at("bytes"));
        CHECK(s.at("total") == 5 && s.at("matched") == 3);
        auto rows = e.call("page").at("rows");
        CHECK(rows[0]["text"] == earlyText && rows[1]["text"] == "continuation");
        CHECK(rows[2]["text"] == liveFirst && rows[3]["text"] == liveLast);
        CHECK(rows[3]["id"] == 4 && rows[3]["liveId"] == 3 && rows[3]["noteKey"] == key);
        CHECK(rows[4]["text"] == laterText);
        CHECK(e.call("annotation-jump", {{"key", key}}).at("row").at("id") == 4);
        CHECK(e.call("locate", {{"direction", "prev"}, {"line", 5}}).at("id") == 3);
        CHECK(e.call("find-global", {{"query", "live"}, {"filtered", true}}).at("match").at("id") == 3);
        CHECK(e.call("export-all", {{"destination", utf8(out)}}).at("count") == 5);
        CHECK(read(out) == earlyText + "\r\ncontinuation\r\n" + liveFirst + "\r\n" + liveLast + "\r\n" +
                               laterText + "\r\n");
        e.call("rules", rule("live"));
        CHECK(wait(e).at("matched") == 2);
        CHECK(e.call("page", hit).at("rows").back().at("id") == 4);

        request["paths"].push_back(utf8(newest));
        request["query"] = rule("live");
        e.call("files", request);
        s = wait(e);
        CHECK(s.at("cacheReuse") == "增量更新" && s.at("total") == 6 && s.at("matched") == 2);
        CHECK(e.call("page").at("rows").front().at("file") == utf8(newest));
        CHECK(e.call("annotation-jump", {{"key", key}}).at("row").at("id") == 5);
    }
    {
        Engine e(t.project, {});
        e.call("files", request);
        auto s = wait(e);
        CHECK(s.at("cacheReuse") == "完整复用" && s.at("total") == 6 && s.at("matched") == 2);
        CHECK(e.call("annotation-jump", {{"key", key}}).at("row").at("id") == 5);
        e.call("live");
        s = wait(e);
        CHECK(s.at("fileMode") == false && s.at("files").empty() && s.at("total") == 2);
        CHECK(e.call("annotation-jump", {{"key", key}}).at("row").at("id") == 3);
        e.ingest({"another live line"});
        CHECK(e.call("stats").at("latestId") == 4);
        e.call("files", request);
        CHECK(wait(e).at("matched") == 3);
        CHECK(e.call("export-all", {{"destination", utf8(out)}, {"filtered", true}}).at("count") == 3);
        CHECK(read(out) == liveFirst + "\r\n" + liveLast + "\r\nanother live line\r\n");
        e.call("clear");
        CHECK(e.call("stats").at("includeLive") == false);
        CHECK(read(late) == laterText);
    }
}

void concurrentLive() {
    Fixture t;
    Engine e(t.project, {});
    vector<string> lines(256);
    for (size_t i = 0; i < lines.size(); ++i)
        lines[i] = i % 2 ? "OK 处理完毕" : "ERROR 连接失败";
    for (int i = 0; i < 400; ++i)
        e.ingest(lines);
    auto capture = async(launch::async, [&] {
        for (int i = 0; i < 800; ++i) {
            e.ingest(lines);
            if (!(i % 40))
                this_thread::sleep_for(1ms);
        }
    });
    for (int i = 0; i < 40; ++i) {
        string term = i % 2 ? "OK" : "ERROR";
        auto result = e.call("rules", rule(term));
        auto page = e.call("page", {{"filtered", true}, {"page", "last"}, {"size", 50}});
        CHECK(page.at("revision") == result.at("revision"));
        for (const auto& row : page.at("rows"))
            CHECK(row.at("text").get<string>().starts_with(term));
        auto all = e.call("page", {{"page", "last"}, {"size", 50}});
        CHECK(all.at("rows").back().at("id") == all.at("count"));
    }
    capture.get();
    CHECK(wait(e).at("total") == 1200 * 256);
    CHECK(e.call("page", hit).at("count") == 1200 * 128);
    CHECK(e.call("find-global", {{"query", "处理完毕"}, {"filtered", true}}).at("match").at("id") == 2);
}

void boundaries() {
    Fixture t;
    auto file = t.dir / L"test.log";
    string huge(2 * 1024 * 1024 - 1, 'x');
    string raw = huge + "\n\nneedle\n" + huge + huge + "\nlast";
    write(file, raw);
    Json paths = {{"paths", {utf8(file)}}};
    Engine e(t.project, {});
    e.call("files", paths);
    CHECK(wait(e)["total"] == 5);
    auto rows = e.call("page")["rows"];
    CHECK(rows[0]["text"].get<string>().ends_with(" …[单行已截断]"));
    CHECK(rows[1]["text"] == "");
    CHECK(rows[2]["text"] == "needle");
    CHECK(rows[4]["text"] == "last");
    auto destination = t.dir / L"out.log";
    e.call("export-all", {{"destination", utf8(destination)}});
    CHECK(read(destination) == huge + "\r\n\r\nneedle\r\n" + huge + huge + "\r\nlast\r\n");
    write(file, " plus\n", true);
    e.call("files", paths);
    CHECK(wait(e)["cacheReuse"] == "增量更新");
    CHECK(e.call("page")["rows"][4]["text"] == "last plus");
    write(file, "\n\nalpha\nERROR\nend\n");
    e.call("files", paths);
    CHECK(wait(e)["cacheReuse"] == "重建索引");
    auto regex = rule("err(or)");
    regex["regex"] = true;
    e.call("rules", regex);
    wait(e);
    auto one = e.call("page", hit);
    CHECK(one["count"] == 1 && one["rows"][0]["highlights"][0]["end"] == 5);
    e.call("clear");
    write(t.project / L"lines.idx", "incomplete");
    e.call("files", paths);
    CHECK(wait(e)["total"] == 5);
    CHECK(e.call("page", hit)["count"] == 1);
}

// 从完整索引复制。中文、跨块长行和命中结果都不能以屏幕预览代替。
// 批量标注不覆盖手工内容，无描述不生效，同一行多条命中合并，取消不落盘。
void testFavoriteMarks() {
    Fixture t;
    auto path = t.dir / L"mark.log";
    write(path, "manual ERROR\nWARN 1\nERROR 2\nignore\n");
    {
        Engine e(t.project, {});
        e.call("files", {{"paths", {utf8(path)}}});
        auto rev = wait(e).at("revision");
        auto rows = e.call("page").at("rows");
        auto key = [&](int i) { return rows.at(i).at("noteKey").get<string>(); };
        e.call("annotations", {{"key", key(0)}, {"row", rows[0]}, {"text", "manual"}});
        auto a = rule("ERROR"), b = rule("2"), c = rule("ignore");
        a["description"] = "error";
        b["description"] = "second";
        c["description"] = " ";
        Json request = {{"items", {a, b, c, a}}, {"revision", rev}, {"ticket", e.call("mark-ticket")}};
        e.call("mark-cancel");
        CHECK(e.call("mark-favorites", request).at("cancelled") == true);
        CHECK(e.call("annotations").size() == 1);
        request["ticket"] = e.call("mark-ticket");
        auto result = e.call("mark-favorites", request);
        CHECK(result.at("added") == 1 && result.at("skipped") == 1);
        auto notes = e.call("annotations");
        CHECK(notes.at(key(0)) == "manual" && notes.at(key(2)) == "error\nsecond");
        CHECK(notes.size() == 2);
        CHECK(e.call("mark-favorites", request).at("added") == 0);
        Json conversion = {{"row", rows[0]},
                           {"key", key(0)},
                           {"text", "1 MB"},
                           {"appendConversion", true},
                           {"revision", rev}};
        e.call("annotations", conversion);
        CHECK(e.call("annotations", conversion).at(key(0)) == "manual\n1 MB");
    }
    Engine restored(t.project, {});
    CHECK(restored.call("annotations").size() == 2);
}

void testCopyRange() {
    Fixture t;
    Engine e(t.project, {});
    auto path = t.dir / L"copy.log";
    string longLine = string(140000, 'a') + "尾";
    write(path, "甲乙ERROR\r\n" + longLine + "\nERROR丙\n");
    e.call("files", {{"paths", {utf8(path)}}});
    wait(e);
    e.call("rules", rule("error"));
    auto stats = wait(e);
    Json request = {{"revision", stats.at("revision")}, {"start", 0}, {"end", 3}};
    CHECK(e.call("copy-range", request) == "甲乙ERROR\r\n" + longLine + "\r\nERROR丙");
    request.update({{"filtered", true}, {"end", 2}, {"from", 1}, {"to", 3}});
    CHECK(e.call("copy-range", request) == "乙ERROR\r\nERR");
    // 逐字比对多个虚拟窗口之外的行，不能只验证前端传递的数量。
    string many;
    for (int i = 0; i < 100000; ++i) {
        if (i)
            many += "\r\n";
        many += "日志 " + std::to_string(i);
    }
    auto full = t.dir / L"full.log";
    write(full, many);
    e.call("files", {{"paths", {utf8(full)}}});
    CHECK(e.call("copy-range", {{"revision", wait(e).at("revision")}, {"end", 100000}}) == many);
    auto large = t.dir / L"limit.log";
    write(large, string(32 * 1024 * 1024 + 1, 'b'));
    e.call("files", {{"paths", {utf8(large)}}});
    CHECK(e.call("copy-range", {{"revision", wait(e).at("revision")}, {"end", 1}}) == false);
}

void benchmark(int millions) {
    Fixture t;
    string first =
        "2026-12-04 12:00:03.000  1234  5678 I/Network: normal response success 200 duration=44 中文日志\n";
    string err = "2026-12-04 12:00:03.000  1234  5678 E/Network: request ERROR duration=21 中文日志\n";
    string batch;
    for (int i = 0; i < 10000; ++i)
        batch += i % 100 ? first : err;
    auto path = t.dir / L"benchmark.log";
    {
        ofstream f(path, ios::binary);
        for (int i = 0; i < millions * 100; ++i)
            CHECK(f.write(batch.data(), batch.size()));
    }
    Json paths = {{"paths", {utf8(path)}}};
    Engine e(t.project, {});
    auto timed = [&](const char* label, const char* action, Json data) {
        auto t0 = chrono::steady_clock::now();
        e.call(action, data);
        auto s = wait(e);
        auto ms = chrono::duration<double, milli>(chrono::steady_clock::now() - t0).count();
        CHECK(s["total"] == millions * 1000000);
        cout << label << ": " << ms << " ms, " << s["total"] << " rows, " << s["bytes"] << " bytes\n";
        return s;
    };
    timed("initial index", "files", paths);
    timed("case-insensitive ERROR", "rules", rule("error"));
    CHECK(e.call("page", hit)["count"] == millions * 10000);
    auto stats = timed("reopen same query", "files", paths);
    CHECK(stats["cacheReuse"] == "完整复用");
    CHECK(e.call("page", hit)["count"] == millions * 10000);
    auto before = chrono::steady_clock::now();
    for (int i = 0; i < 50; ++i) {
        auto rows = e.call("page", {{"page", i * 80 + 1}, {"size", 200}});
        CHECK(rows["rows"].size() == 200);
    }
    cout << "200-row page (mean, includes JSON objects and row keys): "
         << chrono::duration<double, milli>(chrono::steady_clock::now() - before).count() / 50 << " ms\n";
    // 标注独立扫描，在上限内批量落盘，不应影响命中窗口。
    if (millions == 1) {
        auto favorite = rule("ERROR");
        favorite["description"] = "Request error";
        auto t0 = chrono::steady_clock::now();
        auto marked = e.call("mark-favorites", {{"revision", stats.at("revision")},
                                                {"items", Json::array({favorite})},
                                                {"ticket", e.call("mark-ticket")}});
        CHECK(marked.at("added") == 10000 && !marked.at("limited").get<bool>());
        cout << "Mark 10,000 of 1,000,000 rows, including save: "
             << chrono::duration<double, milli>(chrono::steady_clock::now() - t0).count() << " ms\n";
        CHECK(e.call("page", hit)["count"] == 10000);
        const auto annotations = e.call("annotation-list", {{"compact", true}});
        CHECK(annotations.at("contexts").size() == 10000);
        Json keys = Json::array();
        for (const auto& entry : annotations.at("notes").items())
            keys.push_back(entry.key());
        CHECK(e.call("annotation-delete", {{"keys", keys}}) == 10000);
        CHECK(e.call("annotations").empty());
        CHECK(e.call("annotation-list").at("contexts").empty());
        CHECK(e.call("annotation-style").size() == 1);
    }
    e.call("rules", rule("Network"));
    e.call("cancel-query");
    CHECK(wait(e)["total"] == millions * 1000000);
    CHECK(e.call("page", hit)["count"] == 0);
    // 停止重建后再次提交同一查询，不能复用被取消的部分结果。
    e.call("rules", rule("duration=21"));
    e.call("cancel-files");
    e.call("rules", rule("duration=21"));
    CHECK(wait(e)["total"] == millions * 1000000);
    CHECK(e.call("page", hit)["count"] == millions * 10000);
    // 界面的加载取消顺序。下一次有效搜索应能重新建立完整索引。
    e.call("clear");
    e.call("files", paths);
    e.call("cancel-files");
    auto stopped = e.call("stats");
    e.call("cancel-query");
    auto canceled = e.call("stats");
    CHECK(canceled.at("indexing") == false && canceled.at("scanning") == false);
    CHECK(canceled.at("total") == stopped.at("total"));
    CHECK(e.call("page", hit)["count"] == 0);
    e.call("rules", rule("duration=21"));
    CHECK(wait(e)["total"] == millions * 1000000);
    CHECK(e.call("page", hit)["count"] == millions * 10000);
    auto task = async(launch::async, [&] {
        try {
            e.call("find-global", {{"channel", "test"}, {"query", "absent"}, {"options", {{"regex", true}}}});
        } catch (const exception& e) {
            return string(e.what()) == "text0153";
        }
        return false;
    });
    while (task.wait_for(1ms) != future_status::ready)
        e.call("find-cancel", {{"channel", "test"}});
    CHECK(task.get());
}
} // namespace

int main(int argc, char** argv) {
    try {
        fileCases();
        liveCases();
        rollingCases();
        mixedProject();
        testFavoriteMarks();
        testCopyRange();
        concurrentLive();
        boundaries();
        benchmark(argc > 1 ? clamp(atoi(argv[1]), 1, 30) : 1);
        cout << "Engine tests passed\n";
    } catch (const exception& e) {
        cerr << e.what() << '\n';
        return 1;
    }
}
