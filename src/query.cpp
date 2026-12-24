// 将搜索条件编译为逐行匹配器，供后台筛选、界面高亮和窗口查找共用。
#include "query.h"

#include <sdkddkver.h>
#include <icu.h>
#include <re2/re2.h>
#include <algorithm>
#include <bit>
#include <emmintrin.h>
#include <string>
#include <vector>
#include <unordered_set>
#pragma comment(lib, "icuuc.lib")

namespace {
using std::string;
using View = std::string_view;
using re2::RE2;
using re2::StringPiece;
constexpr View levels = "VDIWEF";

size_t utf16(View text) {
    size_t n = 0;
    for (unsigned char b : text) {
        n += (b & 0xc0) != 0x80;
        n += b >= 0xf0;
    }
    return n;
}

// UTF-8 输入的真实字符边界，避免截断一半中文字符。
View prefix(View s, int units) {
    int i = 0, n = int(s.size());
    while (i < n && units > 0) {
        int start = i;
        UChar32 cp;
        U8_NEXT(s.data(), i, n, cp);
        units -= cp > 0xffff ? 2 : 1;
        if (units < 0)
            return s.substr(0, start);
    }
    return s.substr(0, i);
}

bool whitespace(UChar32 ch) {
    return ch == 0xfeff || (ch != 0x85 && u_isUWhiteSpace(ch));
}

View trimmed(View s) {
    int i = 0, n = int(s.size()), first = -1, last = 0;
    while (i < n) {
        int start = i;
        UChar32 cp;
        U8_NEXT(s.data(), i, n, cp);
        if (whitespace(cp))
            continue;
        if (first == -1)
            first = start;
        last = i;
    }
    return first < 0 ? View{} : s.substr(first, last - first);
}

// 非 ASCII 大小写映射和 JS toLowerCase 一样使用无区域偏好的 Unicode 小写，
// 不能直接用正则忽略大小写代替（例如 ß、希腊词尾 sigma 和带点的 İ）。
string lower(View s) {
    if (s.empty())
        return {};
    static const auto map = [] {
        UErrorCode err = U_ZERO_ERROR;
        return std::unique_ptr<UCaseMap, decltype(&ucasemap_close)>(ucasemap_open("", 0, &err),
                                                                    &ucasemap_close);
    }();
    if (!map)
        throw std::bad_alloc();
    string result(s.size(), '\0');
    for (;;) {
        UErrorCode err = U_ZERO_ERROR;
        int n =
            ucasemap_utf8ToLower(map.get(), result.data(), int(result.size()), s.data(), int(s.size()), &err);
        if (err != U_BUFFER_OVERFLOW_ERROR && U_FAILURE(err))
            throw std::runtime_error("text0151");
        result.resize(n);
        if (err != U_BUFFER_OVERFLOW_ERROR)
            return result;
    }
}

bool isWord(View s, size_t i) {
    if (i >= s.size())
        return false;
    unsigned char c = s[i];
    if (c < 128)
        return c == '_' || ('0' <= c && c <= '9') || ('a' <= (c | 32) && (c | 32) <= 'z');
    // 原界面通过 text[index] 取相邻 UTF-16 单元，代理项本身不属于字母或数字。
    if (c >= 0xf0)
        return false;
    int p = int(i);
    UChar32 cp;
    U8_NEXT(s.data(), p, int(s.size()), cp);
    return cp >= 0 && (U_GET_GC_MASK(cp) & (U_GC_L_MASK | U_GC_N_MASK)) != 0;
}

bool boundaries(View text, size_t first, size_t last) {
    if (isWord(text, last))
        return false;
    if (first == 0)
        return true;
    do {
        --first;
    } while (first && (text[first] & 0xc0) == 0x80);
    return !isWord(text, first);
}

// 日志级别与 PID 共享有限长度、零分配的行首解析。两者的时间戳规则不同。
// 级别需要合法时间和明确格式。PID 仅匹配指定列，不从正文中查数字。
bool digit(char c) {
    return '0' <= c && c <= '9';
}

bool pad(char c) {
    return c == ' ' || c == '\t';
}

bool take(View& s, char c) {
    if (!s.starts_with(c))
        return false;
    s.remove_prefix(1);
    return true;
}

bool padding(View& s) {
    size_t i = 0;
    while (i < s.size() && pad(s[i]))
        ++i;
    s.remove_prefix(i);
    return i > 0;
}

bool spaces(View& s) {
    size_t i = 0;
    while (i < s.size()) {
        if (pad(s[i])) {
            ++i;
        } else {
            int next = int(i);
            UChar32 ch;
            U8_NEXT(s.data(), next, int(s.size()), ch);
            if (!whitespace(ch))
                break;
            i = next;
        }
    }
    s.remove_prefix(i);
    return i > 0;
}

size_t number(View& s) {
    size_t i = 0;
    while (i < s.size() && digit(s[i]))
        ++i;
    s.remove_prefix(i);
    return i;
}

bool pairAt(View s, size_t pos, unsigned lo = 0, unsigned hi = 99) {
    // 调用前已检查整个固定宽度字段的长度。
    char a = s[pos], b = s[pos + 1];
    unsigned val = 10 * (a - '0') + (b - '0');
    return digit(a) && digit(b) && val >= lo && val <= hi;
}

bool hasPid(View s, const std::vector<string>& pids) {
    if (s.size() < 16 || !digit(s.front()))
        return false;
    bool date = s[2] == '-';
    if (date) {
        if (!pairAt(s, 0) || !pairAt(s, 3))
            return false;
        s.remove_prefix(5);
        if (!spaces(s))
            return false;
    }
    if (s.size() < 10 || s[2] != ':' || s[5] != ':' || s[8] != '.' || !pairAt(s, 0) || !pairAt(s, 3) ||
        !pairAt(s, 6))
        return false;
    s.remove_prefix(9);
    if (!number(s) || !spaces(s))
        return false;
    // 每行只解析一次 PID 列。直接比较原字符串视图，不匹配线程号、正文或更长 PID 的前缀。
    auto start = s;
    auto length = number(s);
    if (!length || std::find(pids.begin(), pids.end(), start.substr(0, length)) == pids.end())
        return false;
    if (!spaces(s) || !number(s) || !spaces(s) || s.empty() || levels.find(s.front()) == View::npos)
        return false;
    s.remove_prefix(1);
    return (date && s.starts_with('/')) || spaces(s);
}

bool timestamp(View& s) {
    if (s.size() < 8)
        return false;
    if (s[2] != ':') {
        if (s[4] == '-') {
            if (!pairAt(s, 0) || !pairAt(s, 2))
                return false;
            s.remove_prefix(5);
        }
        if (s.size() < 14 || s[2] != '-' || (s[5] != ' ' && s[5] != 'T') || !pairAt(s, 0, 1, 12) ||
            !pairAt(s, 3, 1, 31))
            return false;
        s.remove_prefix(6);
    }
    if (s[2] != ':' || s[5] != ':' || !pairAt(s, 0, 0, 23) || !pairAt(s, 3, 0, 59) || !pairAt(s, 6, 0, 59))
        return false;
    s.remove_prefix(8);
    if (take(s, '.') || take(s, ',')) {
        auto n = number(s);
        if (n < 3 || n > 9)
            return false;
    }
    if (take(s, '+') || take(s, '-')) {
        if (s.size() < 4 || !pairAt(s, 0))
            return false;
        s.remove_prefix(2);
        take(s, ':');
        if (s.size() < 2 || !pairAt(s, 0))
            return false;
        s.remove_prefix(2);
    } else {
        take(s, 'Z');
    }
    return true;
}

// 只解析行首元数据。时间按日志本地时钟比较，不转换时区，也不扫描正文。
struct TimeRange {
    string from, until;

    bool active() const { return !from.empty() || !until.empty(); }

    bool matches(View line) const {
        auto rest = line;
        take(rest, '[');
        auto start = rest;
        if (!timestamp(rest))
            return false;
        size_t offset = start[2] == ':' ? 0 : start[4] == '-' ? 11 : 6;
        auto clock = start.substr(offset, 8);
        // 两端均含整秒，起点晚于终点时跨午夜。
        bool early = clock < from, late = !until.empty() && clock > until;
        return (!until.empty() && from > until) ? !(early && late) : !(early || late);
    }
};

int singleLevel(char ch) {
    if (ch == 'A')
        ch = 'F';
    return int(levels.find(ch));
}

int tagLevel(View s, bool brief) {
    if (s.size() < 4)
        return -1;
    int level = singleLevel(s.front());
    s.remove_prefix(1);
    if (level < 0 || !(brief ? take(s, '/') : padding(s)) || s.empty())
        return -1;
    if (brief && s.front() == '/')
        return -1;
    int first = 0;
    UChar32 ch;
    U8_NEXT(s.data(), first, int(s.size()), ch);
    if (whitespace(ch))
        return -1;

    // 标签最多 128 个 UTF-16 单元。brief 允许可选的 ( PID ) 与冒号前空白。
    auto end = s.find_first_of(brief ? "():\r\n" : ":\r\n");
    if (end == View::npos || end == 0)
        return -1;
    auto tag = s.substr(0, end);
    s.remove_prefix(end);
    if (brief && s.front() == ':')
        while (!tag.empty() && pad(tag.back()))
            tag.remove_suffix(1);
    if (tag.size() > 128 && utf16(tag) > 128)
        return -1;
    if (brief && take(s, '(')) {
        padding(s);
        auto n = number(s);
        if (!n || n > 10)
            return -1;
        padding(s);
        if (!take(s, ')'))
            return -1;
        padding(s);
    }
    return s.starts_with(':') ? level : -1;
}

int namedLevel(View s, bool bracketedTime) {
    bool bracket = take(s, '[');
    if (bracketedTime && !bracket)
        return -1;
    size_t i = 0;
    while (i < s.size() && s[i] >= 'A' && s[i] <= 'Z')
        ++i;
    auto name = s.substr(0, i);
    if (name != "VERBOSE" && name != "DEBUG" && name != "INFO" && name != "WARN" && name != "WARNING" &&
        name != "ERROR" && name != "FATAL" && name != "TRACE")
        return -1;
    int level = name == "TRACE" ? 0 : singleLevel(name.front());
    s.remove_prefix(i);
    if (bracket)
        return take(s, ']') && (s.empty() || pad(s.front())) ? level : -1;
    if (!padding(s))
        return -1;
    if (take(s, '[')) {
        auto n = s.find_first_of("]\r\n");
        if (!n || n == View::npos || s[n] != ']' || utf16(s.substr(0, n)) > 80)
            return -1;
        s.remove_prefix(n + 1);
        if (!padding(s))
            return -1;
    }
    i = 0;
    while (i < s.size()) {
        char c = s[i];
        if (!digit(c) && !(c >= 'A' && c <= 'Z') && !(c >= 'a' && c <= 'z') && c != '_' && c != '.' &&
            c != '$' && c != '/' && c != '-')
            break;
        ++i;
    }
    if (!i || i > 128)
        return -1;
    s.remove_prefix(i);
    bool gap = padding(s);
    return s.starts_with(':') || (gap && take(s, '-') && padding(s)) ? level : -1;
}

int severity(View s) {
    if (s.empty())
        return -1;
    if (s.size() > 768)
        s = prefix(s, 768);
    bool bracket = take(s, '[');
    if (!bracket && !digit(s.front()))
        return tagLevel(s, true);
    if (!timestamp(s) || (bracket && !take(s, ']')) || !padding(s) || s.empty())
        return -1;
    if (bracket)
        return namedLevel(s, true);
    if (digit(s.front())) {
        for (int i = 0; i < 3; ++i) {
            if (number(s) > 10 || !padding(s) || s.empty())
                return -1;
            if (!digit(s.front()))
                return tagLevel(s, false);
        }
        return -1;
    }
    if (s.size() > 1 && s[1] == '/')
        return tagLevel(s, true);
    return namedLevel(s, false);
}

bool isLower(char ch) {
    return ch >= 'a' && ch <= 'z';
}

char asciiLower(char ch) {
    return ch >= 'A' && ch <= 'Z' ? char(ch | 32) : ch;
}

// Win64 基线包含 SSE2。每次比较 16 个起点的首尾字节，候选才检查中间字节。
// 末尾不足 16 个位置时向前覆盖，所有载入均限制在当前行，兼容映射文件末页。
size_t insensitivePos(View text, View needle, size_t from) {
    size_t length = needle.size();
    if (length > text.size() - from)
        return View::npos;
    const size_t count = text.size() - length + 1;
    auto verify = [&](size_t p) {
        for (size_t i = 1; i + 1 < length; ++i)
            if (asciiLower(text[p + i]) != needle[i])
                return false;
        return true;
    };
    if (count - from < 16) {
        for (size_t p = from; p < count; ++p) {
            if (asciiLower(text[p]) == needle.front() && asciiLower(text[p + length - 1]) == needle.back() &&
                verify(p))
                return p;
        }
        return View::npos;
    }
    const __m128i first = _mm_set1_epi8(needle.front()), last = _mm_set1_epi8(needle.back());
    const __m128i foldFirst = _mm_set1_epi8(isLower(needle.front()) ? 32 : 0);
    const __m128i foldLast = _mm_set1_epi8(isLower(needle.back()) ? 32 : 0);
    for (size_t p = from;; p = std::min(p + 16, count - 16)) {
        auto a = _mm_loadu_si128(reinterpret_cast<const __m128i*>(text.data() + p));
        auto b = _mm_loadu_si128(reinterpret_cast<const __m128i*>(text.data() + p + length - 1));
        auto c = _mm_cmpeq_epi8(first, _mm_or_si128(a, foldFirst));
        auto d = _mm_cmpeq_epi8(last, _mm_or_si128(b, foldLast));
        unsigned candidates = _mm_movemask_epi8(_mm_and_si128(c, d));
        while (candidates) {
            size_t pos = p + std::countr_zero(candidates);
            if (verify(pos))
                return pos;
            candidates &= candidates - 1;
        }
        if (p + 16 == count)
            return View::npos;
    }
}

bool validColor(View s) {
    return s.size() == 7 && s[0] == '#' && s.find_first_not_of("0123456789ABCDEFabcdef", 1) == View::npos;
}

enum class Scope { Contains, Word, Line };

struct Rule {
    Scope scope = Scope::Contains;
    bool raw = false;
    string text;
    string color;
    std::unique_ptr<RE2> re;
    bool negate = false, andJoin = false, asciiFold = false;

    size_t pos(View s, size_t from) const {
        return asciiFold ? insensitivePos(s, text, from) : s.find(text, from);
    }
};

struct Subject {
    View value;
    // 仅在 Unicode 小写映射改变 UTF-16 长度时，记录原行以核对词界。
    View expandedFrom;
};
} // namespace

std::vector<string> Query::processIds(const Json& data) {
    std::vector<string> result;
    auto add = [&](const Json& value) {
        auto id = value.is_number_integer() ? value.dump() : value.is_string() ? value.get<string>() : "";
        if (id.empty() || id.size() > 10 || id.starts_with('0') ||
            id.find_first_not_of("0123456789") != View::npos)
            return;
        if (std::find(result.begin(), result.end(), id) == result.end())
            result.push_back(std::move(id));
    };
    if (auto list = data.find("pids"); list != data.end() && list->is_array()) {
        for (const auto& value : *list) {
            add(value);
            if (result.size() == 10)
                break;
        }
    } else if (data.contains("pid")) {
        add(data["pid"]);
    }
    return result;
}

struct Query::Impl {
    TimeRange fields;
    std::vector<Rule> rules;
    std::unordered_set<string> sources;
    std::vector<string> pids;
    int level = -1;
    Scope scope = Scope::Contains;
    bool regex = false, sensitive = false;
    bool countKeywords = false;
    bool customRanges = false, needsFold = false;
    bool unicodeFold = false, mayContainI = false, mayContainK = false;

    explicit Impl(const Json& data) {
        if (data.is_null())
            return;
        if (data.contains("query") && !data.contains("rules")) {
            if (!data["query"].is_string())
                throw std::runtime_error("text0152");
            auto& query = data["query"].get_ref<const string&>();
            if (utf16(query) > 65536)
                throw std::runtime_error("text0152");
            auto options = data.value("options", Json::object());
            sensitive = options.value("sensitive", false);
            regex = options.value("regex", false);
            string name = options.value("scope", "contains");
            if (name == "word" || options.value("wholeWord", false))
                scope = Scope::Word;
            else if (name == "line")
                scope = Scope::Line;
            if (!query.empty())
                add(query, "#ff0000", false, false);
            return;
        }
        sensitive = data.value("sensitive", false);
        regex = data.value("regex", false);
        string name = data.value("scope", "");
        if (data.value("wholeWord", false) || name == "word")
            scope = Scope::Word;
        else if (name == "line")
            scope = Scope::Line;
        if (data.contains("level") && data["level"].is_string()) {
            const auto& l = data["level"].get_ref<const string&>();
            if (l.size() == 1)
                level = int(levels.find(l.front()));
        }
        // 文件集合内部固定取并集，不参与关键词的 AND/OR 表达式。
        if (data.contains("sourceFiles")) {
            for (const auto& path : data.at("sourceFiles"))
                if (path.is_string() && !path.get_ref<const string&>().empty())
                    sources.insert(path.get<string>());
        } else if (auto single = data.value("sourceFile", string{}); !single.empty())
            sources.insert(single);
        pids = Query::processIds(data);
        if (data.contains("fields") && data["fields"].is_object()) {
            const auto& f = data["fields"];
            fields.from = f.value("from", "");
            fields.until = f.value("until", "");
        }
        countKeywords = data.value("countKeywords", false);
        if (!data.contains("rules"))
            return;
        const auto& list = data["rules"];
        if (!list.is_array() || list.size() > 30)
            throw std::runtime_error("text0123");
        const bool mode = data.value("mode", "any") == "all";
        rules.reserve(list.size());
        for (const auto& item : list) {
            if (!item.contains("text") || !item["text"].is_string() || item.value("disabled", false))
                continue;
            View term = trimmed(item["text"].get_ref<const string&>());
            if (term.empty())
                continue;
            auto color = item.value("color", "");
            auto join = item.value("join", "");
            if (utf16(term) > 65536)
                throw std::runtime_error("text0152");
            add(term, validColor(color) ? color : "#ff0000", item.value("negate", false),
                join == "all" || (join != "any" && mode), &item);
        }
    }

    // 各条规则分别决定大小写、全词与正则模式。正则在创建查询时编译一次，重复用于所有行。
    void add(View term, const string& color, bool negate, bool andJoin, const Json* item = nullptr) {
        const bool useRegex = item ? item->value("regex", regex) : regex;
        const bool exact = item ? item->value("sensitive", sensitive) : sensitive;
        auto& r = rules.emplace_back();
        r.scope = item && item->contains("wholeWord")
                      ? (item->value("wholeWord", false) ? Scope::Word : Scope::Contains)
                      : scope;
        r.raw = useRegex || exact;
        needsFold |= !r.raw;
        customRanges |= useRegex || exact != sensitive || r.scope != Scope::Contains;
        r.negate = negate;
        r.andJoin = andJoin;
        r.color = color;
        if (useRegex) {
            RE2::Options options;
            options.set_case_sensitive(exact);
            options.set_log_errors(false);
            r.re = std::make_unique<RE2>(term, options);
            if (!r.re->ok())
                throw std::runtime_error("text0261" + r.re->error());
        } else if (exact) {
            r.text = term;
        } else {
            r.text = lower(term);
            // 对于常见英文、数字与中文条件，直接在输入字节上搜索，避免每行构造小写副本。
            // 能小写转到 ASCII 的非 ASCII 字符仅有 İ 与 K，出现时走完整映射。
            int i = 0;
            while (i < int(r.text.size())) {
                UChar32 cp;
                U8_NEXT(r.text.data(), i, int(r.text.size()), cp);
                if (cp >= 128 && !(0x4e00 <= cp && cp <= 0x9fff))
                    unicodeFold = true;
                if ('a' <= cp && cp <= 'z')
                    r.asciiFold = true;
                if (cp == 'i')
                    mayContainI = true;
                if (cp == 'k')
                    mayContainK = true;
            }
        }
    }

    Subject source(View text, string& scratch, bool positions = false) const {
        if (!needsFold)
            return {text, {}};
        bool expanded = (mayContainI || positions || customRanges) && text.find("İ") != View::npos;
        if (unicodeFold || expanded || (mayContainK && text.find("K") != View::npos)) {
            scratch = lower(text);
            return {scratch, expanded ? text : View{}};
        }
        return {text, {}};
    }

    // 非重叠命中，回调返回 false 时立即结束。正则每次从原字符串的指定偏移开始，
    // 而非截断字符串，确保 ^ 和 \b 不会在扫描中反复匹配伪造的行首。
    template <class Callback> void each(Subject input, const Rule& r, Callback emit) const {
        const auto scope = r.scope;
        View text = input.value;
        size_t from = 0;
        size_t cursor = 0;
        std::vector<unsigned char> words;
        if (!input.expandedFrom.empty() && scope != Scope::Contains) {
            View raw = input.expandedFrom;
            for (int i = 0; i < int(raw.size());) {
                words.push_back(isWord(raw, i));
                UChar32 cp;
                U8_NEXT(raw.data(), i, int(raw.size()), cp);
                if (cp > 0xffff)
                    words.push_back(false);
            }
        }
        while (from < text.size()) {
            size_t first, last;
            if (r.re) {
                StringPiece part;
                if (!r.re->Match(text, from, text.size(), RE2::UNANCHORED, &part, 1))
                    break;
                first = part.data() - text.data();
                last = first + part.size();
                if (first == last) {
                    from = first + 1;
                    while (from < text.size() && (text[from] & 0xc0) == 0x80)
                        ++from;
                    continue;
                }
            } else {
                first = r.pos(text, from);
                if (first == View::npos)
                    break;
                last = first + r.text.size();
            }
            const size_t previous = from;
            from = last;
            if (!words.empty()) {
                // find.cjs 在小写文本上计算索引，在原文本上检查 word/line。
                const size_t start = cursor + utf16(text.substr(previous, first - previous));
                cursor = start + utf16(text.substr(first, last - first));
                if (scope == Scope::Line && (start || cursor != words.size()))
                    break;
                if (scope == Scope::Word && ((start && start <= words.size() && words[start - 1]) ||
                                             (cursor < words.size() && words[cursor])))
                    continue;
            } else {
                if (scope == Scope::Line && (first != 0 || last != text.size()))
                    break;
                if (scope == Scope::Word && !boundaries(text, first, last))
                    continue;
            }
            if (!emit(first, last))
                break;
        }
    }

    // 匹配器处理 UTF-8 字节，页面按 UTF-16 单元定位。按相邻命中的距离增量换算，避免反复扫描行首。
    template <class Callback> void eachUtf16(Subject input, const Rule& r, Callback emit) const {
        View text = input.value;
        size_t previous = 0;
        int cursor = 0;
        each(input, r, [&](size_t first, size_t last) {
            int start = cursor + int(utf16(text.substr(previous, first - previous)));
            cursor = start + int(utf16(text.substr(first, last - first)));
            previous = last;
            return emit(start, cursor);
        });
    }

    bool test(Subject input, const Rule& r) const {
        if (r.scope == Scope::Contains) {
            View text = input.value;
            if (r.re)
                return r.re->Match(text, 0, text.size(), RE2::UNANCHORED, nullptr, 0);
            return r.pos(text, 0) != View::npos;
        }
        bool hit = false;
        each(input, r, [&](size_t, size_t) {
            hit = true;
            return false;
        });
        return hit;
    }
};

Query::Query(const Json& data) : impl_(std::make_shared<Impl>(data)) {
}

bool Query::hasSourceFilter() const {
    return !impl_->sources.empty();
}

bool Query::acceptsSource(const std::string& path) const {
    return impl_->sources.contains(path);
}

bool Query::active() const {
    return hasSourceFilter() || hasContentFilter();
}

bool Query::hasContentFilter() const {
    return impl_->fields.active() || !impl_->rules.empty() || !impl_->pids.empty() || impl_->level >= 0;
}

size_t Query::ruleCount() const {
    return impl_->countKeywords ? impl_->rules.size() : 0;
}

bool Query::matches(View text, uint64_t* counts) const {
    const auto& q = *impl_;
    if (!q.pids.empty() && !hasPid(text, q.pids))
        return false;
    if (q.level >= 0 && severity(text) < q.level)
        return false;
    const auto& f = q.fields;
    if (f.active() && !f.matches(text))
        return false;
    if (q.rules.empty())
        return f.active() || q.level >= 0 || !q.pids.empty() || !q.sources.empty();
    string scratch;
    auto input = q.source(text, scratch);
    // 关闭统计时保留短路，即使空向量仍持有旧容量。
    if (!q.countKeywords)
        counts = nullptr;
    // 严格左结合。短路只跳过当前条件，后续 OR 可以令 false 变为 true。
    bool result = false;
    for (const auto& rule : q.rules) {
        const bool skip = &rule != &q.rules.front() && result != rule.andJoin;
        if (skip && !counts)
            continue;
        // 统计原始关键词命中行数，排除和逻辑连接只影响最终结果。
        const bool found = q.test(rule.raw ? Subject{text, {}} : input, rule);
        if (counts) {
            *counts += found;
            ++counts;
        }
        if (!skip)
            result = found != rule.negate;
    }
    return result;
}

Json Query::ranges(View text, int limit) const {
    const auto& q = *impl_;
    if (!q.customRanges && !q.regex && q.scope == Scope::Contains)
        return nullptr;

    struct Range {
        int start, end;
        const string* color;
    };

    std::vector<Range> hits;
    string scratch;
    auto input = q.source(text, scratch, true);
    for (const auto& r : q.rules) {
        if (int(hits.size()) >= limit)
            break;
        if (r.negate)
            continue;
        q.eachUtf16(r.raw ? Subject{text, {}} : input, r, [&](int start, int end) {
            hits.push_back({start, end, &r.color});
            return int(hits.size()) < limit;
        });
    }
    std::stable_sort(hits.begin(), hits.end(), [](const auto& a, const auto& b) {
        return a.start == b.start ? a.end > b.end : a.start < b.start;
    });
    Json result = Json::array();
    int end = 0;
    for (const auto& h : hits) {
        if (h.start < end)
            continue;
        result.push_back({{"start", h.start}, {"end", h.end}, {"color", *h.color}});
        end = h.end;
    }
    return result;
}

Json Query::find(View text, int offset, bool forward) const {
    const auto& q = *impl_;
    if (q.rules.empty())
        return nullptr;
    string scratch;
    auto input = q.source(text, scratch, true);
    int start = -1, end = -1;
    q.eachUtf16(input, q.rules.front(), [&](int a, int b) {
        if (forward && a < offset)
            return true;
        if (!forward && a >= offset)
            return false;
        start = a;
        end = b;
        return !forward;
    });
    if (start < 0)
        return nullptr;
    return {{"start", start}, {"end", end}};
}

Json Query::findPage(const Json& data) {
    if (!data.contains("query") || !data["query"].is_string() ||
        utf16(data["query"].get_ref<const string&>()) > 65536 || !data.contains("rows") ||
        !data["rows"].is_array() || data["rows"].size() > 20000)
        throw std::runtime_error("text0150");
    const Query query(data);
    const auto& q = *query.impl_;
    Json output = {{"matches", Json::array()}, {"truncated", false}};
    auto& hits = output["matches"];
    for (const auto& row : data["rows"]) {
        if (!row.contains("text") || !row["text"].is_string())
            throw std::runtime_error("text0151");
        const auto& text = row["text"].get_ref<const string&>();
        if (utf16(text) > 17000)
            throw std::runtime_error("text0151");
        if (q.rules.empty())
            continue;
        string scratch;
        q.eachUtf16(q.source(text, scratch, true), q.rules.front(), [&](int start, int end) {
            if (hits.size() == 10000) {
                output["truncated"] = true;
                return false;
            }
            hits.push_back({{"id", row.at("id")}, {"start", start}, {"end", end}});
            return true;
        });
        if (output["truncated"] == true)
            break;
    }
    return output;
}
