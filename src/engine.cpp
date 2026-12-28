// 日志存储和检索。文件模式索引原文件的字节位置，实时模式将记录追加到项目的 logs.bin。
#include "engine.h"
#include "query.h"
#include <windows.h>
#include <bcrypt.h>
#include <winioctl.h>
#include <shared_mutex>
#include <algorithm>
#include <atomic>
#include <set>
#include <charconv>
#include <condition_variable>
#include <fstream>
#include <limits>
#include <mutex>
#include <optional>
#include <span>
#include <thread>
#include <unordered_map>
#include <unordered_set>
#pragma comment(lib, "bcrypt.lib")

namespace {
namespace fs = std::filesystem;
using namespace std;
using u32 = uint32_t;
using u64 = uint64_t;
using Path = fs::path;
using Lock = lock_guard<mutex>;
constexpr u32 chunk = 2u << 20;
constexpr u32 maxLine = 16384, lookahead = maxLine * 4 + 8;
constexpr u64 liveHeader = sizeof(u64) + sizeof(u32);
constexpr DWORD sharing = FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE;

[[noreturn]] void fail(const string& s) {
    throw runtime_error(s);
}

[[noreturn]] void io(const Path& path) {
    auto e = GetLastError();
    auto name = path.u8string();
    fail("I/O (" + to_string(e) + ") " + string((char*)name.data(), name.size()));
}

Path pathOf(const string& u) {
    return Path(u8string_view((const char8_t*)u.data(), u.size()));
}

bool sameFile(const Path& a, const Path& b) {
    error_code ec;
    if (fs::equivalent(a, b, ec))
        return true;
    return !_wcsicmp(fs::absolute(a).lexically_normal().c_str(), fs::absolute(b).lexically_normal().c_str());
}

u64 number(const Json& j, const char* key, u64 def = 0) {
    auto it = j.find(key);
    if (it == j.end())
        return def;
    if (it->is_number_integer() && *it >= 0)
        return it->get<u64>();
    if (it->is_string()) {
        const auto& s = it->get_ref<const string&>();
        u64 v;
        auto [p, ec] = from_chars(s.data(), s.data() + s.size(), v);
        if (ec == errc() && p == s.data() + s.size())
            return v;
    }
    return def;
}

u64 pageSize(const Json& j) {
    auto n = number(j, "size");
    return n >= 50 && n <= 20000 ? n : 200;
}

struct File {
    HANDLE h = INVALID_HANDLE_VALUE;
    Path path;
    File() = default;

    explicit File(const Path& p, DWORD access = GENERIC_READ, DWORD disposition = OPEN_EXISTING) : path(p) {
        h = CreateFileW(p.c_str(), access, sharing, nullptr, disposition, FILE_ATTRIBUTE_NORMAL, nullptr);
        if (h == INVALID_HANDLE_VALUE)
            io(p);
    }

    File(const File&) = delete;
    File& operator=(const File&) = delete;

    ~File() { close(); }

    void close() {
        if (h != INVALID_HANDLE_VALUE)
            CloseHandle(h);
        h = INVALID_HANDLE_VALUE;
    }

    void seek(u64 pos) {
        LARGE_INTEGER li{};
        li.QuadPart = pos;
        if (!SetFilePointerEx(h, li, nullptr, FILE_BEGIN))
            io(path);
    }

    void read(u64 pos, void* out, u32 len) const {
        if (!len)
            return;
        OVERLAPPED ov{};
        ov.Offset = (DWORD)pos;
        ov.OffsetHigh = (DWORD)(pos >> 32);
        DWORD n;
        if (!ReadFile(h, out, len, &n, &ov))
            io(path);
        if (n != len)
            fail("text0126");
    }

    void write(const void* p, u32 len) {
        DWORD n;
        if (len && (!WriteFile(h, p, len, &n, nullptr) || n != len))
            io(path);
    }

    u64 size() const {
        LARGE_INTEGER n;
        if (!GetFileSizeEx(h, &n))
            io(path);
        return n.QuadPart;
    }

    void commit(Path target) {
        close();
        if (!MoveFileExW(path.c_str(), target.c_str(), MOVEFILE_REPLACE_EXISTING))
            io(target);
    }
};

template <class T> T unpack(const char* p) {
    T out;
    memcpy(&out, p, sizeof(out));
    return out;
}

string hashOf(string_view s) {
    struct Provider {
        BCRYPT_ALG_HANDLE h{};

        Provider() {
            if (BCryptOpenAlgorithmProvider(&h, BCRYPT_SHA256_ALGORITHM, nullptr, 0))
                fail("SHA256");
        }

        ~Provider() { BCryptCloseAlgorithmProvider(h, 0); }
    };

    static Provider lib;
    unsigned char hash[32];
    if (BCryptHash(lib.h, nullptr, 0, (PUCHAR)s.data(), (ULONG)s.size(), hash, 32))
        fail("SHA256");
    string result(64, '0');
    const char* hex = "0123456789abcdef";
    for (int i = 0; i < 32; ++i) {
        result[2 * i] = hex[hash[i] >> 4];
        result[2 * i + 1] = hex[hash[i] & 15];
    }
    return result;
}

// 生成与原项目 JSON.stringify([file, offset 或 id, text]) 一致的稳定摘要。
string rowKey(const Json& row) {
    auto file = row.value("file", string{});
    auto key = file.empty() ? number(row, "liveId", number(row, "id")) : number(row, "offset");
    return hashOf(
        Json::array({file, key, row.at("text")}).dump(-1, ' ', false, Json::error_handler_t::replace));
}

// 仅在需要截断或处理坏 UTF-8 时分配，普通行直接引用读取缓冲。
string_view displayLine(string_view s, bool en, string& scratch) {
    if (s.starts_with("\xef\xbb\xbf"))
        s.remove_prefix(3);
    if (!s.empty() && s.back() == '\r')
        s.remove_suffix(1);
    if (s.size() <= maxLine)
        return s;
    size_t i = 0, units = 0;
    while (i < s.size() && units < maxLine) {
        auto b = (uint8_t)s[i];
        if (b >= 0xf0 && units + 1 == maxLine)
            break;
        units += b >= 0xf0 ? 2 : 1;
        i += b < 0xc0 ? 1 : b < 0xe0 ? 2 : b < 0xf0 ? 3 : 4;
    }
    if (i >= s.size())
        return s;
    scratch.assign(s.substr(0, i));
    scratch += en ? " …[line truncated]" : " …[单行已截断]";
    return scratch;
}

string cleanUTF8(string_view s) {
    if (s.empty() || MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, s.data(), (int)s.size(), nullptr, 0))
        return string(s);
    wstring w(MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), nullptr, 0), L' ');
    MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), w.data(), (int)w.size());
    string out(WideCharToMultiByte(CP_UTF8, 0, w.data(), (int)w.size(), nullptr, 0, nullptr, nullptr), ' ');
    WideCharToMultiByte(CP_UTF8, 0, w.data(), (int)w.size(), out.data(), (int)out.size(), nullptr, nullptr);
    return out;
}

u64 ticks(FILETIME t) {
    return (u64(t.dwHighDateTime) << 32) | t.dwLowDateTime;
}

// 首行时间：日期可缺年或整体缺省；未提供时区时沿用系统本地时区。
u64 timestamp(string_view s, FILETIME mtime) {
    constexpr auto unknown = UINT64_MAX;
    if (s.starts_with("\xef\xbb\xbf"))
        s.remove_prefix(3);
    if (s.starts_with('['))
        s.remove_prefix(1);
    SYSTEMTIME base{};
    FILETIME local{};
    FileTimeToLocalFileTime(&mtime, &local);
    FileTimeToSystemTime(&local, &base);
    auto take = [&](int n) -> int {
        if (s.size() < (size_t)n)
            return -1;
        int v = 0;
        for (int i = 0; i < n; ++i) {
            if (s[i] < '0' || s[i] > '9')
                return -1;
            v = v * 10 + s[i] - '0';
        }
        s.remove_prefix(n);
        return v;
    };
    auto skip = [&](char c) {
        if (!s.starts_with(c))
            return false;
        s.remove_prefix(1);
        return true;
    };
    if (s.size() >= 5 && s[4] == '-') {
        if (s.size() < 11 || s[7] != '-')
            return unknown;
        base.wYear = (WORD)take(4);
        if (base.wYear > 9999 || !skip('-'))
            return unknown;
    }
    if (s.size() >= 6 && s[2] == '-') {
        base.wMonth = (WORD)take(2);
        if (!skip('-'))
            return unknown;
        base.wDay = (WORD)take(2);
        if (!skip(' ') && !skip('T'))
            return unknown;
    }
    base.wHour = (WORD)take(2);
    if (!skip(':'))
        return unknown;
    base.wMinute = (WORD)take(2);
    if (!skip(':'))
        return unknown;
    base.wSecond = (WORD)take(2);
    base.wMilliseconds = 0;
    if (skip('.') || skip(',')) {
        int n = 0;
        while (n < 9 && !s.empty() && s.front() >= '0' && s.front() <= '9') {
            int v = take(1);
            if (n < 3)
                base.wMilliseconds += (WORD)(v * (n == 0 ? 100 : n == 1 ? 10 : 1));
            ++n;
        }
        if (!n)
            return unknown;
    }
    bool zone = skip('Z');
    int adjust = 0;
    if (!zone && (s.starts_with('+') || s.starts_with('-'))) {
        zone = true;
        int sign = skip('+') ? 1 : -1;
        if (sign == -1)
            skip('-');
        int h = take(2);
        skip(':');
        int m = take(2);
        if (h < 0 || h >= 24 || m < 0 || m >= 60)
            return unknown;
        adjust = sign * (h * 60 + m);
    }
    if (!s.empty() && string_view(" \t\r]").find(s.front()) == string_view::npos)
        return unknown;
    FILETIME time{};
    SYSTEMTIME utc{};
    if (!zone && !TzSpecificLocalTimeToSystemTime(nullptr, &base, &utc))
        return unknown;
    if (!SystemTimeToFileTime(zone ? &base : &utc, &time))
        return unknown;
    return ticks(time) - int64_t(adjust) * 600000000;
}

struct Source {
    string name;
    Path path;
    u64 bytes = 0, stamp = 0;
    FILETIME modified{};
    Json identity;

    bool live() const { return name.empty(); }
};

string signature(const File& f, u64 n) {
    char buf[8192];
    const auto k = (u32)min<u64>(n, 4096);
    f.read(0, buf, k);
    f.read(n - k, buf + k, k);
    return hashOf({buf, k * 2});
}

Source inspect(const string& name) {
    Source s{name, pathOf(name)};
    File f(s.path);
    BY_HANDLE_FILE_INFORMATION i{};
    if (GetFileType(f.h) != FILE_TYPE_DISK || !GetFileInformationByHandle(f.h, &i) ||
        (i.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY))
        fail("text0149");
    s.modified = i.ftLastWriteTime;
    s.bytes = f.size();
    char head[512];
    auto n = (u32)min<u64>(512, s.bytes);
    f.read(0, head, n);
    string_view first(head, n);
    s.stamp = timestamp(first.substr(0, first.find('\n')), i.ftLastWriteTime);
    s.identity = {{"path", name},
                  {"size", s.bytes},
                  {"time", ticks(i.ftLastWriteTime)},
                  {"vol", i.dwVolumeSerialNumber},
                  {"id", (u64(i.nFileIndexHigh) << 32) | i.nFileIndexLow},
                  {"sig", signature(f, s.bytes)}};
    return s;
}

// 索引与命中集分开持久化。只在整个任务成功后原子替换，复用时直接映射只读数组。
struct Mapping {
    const char* bytes{};
    u64 length{};

    explicit Mapping(const Path& p) {
        File f(p);
        map(f, 0, f.size());
    }

    Mapping(const File& f, u64 offset, u64 size) { map(f, offset, size); }

    void map(const File& f, u64 offset, u64 size) {
        length = size;
        if (!length)
            fail("empty index");
        HANDLE map = CreateFileMappingW(f.h, nullptr, PAGE_READONLY, 0, 0, nullptr);
        if (!map)
            io(f.path);
        bytes = (const char*)MapViewOfFile(map, FILE_MAP_READ, (DWORD)(offset >> 32), (DWORD)offset, length);
        CloseHandle(map);
        if (!bytes)
            io(f.path);
    }

    ~Mapping() {
        if (bytes)
            UnmapViewOfFile(bytes);
    }
};

struct Index {
    shared_ptr<Mapping> backing;
    span<const u32> view;
    vector<u32> data;
    vector<u64> ruleCounts;
    vector<u64> ids; // 仅在删除导致块内行号不连续时存储，常规 ID 由首行号加序号求得。

    span<const u32> values() const { return backing ? view : span<const u32>(data); }
};

using Rows = shared_ptr<Index>;
const Rows emptyIndex = make_shared<Index>();

// lines 保存相对块起点的字节偏移，hits 保存命中行在 lines 中的下标。
// prior 与 matchedPrior 分别记录块前的总行数和命中数，用于从滚动位置反查块。
struct Block {
    shared_ptr<const Source> source;
    u64 base{}, end{}; // 每行归属于其第一个字节所在的块
    u64 first{}, prior{}, matchedPrior{};
    Rows lines, hits = emptyIndex;
    // 实时快照插入本地项目后，展示行号是连续的。原始行号仍用于标注和恢复。
    u64 liveFirst = 0;

    u64 count(bool filtered = false) const { return (filtered ? hits : lines)->values().size(); }

    u64 before(bool filtered) const { return filtered ? matchedPrior : prior; }

    u32 ordinal(u64 i, bool filtered) const { return filtered ? hits->values()[i] : (u32)i; }

    u64 id(u32 i) const { return liveFirst || lines->ids.empty() ? first + i : lines->ids[i]; }

    u64 liveId(u32 i) const { return lines->ids.empty() ? liveFirst + i : lines->ids[i]; }

    u64 pos(u32 i) const { return base + lines->values()[i]; }

    u64 nextPos(u32 i) const { return i + 1 < count() ? pos(i + 1) : end; }
};

using Blocks = vector<Block>;

struct Cache {
    Json header;
    vector<Rows> arrays;

    explicit Cache(const Path& path) {
        if (!fs::exists(path))
            return;
        try {
            auto m = make_shared<Mapping>(path);
            u64 at = 0;
            auto take = [&](u64 len) {
                if (len > m->length - at)
                    fail("incomplete index");
                auto p = m->bytes + at;
                at += len;
                return p;
            };
            auto word = [&]() { return unpack<u32>(take(4)); };
            if (word() != 0x4c430004)
                return;
            auto n = word();
            if (n > 32 * 1024 * 1024)
                return;
            auto p = take((n + 3) & ~3u);
            header = Json::parse(p, p + n);
            // 命中索引按块保存计数，追加文件可直接复用旧块。旧版行索引格式保持不变。
            auto terms = number(header, "terms", 0);
            if (terms > 30)
                return;
            while (at < m->length) {
                vector<u64> counts(terms);
                if (terms)
                    memcpy(counts.data(), take(terms * 8), terms * 8);
                u32 size = word();
                if (size > chunk)
                    fail("bad index");
                auto arr = make_shared<Index>();
                arr->ruleCounts = move(counts);
                arr->backing = m;
                arr->view = {(const u32*)take(size * 4), size};
                if (size &&
                    (arr->view.back() >= chunk || adjacent_find(arr->view.begin(), arr->view.end(),
                                                                greater_equal<u32>()) != arr->view.end()))
                    fail("invalid index");
                arrays.push_back(move(arr));
            }
            if (arrays.size() != number(header, "count", UINT64_MAX))
                fail("incomplete index");
        } catch (...) {
            header = nullptr;
            arrays.clear();
        }
    }
};
struct State;

struct Writer {
    Path target;
    File f;

    struct Slice {
        size_t i;
        u64 offset;
        u32 size;
    };

    vector<Slice> pending;
    u64 cursor;

    Writer(Path p, const Json& hdr)
        : target(p), f(p.wstring() + L".part", GENERIC_READ | GENERIC_WRITE, CREATE_ALWAYS) {
        auto h = hdr.dump();
        // 对齐后仍须能用索引格式的 32 位长度表示，禁止截断后写入。
        if (h.size() > UINT32_MAX - 3u)
            fail("index header too large");
        u32 size = (u32)h.size();
        h.resize((size + 3) & ~3u);
        u32 words[2] = {0x4c430004, size};
        f.write(words, 8);
        f.write(h.data(), (u32)h.size());
        cursor = 8 + h.size();
    }

    void put(const Rows& r, size_t i, size_t terms = 0) {
        if (terms) {
            const u64 zeros[30] = {};
            f.write(r->ruleCounts.size() == terms ? r->ruleCounts.data() : zeros, (u32)terms * 8);
            cursor += terms * 8;
        }
        auto v = r->values();
        u32 n = (u32)v.size();
        f.write(&n, 4);
        f.write(v.data(), n * 4);
        if (n)
            pending.push_back({i, cursor + 4, n});
        cursor += 4 + n * 4;
    }

    // 持续释放已经写盘的堆数组。只替换索引引用；并发读者仍拥有原快照。
    void trim(State& state, mutex& guard, bool lines, bool final);

    void commit() { f.commit(target); }
};

struct Reader {
    const Block* active = nullptr;
    unique_ptr<File> file;
    vector<char> buffer;
    u64 base = 0, limit = 0;
    string scratch;

    const File& open(const Path& p) {
        if (!file || file->path != p) {
            file = make_unique<File>(p);
            base = limit = 0;
        }
        return *file;
    }

    void window(const Block& b, u32 i) {
        const bool live = b.source->live();
        auto pos = b.pos(i), end = live ? b.end : b.source->bytes;
        auto need = live ? b.nextPos(i) : min(pos + lookahead, i + 1 < b.count() ? b.pos(i + 1) : end);
        open(b.source->path);
        if (pos >= base && need <= limit)
            return;
        load(b.source->path, pos, min(end, max(pos + 128 * 1024, need)));
    }

    // 显式偏移读取。每个工作线程独占一个缓冲和文件句柄。
    const char* load(const Path& path, u64 pos, u64 end) {
        auto& f = open(path);
        // 损坏的块偏移不能回绕成较小的缓冲区长度。
        if (end < pos || end - pos > UINT32_MAX)
            fail("text0126");
        if (pos < base || end > limit) {
            u32 need = (u32)(end - pos);
            if (buffer.size() < need)
                buffer.resize(need);
            f.read(pos, buffer.data(), need);
            base = pos;
            limit = end;
        }
        return buffer.data() + (pos - base);
    }

    const char* block(const Block& b) {
        if (active == &b)
            return buffer.data() + (b.base - base);
        active = &b;
        // 文件按字节切块，边界可能落在行中。向前读一个字节供 build 判断首字节是否是行首，
        // 向后多读 lookahead 字节供最后一行匹配。实时记录自带长度，不需要跨块找换行符。
        u64 off = b.base && !b.source->live() ? 1 : 0;
        auto end = b.source->live() ? b.end : min(b.source->bytes, b.end + lookahead);
        return load(b.source->path, b.base - off, end) + off;
    }

    string_view text(const Block& b, u32 i, bool en) {
        auto off = b.pos(i);
        if (b.source->live()) {
            const auto next = b.nextPos(i);
            if (off < base || next > limit || next < off || next - off < liveHeader)
                fail("text0126");
            auto n = next - off - liveHeader;
            return {buffer.data() + (off - base) + liveHeader, (size_t)n};
        }
        auto p = buffer.data() + (off - base);
        u64 len;
        if (i + 1 < b.count())
            len = min<u64>(lookahead, b.pos(i + 1) - off - 1);
        else {
            auto lf = (const char*)memchr(p, '\n', limit - off);
            len = lf ? u64(lf - p) : limit - off;
        }
        return displayLine({p, (size_t)len}, en, scratch);
    }
};

struct State {
    Blocks blocks;
    vector<u64> ruleCounts;
    u64 total = 0, matched = 0, bytes = 0, latest = 0, rev = 0;
    bool fileMode = false, en = false;
    shared_ptr<const Query> query;

    void append(Block b) {
        b.prior = total;
        b.matchedPrior = matched;
        if (fileMode)
            b.first = total + 1;
        total += b.count();
        matched += b.count(true);
        if (b.count())
            latest = b.id((u32)b.count() - 1);
        blocks.push_back(move(b));
    }

    u64 count(bool filtered) const { return filtered ? matched : total; }

    size_t rankBlock(u64 r, bool filtered) const {
        return lower_bound(blocks.begin(), blocks.end(), r,
                           [&](const Block& b, u64 x) {
                               return b.before(filtered) != UINT64_MAX &&
                                      b.before(filtered) + b.count(filtered) <= x;
                           }) -
               blocks.begin();
    }

    // 求指定行号之前的行数，处理空块、删除造成的行号间断以及过滤命中。
    u64 rank(u64 id, bool filtered) const {
        auto it =
            lower_bound(blocks.begin(), blocks.end(), id, [](const Block& b, u64 x) { return b.first < x; });
        if (it == blocks.begin())
            return 0;
        auto& b = *--it;
        auto index =
            b.liveFirst || b.lines->ids.empty()
                ? min(b.count(), id - b.first)
                : (u64)(lower_bound(b.lines->ids.begin(), b.lines->ids.end(), id) - b.lines->ids.begin());
        if (!filtered)
            return b.prior + index;
        if (b.matchedPrior == UINT64_MAX)
            return matched;
        auto v = b.hits->values();
        return b.matchedPrior + (lower_bound(v.begin(), v.end(), index) - v.begin());
    }

    u64 at(u64 rank, bool filtered) const {
        if (rank >= count(filtered))
            return 0;
        auto& b = blocks[rankBlock(rank, filtered)];
        return b.id(b.ordinal(rank - b.before(filtered), filtered));
    }

    template <class Fn> bool visit(u64 begin, u64 stop, bool filtered, bool forward, Fn fn) const {
        if (begin >= stop)
            return false;
        size_t i = rankBlock(forward ? begin : stop - 1, filtered);
        while (i < blocks.size()) {
            auto& b = blocks[i];
            auto before = b.before(filtered);
            if (forward ? before >= stop : before + b.count(filtered) <= begin)
                break;
            u64 lo = max(begin, before), hi = min(stop, before + b.count(filtered));
            for (u64 t = lo; t < hi; ++t) {
                u64 r = forward ? t : (hi - 1 - (t - lo));
                if (fn(b, b.ordinal(r - before, filtered), r))
                    return true;
            }
            if (forward)
                ++i;
            else
                --i;
        }
        return false;
    }

    Json row(Reader& r, const Block& b, u32 k, int highlights = -1) const {
        r.window(b, k);
        auto s = r.text(b, k, en);
        Json item = {{"id", b.id(k)}, {"text", cleanUTF8(s)}};
        if (b.liveFirst) {
            item["liveId"] = b.liveId(k);
        } else if (fileMode) {
            item["file"] = b.source->name;
            item["offset"] = b.pos(k);
        }
        item["noteKey"] = rowKey(item);
        if (highlights >= 0 && query) {
            auto h = query->ranges(s, highlights);
            if (!h.is_null())
                item["highlights"] = move(h);
        }
        return item;
    }

    Json lookup(Reader& r, const Json& ctx) const {
        auto id = number(ctx, "liveId", number(ctx, "id"));
        if (!fileMode) {
            auto index = rank(id, false);
            if (!id || at(index, false) != id)
                return nullptr;
            auto& b = blocks[rankBlock(index, false)];
            return row(r, b, (u32)(index - b.prior));
        }
        auto path = ctx.value("file", string{});
        if (path.empty()) {
            for (auto& b : blocks) {
                if (!b.liveFirst || id < b.liveFirst || id > b.liveId((u32)b.count() - 1))
                    continue;
                const auto& ids = b.lines->ids;
                auto i = ids.empty() ? id - b.liveFirst
                                     : u64(lower_bound(ids.begin(), ids.end(), id) - ids.begin());
                if (i < b.count() && b.liveId((u32)i) == id)
                    return row(r, b, (u32)i);
            }
            return nullptr;
        }
        auto off = number(ctx, "offset");
        for (auto& b : blocks)
            if (off >= b.base && off < b.end && b.source->name == path) {
                auto v = b.lines->values();
                auto it = lower_bound(v.begin(), v.end(), off - b.base);
                if (it != v.end() && *it == off - b.base)
                    return row(r, b, (u32)(it - v.begin()));
            }
        return nullptr;
    }
};

void Writer::trim(State& state, mutex& guard, bool lines, bool final) {
    if (pending.empty() || cursor - pending.front().offset < (final ? 2u : 32u) * 1024 * 1024)
        return;
    // Windows 文件映射起点按 64 KiB 对齐。下方用 pos - start 还原每段索引在映射中的位置。
    const auto start = pending.front().offset & ~u64(65535);
    shared_ptr<Mapping> map;
    try {
        map = make_shared<Mapping>(f, start, cursor - start);
    } catch (const runtime_error&) {
        pending.clear();
        return;
    } // 不支持映射的文件系统保留内存数组
    vector<Rows> mapped;
    mapped.reserve(pending.size());
    for (auto [i, pos, n] : pending) {
        auto array = make_shared<Index>();
        array->backing = map;
        array->view = {(const u32*)(map->bytes + (pos - start)), n};
        mapped.push_back(move(array));
    }
    {
        Lock lk(guard);
        for (size_t j = 0; j < pending.size(); ++j) {
            auto& b = state.blocks[pending[j].i];
            swap(lines ? b.lines : b.hits, mapped[j]);
        }
    }
    pending.clear();
}

void build(Block& b, Reader& r, const Query& q, bool en, const atomic<bool>& stop) {
    if (b.lines && (b.hits != emptyIndex || !q.active()))
        return;
    // 按完整路径匹配，排除其他文件及混合项目中的实时记录。复用行索引时无需打开原文件。
    const bool accepted = !q.hasSourceFilter() || (!b.liveFirst && q.acceptsSource(b.source->name));
    if (b.lines && !accepted)
        return;
    auto bytes = b.lines && !q.hasContentFilter() ? nullptr : r.block(b);
    if (!b.lines) {
        b.lines = make_shared<Index>();
        auto& lines = b.lines->data;
        auto n = (u32)(b.end - b.base);
        lines.reserve(n / 64);
        if (!b.base || bytes[-1] == '\n')
            lines.push_back(0);
        auto p = bytes;
        while (p < bytes + n - 1) {
            p = (const char*)memchr(p, '\n', (bytes + n - 1) - p);
            if (!p)
                break;
            lines.push_back((u32)(++p - bytes));
            if (!(lines.size() & 16383) && stop)
                return;
        }
    }
    if (!q.active() || !accepted)
        return;
    b.hits = make_shared<Index>();
    b.hits->ruleCounts.resize(q.ruleCount());
    auto& hits = b.hits->data;
    const auto count = (u32)b.count();
    if (!q.hasContentFilter()) {
        hits.reserve(count);
        for (u32 i = 0; i < count; ++i)
            hits.push_back(i);
        return;
    }
    for (u32 i = 0; i < count; ++i) {
        if (!(i & 255) && stop)
            return;
        if (q.matches(r.text(b, i, en), b.hits->ruleCounts.data()))
            hits.push_back(i);
    }
}

// 固定容量的环形队列。并发完成的块必须按输入顺序发布，保证中途分页的行号不变。
template <class Publish>
void parallel(Blocks& jobs, const Query& q, bool en, atomic<bool>& stop, Publish publish) {
    size_t n = jobs.size();
    if (!n)
        return;
    size_t threads = min<size_t>(n, clamp(thread::hardware_concurrency(), 2u, 16u));
    if (threads == 1) {
        Reader r;
        build(jobs[0], r, q, en, stop);
        if (!stop)
            publish(0, jobs[0]);
        return;
    }
    mutex gate;
    condition_variable cv;
    exception_ptr error;
    size_t queue = threads * 2;
    vector<uint8_t> ready(queue);
    size_t next = 0, committed = 0;
    vector<jthread> pool;
    auto worker = [&] {
        Reader reader;
        try {
            while (!stop) {
                size_t i;
                {
                    unique_lock lk(gate);
                    // 未提交的块不能超过队列容量，否则较快的线程会覆盖尚未消费的 ready 槽位。
                    cv.wait(lk, [&] { return stop || next >= n || next < committed + queue; });
                    if (stop || next >= n)
                        return;
                    i = next++;
                }
                build(jobs[i], reader, q, en, stop);
                {
                    Lock lk(gate);
                    ready[i % queue] = 1;
                }
                cv.notify_all();
            }
        } catch (...) {
            Lock lk(gate);
            if (!error)
                error = current_exception();
            stop = true;
            cv.notify_all();
        }
    };
    try {
        for (size_t i = 0; i < threads; ++i)
            pool.emplace_back(worker);
        for (size_t i = 0; i < n && !stop; ++i) {
            {
                unique_lock lk(gate);
                cv.wait_for(lk, chrono::milliseconds(30), [&] { return stop || ready[i % queue]; });
                while (!stop && !ready[i % queue])
                    cv.wait_for(lk, chrono::milliseconds(30));
                if (stop)
                    break;
                ready[i % queue] = 0;
                committed++;
            }
            cv.notify_all();
            publish(i, jobs[i]);
        }
    } catch (...) {
        Lock lk(gate);
        stop = true;
        if (!error)
            error = current_exception();
    }
    cv.notify_all();
    pool.clear();
    if (error)
        rethrow_exception(error);
}

void pushLive(State& state, const shared_ptr<Source>& src, u64 pos, u64 id, string_view text, bool hit,
              bool seal = false) {
    if (state.blocks.empty() || seal || pos - state.blocks.back().base >= chunk) {
        Block b{src, pos, pos, id};
        b.lines = make_shared<Index>();
        b.hits = make_shared<Index>();
        state.append(move(b));
    }
    auto& b = state.blocks.back();
    if (b.lines.use_count() > 1)
        b.lines = make_shared<Index>(*b.lines);
    if (hit) {
        if (b.hits == emptyIndex)
            b.hits = make_shared<Index>();
        else if (b.hits.use_count() > 1)
            b.hits = make_shared<Index>(*b.hits);
        b.hits->data.push_back((u32)b.count());
        ++state.matched;
    }
    auto& ids = b.lines->ids;
    if (ids.empty() && id != b.first + b.count()) {
        ids.reserve(b.count() + 1);
        for (u64 i = 0; i < b.count(); ++i)
            ids.push_back(b.first + i);
    }
    if (!ids.empty())
        ids.push_back(id);
    b.lines->data.push_back((u32)(pos - b.base));
    b.end = pos + liveHeader + text.size();
    state.bytes += text.size();
    state.total++;
    state.latest = id;
}

// 每条记录依次存储 8 字节行号、4 字节长度及 UTF-8 正文。
// 异常退出可能留下不完整的尾记录，恢复时只截去未写完的尾部，非法长度或倒序行号则报错。
void restoreLive(State& state, const shared_ptr<Source>& src, File& file) {
    const u64 n = file.size();
    vector<char> data(chunk + lookahead * 2);
    u64 at = 0;
    // 稀疏日志以非法记录长度标识首个有效块，旧格式从零开始。
    if (n >= liveHeader) {
        file.read(0, data.data(), liveHeader);
        if (unpack<u32>(data.data() + 8) == UINT32_MAX) {
            at = unpack<u64>(data.data());
            if (at < liveHeader || at > n - liveHeader)
                fail("Invalid rolling log offset");
        }
    }
    while (at + liveHeader <= n) {
        u64 base = at;
        u32 bytes = (u32)min<u64>(n - base, data.size());
        file.read(base, data.data(), bytes);
        while (at + liveHeader <= n && at - base < chunk) {
            auto p = data.data() + (at - base);
            auto id = unpack<u64>(p);
            auto len = unpack<u32>(p + 8);
            if (len > lookahead * 2 - liveHeader || id <= state.latest)
                fail("Invalid logs.bin");
            if (at + liveHeader + len > n)
                break;
            string_view s(p + liveHeader, len);
            pushLive(state, src, at, id, s, false);
            at += liveHeader + len;
        }
        if (at == base)
            break;
    }
    file.seek(at);
    if (at < n && !SetEndOfFile(file.h))
        io(file.path);
}

string compressSpaces(string_view s) {
    string out;
    out.reserve(s.size());
    bool prev = false;
    for (char c : s) {
        bool ws = c == ' ' || c == '\t';
        if (!ws || !prev)
            out.push_back(ws ? ' ' : c);
        prev = ws;
    }
    return out;
}

bool hexString(const string& s, size_t n) {
    return s.size() == n && s.find_first_not_of("0123456789abcdefABCDEF") == string::npos;
}

Json style(Json v) {
    if (!v.is_object() || (v["line"] != "straight" && v["line"] != "elbow"))
        fail("text0058");
    Json r = {{"line", v["line"]}};
    for (auto key : {"dx", "dy"}) {
        auto& a = v[key];
        if (!a.is_null() && (!a.is_number() || abs(a.get<double>()) > 100000))
            fail("text0058");
        r[key] = a;
    }
    for (auto key :
         {"bubbleColor", "bubbleBorderColor", "textColor", "lineColor", "dotColor", "dotBorderColor"}) {
        if (!v[key].is_null()) {
            auto s = v.value(key, string{});
            if (!s.starts_with('#') || !hexString(s.substr(1), 6))
                fail("text0059");
        }
        r[key] = v[key];
    }

    struct Option {
        const char* key;
        double lo, hi, value;
    };

    for (auto [key, lo, hi, def] :
         {Option{"bubbleWidth", 1, 8, 1}, Option{"lineWidth", 1, 8, 1.5}, Option{"dotSize", 6, 24, 10},
          Option{"dotWidth", 0, 6, 2}, Option{"pointDx", -100000, 100000, 0}}) {
        auto a = v[key].is_null() ? Json(def) : v[key];
        if (!a.is_number() || a < lo || a > hi)
            fail("text0060");
        r[key] = a;
    }
    for (auto key : {"bubbleDash", "lineDash", "dotDash"}) {
        auto a = v[key].is_null() ? Json("solid") : v[key];
        if (a != "solid" && a != "dashed" && a != "dotted")
            fail("text0061");
        r[key] = a;
    }
    return r;
}

Json queryFields(const Json& data) {
    Json fields = Json::object();
    for (auto key : {"rules", "mode", "sensitive", "regex", "wholeWord", "level", "pid", "pids", "sourceFile",
                     "sourceFiles", "fields", "countKeywords"})
        if (data.contains(key))
            fields[key] = data.at(key);
    if (!fields.contains("rules"))
        fields["rules"] = Json::array();
    return fields;
}

// 外观变化不改变命中集合，切换颜色无需再次读取原始文件。
Json matchKey(Json fields) {
    Json active = Json::array();
    for (auto& rule : fields.at("rules")) {
        if (rule.is_object() && !rule.value("disabled", false)) {
            rule.erase("disabled");
            rule.erase("color");
            active.push_back(move(rule));
        }
    }
    fields["rules"] = move(active);
    return fields;
}
} // namespace

struct Engine::Impl {
    Path dir;
    Send send;
    mutex guard;
    State state;
    // 保留原有实时块的偏移数组，不复制正文，也不把 logs.bin 当作 UTF-8 文件索引。
    State captured;
    shared_ptr<Source> live;
    unique_ptr<File> log;
    u64 liveSize = 0, lastChange = 0, evicted = 0;
    vector<string> files;
    Json identity, query = Json{{"rules", Json::array()}};
    bool indexing = false, scanning = false, complete = true;
    u64 processed = 0, progress = 0, sealed = 0;
    int reuse = 0;
    string error;
    atomic<bool> stop = false, closing = false;
    atomic<u64> markTicket{}, cancelFind{}, cancelJump{}, cancelExport{};
    unordered_map<string, u64> channels;
    jthread worker;
    mutex annotationMutex;
    Json notes = Json::object(), contexts = Json::object(), styles = Json::object();
    Json defaults = {{"dotColor", "#ff0000"},
                     {"lineColor", "#ff0000"},
                     {"bubbleBorderColor", "#ff0000"},
                     {"textColor", "#ff0000"}};

    Impl(Path d, Send emit) : dir(move(d)), send(move(emit)) {
        fs::create_directories(dir);
        state.query = make_shared<Query>(query);
        if (!send)
            send = [](string, Json) {};
        auto path = dir / L"annotations.json";
        if (fs::exists(path)) {
            ifstream f(path, ios::binary);
            auto doc = Json::parse(f, nullptr, false);
            if (doc.is_object()) {
                if (doc["notes"].is_object())
                    notes = move(doc["notes"]);
                if (doc["contexts"].is_object())
                    contexts = move(doc["contexts"]);
                if (doc["styles"].is_object())
                    styles = move(doc["styles"]);
            }
        }
        live = make_shared<Source>();
        live->path = dir / L"logs.bin";
        if (fs::exists(live->path)) {
            ensureLive();
            restoreLive(state, live, *log);
            liveSize = log->size();
        }
    }

    ~Impl() { join(); }

    void ensureLive() {
        if (!log)
            log = make_unique<File>(live->path, GENERIC_READ | GENERIC_WRITE, OPEN_ALWAYS);
    }

    void join() {
        stop = true;
        if (worker.joinable())
            worker.join();
        stop = false;
    }

    void cancel(const string& name) {
        if (name == "all")
            closing = true;
        if (name == "all" || name == "cancel-files" || name == "cancel-query")
            stop = true;
        if (name == "all" || name == "find-cancel" || name == "cancel-query" || name == "cancel-files")
            ++cancelFind;
        if (name == "all" || name == "annotation-jump" || name == "note-resolve-cancel")
            ++cancelJump;
        if (name == "all")
            ++markTicket;
        if (name == "all" || name == "export-all")
            ++cancelExport;
    }

    // 预览版按窗口保留最近的只读结果。块与原始行索引共享，实时追加使用已有的写时复制。
    struct SavedResult {
        u64 key;
        State view;
    };

    vector<SavedResult> results;
    u64 review = 0, nextResult = 0;

    void resetResults() {
        results.clear();
        review = 0;
    }

    const State& displayed(bool filtered) const {
        if (filtered && review)
            for (const auto& r : results)
                if (r.key == review)
                    return r.view;
        return state;
    }

    Json resultHistory(const Json& data) {
        Lock lk(guard);
        auto op = data.value("op", string{});
        auto key = number(data, "key");
        if (op == "save") {
            if (indexing || !state.query->active() || !error.empty() || state.rev != number(data, "revision"))
                return nullptr;
            results.push_back({++nextResult, state});
            // 限制旧索引驻留量，至少保留最近一份。没有额外的日志正文副本。
            u64 bytes = 0;
            for (size_t i = results.size(); i > 0; --i) {
                auto& s = results[i - 1].view;
                bytes += s.matched * 4 + s.blocks.size() * sizeof(Block);
                if (i < results.size() && (bytes > 64ull * 1024 * 1024 || results.size() - i >= 20)) {
                    results.erase(results.begin(), results.begin() + i);
                    break;
                }
            }
            return {{"key", nextResult},
                    {"first", results.front().key},
                    {"count", state.matched},
                    {"total", state.total}};
        }
        if (op == "delete") {
            if (key != review)
                erase_if(results, [&](const auto& r) { return r.key == key; });
        } else {
            if (key && none_of(results.begin(), results.end(), [&](const auto& r) { return r.key == key; }))
                fail("text0246");
            review = key;
            ++cancelFind;
        }
        return true;
    }

    State snapshot(bool filtered = false) {
        Lock lock(guard);
        auto copy = displayed(filtered);
        copy.rev = state.rev;
        return copy;
    }

    void event(u64 rev) { send("query-state", {{"revision", rev}, {"indexing", false}}); }

    // 导出、定位和复制持有读锁。回收不等待慢读者，下次定时器再尝试。
    shared_mutex retention;
    void trimLive(u64 limit) {
        unique_lock access(retention, try_to_lock);
        if (!access) return;
        Lock lk(guard);
        auto& blocks = state.blocks;
        if (indexing || state.fileMode || !log || blocks.size() < 2 ||
            liveSize - blocks.front().base <= limit) return;
        size_t n = 0;
        while (n + 1 < blocks.size() && liveSize - blocks[n].base > limit) ++n;
        const auto start = blocks[n].base, removed = blocks[n].prior, hits = blocks[n].matchedPrior;
        DWORD done{};
        if (!DeviceIoControl(log->h, FSCTL_SET_SPARSE, nullptr, 0, nullptr, 0, &done, nullptr))
            fail("Rolling capture requires sparse file support (NTFS)");
        // 先提交恢复位置，再释放旧块，保留原始行号和其余块的文件偏移。
        char header[liveHeader];
        memcpy(header, &start, 8);
        memset(header + 8, 255, 4);
        log->seek(0);
        try {
            log->write(header, liveHeader);
        } catch (...) {
            log->seek(liveSize);
            throw;
        }
        log->seek(liveSize);
        FILE_ZERO_DATA_INFORMATION range{};
        // 重新覆盖上次边界所在的 64 KiB 单元，避免留下未释放的碎片。
        range.FileOffset.QuadPart = max<u64>(liveHeader, blocks.front().base & ~65535ull);
        range.BeyondFinalZero.QuadPart = start;
        const bool freed = DeviceIoControl(log->h, FSCTL_SET_ZERO_DATA, &range, sizeof(range),
                                          nullptr, 0, &done, nullptr) != FALSE;
        resetResults();
        state.bytes -= start - blocks.front().base - removed * liveHeader;
        evicted += removed;
        state.total -= removed;
        state.matched -= hits;
        blocks.erase(blocks.begin(), blocks.begin() + n);
        fill(state.ruleCounts.begin(), state.ruleCounts.end(), 0);
        for (auto& b : blocks) {
            b.prior -= removed;
            b.matchedPrior -= hits;
            const auto& counts = b.hits->ruleCounts;
            for (size_t k = 0; k < min(counts.size(), state.ruleCounts.size()); ++k)
                state.ruleCounts[k] += counts[k];
        }
        if (!freed) fail("Cannot release rolling log blocks");
    }

    void ingest(const vector<string>& lines, Json* hits = nullptr) {
        if (lines.empty())
            return;
        string bytes;
        bytes.reserve(lines.size() * 100);
        bool notify = false;
        {
            Lock lk(guard);
            if (state.fileMode)
                fail("text0246");
            ensureLive();
            u64 id = state.latest;
            for (auto& s : lines) {
                if (s.size() > lookahead * 2 - liveHeader)
                    fail("text0151");
                ++id;
                auto n = (u32)s.size();
                bytes.append((const char*)&id, 8);
                bytes.append((const char*)&n, 4);
                bytes += s;
            }
            try {
                // 整批写入成功后才更新内存索引。写入失败就退回上一个完整批次的末尾。
                log->write(bytes.data(), (u32)bytes.size());
            } catch (...) {
                log->seek(liveSize);
                SetEndOfFile(log->h);
                throw;
            }
            auto available = state.matched;
            vector<u64> delta(state.ruleCounts.size());
            for (auto& s : lines) {
                bool match =
                    !state.query->hasSourceFilter() && state.query->matches(s, delta.data());
                pushLive(state, live, liveSize, state.latest + 1, s, match,
                         indexing && sealed == state.blocks.size());
                // 独立计数存到所属块，淘汰时无需重扫日志。
                if (!delta.empty() && any_of(delta.begin(), delta.end(), [](auto v){ return v != 0; })) {
                    auto& index = state.blocks.back().hits;
                    if (index == emptyIndex || index.use_count() > 1)
                        index = make_shared<Index>(*index);
                    index->ruleCounts.resize(delta.size());
                    for (size_t k = 0; k < delta.size(); ++k) {
                        index->ruleCounts[k] += delta[k];
                        state.ruleCounts[k] += delta[k];
                        delta[k] = 0;
                    }
                }
                if (match && hits) {
                    size_t n = 0, units = 0;
                    while (n < s.size() && units < 160) {
                        auto b = (uint8_t)s[n];
                        units += b >= 0xf0 ? 2 : 1;
                        if (units > 160)
                            break;
                        n += b < 0xc0 ? 1 : b < 0xe0 ? 2 : b < 0xf0 ? 3 : 4;
                    }
                    if (hits->size() == 3)
                        hits->erase(hits->begin());
                    hits->push_back({{"id", state.latest}, {"text", s.substr(0, n)}});
                }
                if (indexing) {
                    // 后台还在统计旧行，新增块的命中排名尚未确定。先隐藏这段尾部，等前面的排名确定再合并。
                    state.blocks.back().matchedPrior = UINT64_MAX;
                    state.matched = available;
                }
                liveSize += liveHeader + s.size();
            }
            auto now = GetTickCount64();
            if (now - lastChange >= 16) {
                lastChange = now;
                notify = true;
            }
        }
        if (notify)
            send("changed", nullptr);
    }

    void freezeLive() {
        if (!state.total)
            return;
        auto src = make_shared<Source>(*live);
        if (!GetFileTime(log->h, nullptr, nullptr, &src->modified))
            io(src->path);
        Reader r;
        auto& first = state.blocks.front();
        r.window(first, 0);
        src->stamp = timestamp(r.text(first, 0, state.en), src->modified);
        captured = state;
        captured.query.reset();
        captured.matched = 0;
        for (auto& b : captured.blocks) {
            b.source = src;
            b.hits = emptyIndex;
            b.matchedPrior = 0;
        }
    }

    // 校验已知源文件的标识和首尾摘要。新增文件只索引自身，已有文件增长时重扫原末行所在块。
    void prepare(Blocks& jobs, Json& meta, bool& writeLines, bool& writeHits, const Json& qkey,
                 size_t& insertAt, Json& failed) {
        vector<shared_ptr<Source>> src;
        vector<string> paths;
        {
            Lock lk(guard);
            paths = files;
        }
        for (auto& p : paths) {
            if (stop)
                return;
            // 文件可能在枚举后被删除或锁定。只隔离单个来源的打开/读取错误。
            try {
                src.push_back(make_shared<Source>(inspect(p)));
            } catch (const runtime_error&) {
                failed.push_back(p);
            }
        }
        stable_sort(src.begin(), src.end(), [](const auto& a, const auto& b) { return a->stamp < b->stamp; });
        u64 bytes = captured.bytes;
        meta = Json::array();
        paths.clear();
        for (auto& s : src) {
            paths.push_back(s->name);
            meta.push_back(s->identity);
            bytes += s->bytes;
            for (u64 off = 0; off < s->bytes; off += chunk) {
                jobs.push_back(Block{s, off, min(off + chunk, s->bytes)});
            }
            // 时间相同或均无时间时，先采集的实时日志仍排在新追加文件之前。
            if (captured.total && s->stamp < captured.blocks.front().source->stamp)
                insertAt = jobs.size();
        }
        {
            Lock lk(guard);
            files = paths;
            state.bytes = bytes;
        }
        Cache index(dir / L"lines.idx");
        Cache hits(dir / L"hits.idx");
        if (!index.header.is_object() || !index.header.contains("files"))
            return;
        auto& old = index.header.at("files");
        if (!old.is_array() || old.empty() || old.size() > src.size())
            return;
        bool sameQuery = hits.header.is_object() && hits.header.value("query", Json()) == qkey &&
                         hits.header.value("files", Json()) == old &&
                         hits.arrays.size() == index.arrays.size();
        bool append = old.size() < src.size();
        // 插入较早的日志会改变后续文件的块号，按路径查原缓存位置。
        unordered_map<string, pair<size_t, size_t>> previous;
        size_t a = 0, b = 0;
        for (size_t i = 0; i < old.size(); ++i) {
            auto& entry = old[i];
            if (!entry.is_object() || !entry.contains("path") || !entry.at("path").is_string())
                return;
            auto size = number(entry, "size", UINT64_MAX);
            if (size == UINT64_MAX || size > INT64_MAX)
                return;
            previous.emplace(entry.at("path").get<string>(), pair{i, a});
            a += (size + chunk - 1) / chunk;
        }
        if (a != index.arrays.size())
            return;
        vector<pair<size_t, size_t>> keep;
        for (size_t i = 0; i < src.size(); ++i) {
            auto& s = *src[i];
            size_t newCount = (s.bytes + chunk - 1) / chunk;
            auto entry = previous.find(s.name);
            if (entry == previous.end()) {
                append = true;
                b += newCount;
                continue;
            }
            auto [oldIndex, start] = entry->second;
            previous.erase(entry);
            a = start;
            if (oldIndex != i)
                append = true;
            auto& prev = old[oldIndex];
            auto n = number(prev, "size");
            if (!prev.is_object() || n > s.bytes)
                return;
            size_t oldCount = (n + chunk - 1) / chunk;
            if (a + oldCount > index.arrays.size())
                return;
            size_t valid = oldCount;
            if (prev != meta[i]) {
                if (n >= s.bytes || prev.value("path", Json()) != s.name ||
                    prev.value("id", Json()) != s.identity["id"] ||
                    prev.value("vol", Json()) != s.identity["vol"] ||
                    prev.value("sig", Json()) != signature(File(s.path), n))
                    return;
                append = true;
                while (valid && index.arrays[a + valid - 1]->values().empty())
                    --valid;
                if (valid)
                    --valid;
            }
            for (size_t j = 0; j < valid; ++j) {
                auto lines = index.arrays[a + j]->values();
                auto& job = jobs[b + j];
                if ((!lines.empty() && lines.back() >= job.end - job.base) ||
                    (!j && (lines.empty() || lines.front())))
                    return;
                if (sameQuery) {
                    auto matches = hits.arrays[a + j]->values();
                    if (!matches.empty() && matches.back() >= lines.size())
                        sameQuery = false;
                }
                keep.emplace_back(a + j, b + j);
            }
            b += newCount;
        }
        if (!previous.empty())
            return;
        for (auto [from, to] : keep) {
            jobs[to].lines = index.arrays[from];
            if (sameQuery)
                jobs[to].hits = hits.arrays[from];
        }
        writeLines = append;
        writeHits = append || !sameQuery;
        Lock lk(guard);
        reuse = append ? 2 : 1;
    }

    void run(bool fresh, Blocks jobs, Json meta, shared_ptr<const Query> q, bool en, u64 rev, bool fileMode,
             Json qkey, Json failed) {
        string message;
        try {
            bool writeLines = fresh, writeHits = fileMode;
            if (fresh) {
                size_t insertAt = 0;
                prepare(jobs, meta, writeLines, writeHits, qkey, insertAt, failed);
                if (!stop && captured.total) {
                    jobs.insert(jobs.begin() + insertAt, captured.blocks.begin(), captured.blocks.end());
                    for (size_t i = insertAt; i < insertAt + captured.blocks.size(); ++i)
                        jobs[i].liveFirst = jobs[i].first;
                }
            }
            if (stop)
                return;
            const auto fileBlocks = jobs.size() - captured.blocks.size();
            unique_ptr<Writer> idx, hits;
            if (writeLines)
                idx = make_unique<Writer>(dir / L"lines.idx", Json{{"files", meta}, {"count", fileBlocks}});
            if (writeHits && q->active())
                hits = make_unique<Writer>(
                    dir / L"hits.idx",
                    Json{{"files", meta}, {"count", fileBlocks}, {"query", qkey}, {"terms", q->ruleCount()}});
            auto publish = [&](size_t i, Block& b) {
                if (idx && !b.liveFirst) {
                    idx->trim(state, guard, true, false);
                    idx->put(b.lines, i);
                }
                if (hits && !b.liveFirst) {
                    hits->trim(state, guard, false, false);
                    hits->put(b.hits, i, q->ruleCount());
                }
                Lock lk(guard);
                // 仅发布线程归并分块统计，不在每行匹配时加锁。
                if (b.hits->ruleCounts.size() == state.ruleCounts.size())
                    for (size_t k = 0; k < state.ruleCounts.size(); ++k)
                        state.ruleCounts[k] += b.hits->ruleCounts[k];
                processed += b.count();
                if (fresh) {
                    progress += b.end - b.base - (b.liveFirst ? liveHeader * b.count() : 0);
                    state.append(b);
                } else {
                    auto& current = state.blocks[i];
                    current.hits = b.hits;
                    current.matchedPrior = state.matched;
                    state.matched += b.count(true);
                }
                b.lines.reset();
                b.hits.reset();
            };
            if (writeLines || writeHits || !fileMode || (captured.total && q->active()))
                parallel(jobs, *q, en, stop, publish);
            else
                for (size_t i = 0; i < jobs.size() && !stop; ++i)
                    publish(i, jobs[i]);
            if (stop)
                return;
            // 扫描期间外部程序也能改写原文件。发布缓存前再次比对标识，避免索引指向另一版数据。
            if (fileMode && (idx || hits)) {
                for (const auto& m : meta) {
                    if (stop)
                        return;
                    if (inspect(m.at("path").get<string>()).identity != m)
                        fail("text0126");
                }
                if (idx) {
                    idx->trim(state, guard, true, true);
                    idx->commit();
                }
                if (hits) {
                    hits->trim(state, guard, false, true);
                    hits->commit();
                }
            }
            {
                Lock lk(guard);
                if (fresh) {
                    identity = move(meta);
                    complete = true;
                }
            }
            if (fresh)
                prune();
        } catch (const exception& e) {
            message = e.what();
            if (message == "text0126")
                message = en ? "Source changed. Reopen the files." : "源文件已改变，请重新打开。";
        }
        {
            Lock lk(guard);
            if (!fileMode) {
                state.matched = 0;
                for (auto& b : state.blocks) {
                    b.matchedPrior = state.matched;
                    state.matched += b.count(true);
                }
                processed = state.total;
            }
            indexing = scanning = false;
            error = message;
        }
        if (!stop && fresh)
            send("import-finished", {{"count", files.size()}, {"failed", failed}, {"ok", message.empty()}});
        if (!stop && !failed.empty())
            send("import-failures", failed);
        event(rev);
    }

    Json configure(const string& name, const Json& data) {
        if (name == "cancel-files" || name == "live") {
            Lock lk(guard);
            if (!state.fileMode)
                return {{"revision", state.rev}};
        }
        Json next = query;
        if (name == "rules")
            next = queryFields(data);
        if (name == "files" && data.contains("query"))
            next = queryFields(data.at("query"));
        if (name == "live") {
            next.erase("sourceFile");
            next.erase("sourceFiles");
        }
        if (name == "cancel-query")
            next = {{"rules", Json::array()}};
        auto q = make_shared<Query>(next);
        vector<string> paths;
        if (name == "files") {
            paths = data.at("paths").get<vector<string>>();
            if (paths.empty())
                fail("text0216");
        }
        join();
        ++cancelFind;
        bool background = false;
        u64 rev;
        {
            Lock lk(guard);
            if (name == "cancel-files") {
                scanning = indexing = false;
                return {{"revision", state.rev}};
            }
            review = 0;
            if (name == "files" || name == "live")
                resetResults();
            rev = ++state.rev;
            if (name == "live" && state.fileMode) {
                const bool en = state.en;
                state = move(captured);
                captured = State{};
                for (auto& b : state.blocks)
                    b.source = live;
                state.rev = rev;
                state.en = en;
                files.clear();
                identity = nullptr;
                progress = 0;
                if (log && !state.total)
                    restoreLive(state, live, *log);
                complete = true;
            }
            if (data.contains("language"))
                state.en = data.at("language") == "en";
            if (name == "files") {
                if (!data.value("includeLive", false))
                    captured = State{};
                else if (!state.fileMode)
                    freezeLive();
                files = move(paths);
                state.fileMode = true;
                complete = false;
            }
            // 取消加载会先停止文件任务，再清空查询。保留已读前缀，只有新文件、
            // 有效的新查询或仍在加载的文件才启动完整扫描。
            bool fresh = state.fileMode && !complete && (name == "files" || q->active() || scanning);
            if (fresh) {
                state.blocks.clear();
                state.bytes = state.total = state.latest = progress = 0;
                reuse = 0;
            }
            // 查询被取消时可能只发布了部分命中。即使条件相同，也不能把这个前缀当成完整结果。
            const bool resultsReady = !state.fileMode || !q->active() || processed == state.total;
            const bool unchanged = name == "rules" && complete && !indexing && resultsReady &&
                                   error.empty() && matchKey(query) == matchKey(next);
            state.query = q;
            query = move(next);
            if (!unchanged)
                scannedReset();
            error.clear();
            scanning = fresh;
            indexing = background = fresh || (!unchanged && state.total && q->active());
            // 后台线程只处理此刻已有的块。实时采集从新块开始追加，避免修改扫描中的索引。
            sealed = state.blocks.size();
            if (background) {
                auto fingerprint = matchKey(query);
                fingerprint["terms"] = q->ruleCount();
                fingerprint["language"] = state.en ? "en" : "zh-CN";
                worker = jthread(&Impl::run, this, fresh, state.blocks, identity, q, state.en, rev,
                                 state.fileMode, move(fingerprint), data.value("failed", Json::array()));
            }
        }
        if (!background)
            event(rev);
        return {{"revision", rev}};
    }

    void scannedReset() {
        state.ruleCounts.assign(state.query->ruleCount(), 0);
        processed = state.matched = 0;
        for (auto& b : state.blocks) {
            b.hits = emptyIndex;
            b.matchedPrior = state.query->active() ? UINT64_MAX : 0;
        }
    }

    Json stats() {
        Lock lk(guard);
        auto& s = state;
        Json out = {{"queryRunning", indexing && s.query->active()},
                    {"queryProcessed", scanning ? progress : processed},
                    {"queryTotal", scanning ? s.bytes : s.total},
                    {"scanning", scanning},
                    {"filesComplete", complete},
                    {"total", s.total},
                    {"matched", displayed(true).matched},
                    {"review", review},
                    {"ruleCounts", displayed(true).ruleCounts},
                    {"bytes", s.bytes},
                    {"evicted", evicted},
                    {"indexing", indexing},
                    {"revision", s.rev},
                    {"latestId", s.latest},
                    {"fileMode", s.fileMode},
                    {"includeLive", s.fileMode ? captured.total != 0 : s.total != 0},
                    {"progress", progress},
                    {"error", error},
                    {"files", files}};
        if (s.fileMode) {
            const char* zh[] = {"重建索引", "完整复用", "增量更新"};
            const char* en[] = {"Rebuilding index", "Cache reused", "Incremental update"};
            out["cacheReuse"] = (s.en ? en : zh)[reuse];
        }
        return out;
    }

    // DOM 的选择端点按 UTF-16 单元计数。只在选区首尾定位字节边界，代理对不可切开。
    static size_t endpoint(string_view text, u64& units, bool right) {
        size_t i = 0;
        while (i < text.size() && units) {
            auto lead = (uint8_t)text[i];
            size_t width = lead < 0xc0 ? 1 : lead < 0xe0 ? 2 : lead < 0xf0 ? 3 : 4;
            if (width == 4 && units == 1) {
                units = 0;
                return right ? i + width : i;
            }
            units -= width == 4 ? 2 : 1;
            i += width;
        }
        return i;
    }

    // 直接遍历面板索引快照，避免虚拟窗口漏行。整行保留 UTF-8，交给剪贴板统一转换。
    Json copyRange(const Json& j, size_t cap = 32ull * 1024 * 1024) {
        auto s = snapshot(j.value("filtered", false));
        const bool filtered = j.value("filtered", false);
        const u64 first = number(j, "start"), end = number(j, "end");
        if (number(j, "revision", UINT64_MAX) != s.rev || end > s.count(filtered) || end <= first)
            fail("text0246");
        if (end - first > cap / 2 + 1)
            return false;
        Reader r;
        string out;
        out.reserve(min<u64>((end - first) * 128, 1024 * 1024));
        // UTF-16 单元数不会大于 UTF-8 字节数。接近上限时才分批精确计数，已检查部分不再扫描。
        size_t checked = 0, units = 0;
        auto overLimit = [&](bool final) {
            auto pending = out.size() - checked;
            if (out.size() <= cap || !pending || (checked && !final && pending < 1024 * 1024))
                return false;
            units += MultiByteToWideChar(CP_UTF8, 0, out.data() + checked, (int)pending, nullptr, 0);
            checked = out.size();
            return units > cap;
        };
        auto from = number(j, "from"), to = number(j, "to", UINT64_MAX);
        bool overflow = s.visit(first, end, filtered, true, [&](const Block& b, u32 k, u64 rank) {
            if (rank != first)
                out += "\r\n";
            u64 lo = rank == first ? from : 0, hi = rank + 1 == end ? to : UINT64_MAX;
            if (hi <= lo)
                return overLimit(false);
            auto append = [&](string_view part) {
                string valid;
                if (lo || hi != UINT64_MAX) {
                    valid = cleanUTF8(part);
                    part = valid;
                    auto start = endpoint(part, lo, false);
                    auto stop = hi == UINT64_MAX ? part.size() : endpoint(part, hi, true);
                    part = part.substr(start, stop > start ? stop - start : 0);
                }
                if (part.find('\0') != string_view::npos)
                    return true;
                out += part;
                return overLimit(false);
            };
            r.window(b, k);
            if (b.source->live())
                return append(r.text(b, k, s.en));

            // 不使用截断后的预览。长行分段读取，缓冲边界处的 CR 和未完成字符留到下一段。
            const auto begin = b.pos(k);
            u64 pos = begin;
            while (pos < b.source->bytes && hi) {
                if (pos != begin)
                    r.load(b.source->path, pos, min(b.source->bytes, pos + 128 * 1024));
                string_view part(r.buffer.data() + (pos - r.base), (size_t)(r.limit - pos));
                auto lf = part.find('\n');
                bool done = lf != string_view::npos || r.limit == b.source->bytes;
                if (lf != string_view::npos)
                    part = part.substr(0, lf);
                if (!done && (uint8_t)part.back() >= 0x80) {
                    size_t tail = part.size() - 1;
                    while (tail && part.size() - tail < 4 && ((uint8_t)part[tail] & 0xc0) == 0x80)
                        --tail;
                    auto lead = (uint8_t)part[tail];
                    size_t width = lead < 0xc0 ? 1 : lead < 0xe0 ? 2 : lead < 0xf0 ? 3 : 4;
                    if (part.size() - tail < width)
                        part = part.substr(0, tail);
                }
                if (part.ends_with('\r'))
                    part.remove_suffix(1);
                auto next = pos + part.size();
                if (pos == begin && part.starts_with("\xef\xbb\xbf"))
                    part.remove_prefix(3);
                if (append(part))
                    return true;
                if (done)
                    break;
                if (next <= pos)
                    fail("text0126");
                pos = next;
            }
            return false;
        });
        if (overflow || overLimit(true))
            return false;
        return Json(std::move(out));
    }

    Json page(const Json& j) {
        bool filtered = j.value("filtered", false);
        u64 size = pageSize(j);
        State s;
        bool busy, building;
        {
            Lock lk(guard);
            busy = indexing && (!filtered || state.query->active());
            building = scanning;
            s = displayed(filtered || j.contains("aroundId"));
            s.rev = state.rev;
        }
        u64 count = min(s.count(filtered), number(j, "limit", UINT64_MAX));
        u64 pages = max<u64>(1, (count + size - 1) / size);
        u64 p =
            j.contains("page") && j.at("page") == "last" ? pages : clamp<u64>(number(j, "page", 1), 1, pages);
        u64 first = (p - 1) * size, last = min(count, first + size);
        // 连续滚动时前后各预取最多 96 行。跟随末尾时从总行数向前取满一屏，避免刚跨块只剩几行。
        if (j.value("continuous", false)) {
            if (j.contains("page") && j.at("page") == "last")
                first = count > size ? count - size : 0;
            first -= min<u64>(first, 96);
            last += min<u64>(count - last, 96);
        }
        // 在全部日志的行序中取前后各一千行。滚动时按预览内偏移分段读取，行号有缺口也不影响定位。
        u64 previewCount = 0, pivot = 0, offset = 0;
        if (j.contains("aroundId")) {
            const auto center = s.rank(number(j, "aroundId"), false);
            pivot = min<u64>(center, 1000);
            const auto base = center - pivot;
            previewCount = min(count, center + 1001) - base;
            offset = min(number(j, "aroundIndex", pivot - min<u64>(pivot, 120)),
                         previewCount - min<u64>(previewCount, 241));
            first = base + offset;
            last = min(base + previewCount, first + 241);
        }
        Json rows = Json::array();
        rows.get_ref<Json::array_t&>().reserve(last - first);
        Reader reader;
        s.visit(first, last, filtered, true, [&](auto& b, u32 k, u64) {
            rows.push_back(s.row(reader, b, k, last - first > 1000 ? 16 : 1000));
            return false;
        });
        Json result = {{"count", count}, {"pages", pages},    {"page", p},
                       {"size", size},   {"revision", s.rev}, {"indexing", busy}};
        if (j.contains("aroundId"))
            result["preview"] = {{"count", previewCount}, {"pivot", pivot}, {"offset", offset}};
        if (s.fileMode)
            result["orderVersion"] = building ? 0 : 1;
        // 命中行沿用原始行号，直接从索引取末行，避免滚动时列宽随可见行变化。
        result["lastLineId"] = count ? s.at(count - 1, filtered) : 0;
        result["start"] = first;
        result["rows"] = move(rows);
        return result;
    }

    Json locate(const Json& data) {
        Lock lk(guard);
        bool filtered = data.value("filtered", false);
        auto direction = data.value("direction", string{});
        auto id = number(data, "line", data.contains("line") ? UINT64_MAX : 0);
        if (id > 9007199254740991ULL)
            fail("text0243");
        // 直接使用当前索引里的首个非空块，兼容重载后文件排序和行号的变化。
        if (data.contains("sourcePath")) {
            const auto& path = data.at("sourcePath").get_ref<const string&>();
            id = 0;
            for (const auto& block : state.blocks) {
                if (block.count() && !block.source->live() && block.source->name == path) {
                    id = block.first;
                    break;
                }
            }
        } else if (data.value("edge", string{}) == "oldest")
            id = state.at(0, filtered);
        else if (direction == "next" || direction == "prev") {
            if (!state.query->active())
                fail("text0446");
            auto r = state.rank(id + (direction == "next"), true);
            id = state.at(r - (direction == "prev"), true);
            if (!id)
                fail("text0244");
        }
        auto r = state.rank(id, filtered);
        if (!id || state.at(r, filtered) != id)
            fail("text0245");
        return {{"id", id}, {"page", r / pageSize(data) + 1}, {"revision", state.rev}};
    }

    Json find(const Json& j) {
        auto channel = j.value("channel", string{});
        // 全局令牌用于切换数据源时取消全部查找，通道序号只淘汰同一窗口此前的查找。
        u64 token = cancelFind.load(), ticket;
        {
            Lock lk(guard);
            ticket = ++channels[channel];
        }
        auto check = [&] {
            Lock lk(guard);
            if (closing || token != cancelFind || channels[channel] != ticket)
                fail("text0153");
        };
        auto needle = j.value("query", string{});
        if (needle.empty() ||
            MultiByteToWideChar(CP_UTF8, 0, needle.data(), (int)needle.size(), nullptr, 0) > 65536)
            fail("text0152");
        bool filtered = j.value("filtered", false), forward = j.value("direction", 1) >= 0;
        Query match(j);
        optional<Query> spaces, anchorTerm;
        if (needle.find_first_of(" \t") != string::npos &&
            !j.value("options", Json::object()).value("regex", false)) {
            Json alt = j;
            alt["query"] = compressSpaces(needle);
            spaces.emplace(alt);
            string longest;
            for (size_t start = 0; start < needle.size();) {
                auto end = needle.find_first_of(" \t", start);
                auto part = needle.substr(start, end - start);
                if (part.size() > longest.size())
                    longest = move(part);
                if (end == string::npos)
                    break;
                start = end + 1;
            }
            if (!longest.empty()) {
                bool sensitive = j.value("options", Json::object()).value("sensitive", false);
                anchorTerm.emplace(Json{{"query", longest}, {"options", {{"sensitive", sensitive}}}});
            }
        }
        bool whitespace = false;
        u64 anchor = number(j, "anchor");
        int offset = j.value("offset", 0);
        State s;
        Reader reader;
        for (;;) {
            check();
            {
                Lock lk(guard);
                if (!error.empty())
                    fail(error);
                if (!scanning && (!filtered || !indexing)) {
                    s = displayed(filtered);
                    s.rev = state.rev;
                    if (!state.fileMode && state.total)
                        reader.open(live->path);
                    break;
                }
            }
            Sleep(10);
        }
        Json found = nullptr;
        auto pass = [&](u64 start, u64 end, bool wrapped) {
            return s.visit(start, end, filtered, forward, [&](const Block& b, u32 i, u64 rank) {
                if (!(rank & 255))
                    check();
                reader.block(b);
                auto text = reader.text(b, i, s.en);
                auto id = b.id(i);
                int cursor = !wrapped && id == anchor ? offset : (forward ? 0 : INT_MAX);
                auto h = match.find(text, cursor, forward);
                if (!h.is_null()) {
                    h["id"] = id;
                    found = move(h);
                    return true;
                }
                if (!whitespace && spaces && (!anchorTerm || anchorTerm->matches(text)) &&
                    text.find_first_of(" \t") != string_view::npos)
                    whitespace = !spaces->find(compressSpaces(text), 0, true).is_null();
                return false;
            });
        };
        auto count = s.count(filtered);
        auto start = anchor ? s.rank(anchor, filtered) : 0;
        auto end = anchor ? s.rank(anchor + 1, filtered) : count;
        if (forward) {
            if (!pass(start, count, false) && anchor)
                pass(0, end, true);
        } else if (!pass(0, end, false) && anchor)
            pass(start, count, true);
        check();
        if (found.is_null())
            return {{"match", nullptr},
                    {"searchedAllPages", true},
                    {"revision", s.rev},
                    {"whitespaceMismatch", whitespace}};
        return {{"match", found}, {"revision", s.rev}};
    }

    // 先在锁内取得快照，再在锁外写文件。导出期间新采集的行不属于本次导出。
    Json exportAll(const Json& j) {
        auto destination = pathOf(j.at("destination").get<string>());
        auto token = cancelExport.load();
        Reader r;
        bool filtered = j.value("filtered", false);
        State s;
        {
            Lock lk(guard);
            if (closing)
                fail("text0246");
            if (indexing)
                fail("text0450");
            if (filtered && !state.query->active())
                fail("text0446");
            for (auto& file : files)
                if (sameFile(destination, pathOf(file)))
                    fail("text0125");
            if (sameFile(destination.parent_path(), dir))
                fail("text0125");
            s = displayed(filtered);
            s.rev = state.rev;
            if (!s.fileMode && s.total)
                r.open(live->path);
        }
        auto n = s.count(filtered);
        // 每次只写一个临时分卷。按完整行切分，重名时原子尝试下一个序号。
        const bool automatic = j.value("autoName", false);
        const u64 cap = automatic ? j.value("partBytes", u64{}) : 0;
        auto bound = [](u64 ms) { return (ms + 11644473600000ULL) * 10000ULL; };
        const u64 from = j.contains("from") ? bound(j.at("from").get<u64>()) : 0;
        const u64 to = j.contains("to") ? bound(j.at("to").get<u64>()) : UINT64_MAX;
        FILETIME now{};
        GetSystemTimeAsFileTime(&now);
        u64 written = 0, bytes = 0, parts = 0, stamp = UINT64_MAX;
        const Source* source = nullptr;
        unique_ptr<File> out;
        try {
            string buffer;
            buffer.reserve(chunk + lookahead);
            auto flush = [&]() {
                if (buffer.empty())
                    return;
                out->write(buffer.data(), (u32)buffer.size());
                bytes += buffer.size();
                buffer.clear();
            };
            auto finish = [&]() {
                if (!out)
                    return;
                flush();
                if (!automatic)
                    out->commit(destination);
                else {
                    out->close();
                    auto stem = destination.stem().wstring();
                    for (unsigned i = 0;; ++i) {
                        auto target =
                            destination.parent_path() / (stem + (i ? L"_" + to_wstring(i) : L"") + L".log");
                        if (MoveFileW(out->path.c_str(), target.c_str()))
                            break;
                        auto err = GetLastError();
                        if (err != ERROR_ALREADY_EXISTS && err != ERROR_FILE_EXISTS)
                            io(target);
                    }
                }
                out.reset();
                bytes = 0;
                ++parts;
            };
            auto beginLine = [&](const Block& b, string_view line, u64 size) {
                if (source != b.source.get()) {
                    source = b.source.get();
                    stamp = UINT64_MAX;
                }
                bool split = cap && bytes + buffer.size() && bytes + buffer.size() + size + 2 > cap;
                // 无时间的堆栈续行继承同一文件上条记录的时间。
                // 无时间过滤的单文件导出只需解析首行，避免逐行调用系统时区转换。
                if (from || to != UINT64_MAX || (automatic && (!out || cap))) {
                    auto t = timestamp(line, s.fileMode ? source->modified : now);
                    if (t != UINT64_MAX)
                        stamp = t;
                    if ((from || to != UINT64_MAX) && (stamp == UINT64_MAX || stamp < from || stamp > to))
                        return false;
                }
                if (split)
                    finish();
                if (!out) {
                    if (automatic) {
                        auto time = stamp == UINT64_MAX ? ticks(now) : stamp;
                        FILETIME ft{DWORD(time), DWORD(time >> 32)}, local{};
                        SYSTEMTIME d{};
                        FileTimeToLocalFileTime(&ft, &local);
                        FileTimeToSystemTime(&local, &d);
                        wchar_t name[80];
                        swprintf_s(name, L"%04u-%02u-%02u_%02u-%02u-%02u-%03u.log", d.wYear, d.wMonth, d.wDay,
                                   d.wHour, d.wMinute, d.wSecond, d.wMilliseconds);
                        destination = destination.parent_path() / name;
                    }
                    out = make_unique<File>(destination.wstring() + L"." + to_wstring(GetCurrentProcessId()) +
                                                L"." + to_wstring(GetTickCount64()) + L".partial",
                                            GENERIC_WRITE, CREATE_NEW);
                }
                ++written;
                return true;
            };
            u64 last = 0;
            s.visit(0, n, filtered, true, [&](const Block& b, u32 k, u64 rank) {
                if (token != cancelExport)
                    fail("text0246");
                if (!b.source->live()) {
                    auto off = b.pos(k);
                    bool done = false;
                    while (!done) {
                        auto end = min(b.source->bytes, off + chunk);
                        if (off >= r.base && off < r.limit && r.file && r.file->path == b.source->path)
                            end = r.limit;
                        auto p = r.load(b.source->path, off, end);
                        auto lf = (const char*)memchr(p, '\n', end - off);
                        auto len = lf ? (u64)(lf - p) : end - off;
                        done = lf || end == b.source->bytes;
                        if (done && len && p[len - 1] == '\r')
                            --len;
                        else if (done && !len && !buffer.empty() && buffer.back() == '\r')
                            buffer.pop_back();
                        if (off == b.pos(k) &&
                            !beginLine(b, {p, (size_t)len}, done ? len : max<u64>(len, cap)))
                            return false;
                        buffer.append(p, len);
                        if (!done) {
                            if (buffer.back() == '\r') {
                                buffer.pop_back();
                                flush();
                                buffer.push_back('\r');
                            } else
                                flush();
                        }
                        off = end;
                        if (token != cancelExport)
                            fail("text0246");
                    }
                } else {
                    r.block(b);
                    auto line = r.text(b, k, s.en);
                    if (!beginLine(b, line, line.size()))
                        return false;
                    buffer.append(line);
                }
                buffer += "\r\n";
                if (buffer.size() >= chunk)
                    flush();
                if (!(rank & 511)) {
                    auto now = GetTickCount64();
                    if (now - last >= 60) {
                        last = now;
                        send("export-progress", {{"written", rank + 1}, {"total", n}});
                    }
                }
                return false;
            });
            finish();
            send("export-progress", {{"written", n}, {"total", n}});
            return {{"count", written}, {"parts", parts}};
        } catch (...) {
            if (out) {
                out->close();
                DeleteFileW(out->path.c_str());
            }
            throw;
        }
    }

    Json clearRange(const Json& j) {
        u64 removed = 0, rev = 0;
        {
            Lock lk(guard);
            if (state.fileMode)
                fail("text0447");
            if (number(j, "revision", UINT64_MAX) != state.rev)
                fail("text0448");
            if (indexing)
                fail("text0449");
            bool filtered = j.value("filtered", false);
            if (filtered && !state.query->active())
                fail("text0446");
            auto scope = j.value("scope", string{});
            unordered_set<u64> ids;
            u64 lo = 0, hi = state.count(filtered);
            if (scope == "range") {
                u64 x = number(j, "from"), y = number(j, "to");
                if (!x || x > y || y > 9007199254740991ULL)
                    fail("text0090");
                const auto unit = j.value("continuous", false) ? 1 : pageSize(j);
                lo = min<u64>(x - 1, hi) * unit;
                hi = min<u64>(y, hi) * unit;
            } else if (scope == "current") {
                if (!j.contains("ids") || !j.at("ids").is_array() || j.at("ids").size() > 20000)
                    fail("text0092");
                for (auto& id : j.at("ids"))
                    if (id.is_number_integer())
                        ids.insert(id.get<u64>());
            } else if (scope != "window")
                fail("text0091");
            // 复制保留的记录到同卷临时文件，只有全部成功才替换。保留其原始 ID。
            File temp(dir / L"logs.bin.part", GENERIC_READ | GENERIC_WRITE, CREATE_ALWAYS);
            State kept;
            kept.en = state.en;
            kept.query = state.query;
            kept.ruleCounts.resize(kept.query->ruleCount());
            kept.rev = state.rev + 1;
            string batch;
            batch.reserve(chunk + lookahead);
            u64 bytes = 0, matched = 0;
            Reader reader;
            state.visit(0, state.total, false, true, [&](const Block& b, u32 i, u64 rank) {
                auto id = b.id(i);
                auto kHit = matched - b.matchedPrior;
                bool hit = kHit < b.count(true) && b.ordinal(kHit, true) == i;
                auto k = filtered ? matched : rank;
                if (hit)
                    ++matched;
                if (scope == "current" ? ids.contains(id) : ((!filtered || hit) && k >= lo && k < hi)) {
                    ++removed;
                    return false;
                }
                reader.block(b);
                auto s = reader.text(b, i, kept.en);
                auto n = (u32)s.size();
                batch.append((const char*)&id, 8);
                batch.append((const char*)&n, 4);
                batch.append(s);
                pushLive(kept, live, bytes, id, s, hit);
                if (!kept.ruleCounts.empty() && !kept.query->hasSourceFilter()) {
                    auto& counts = kept.blocks.back().hits->ruleCounts;
                    counts.resize(kept.ruleCounts.size());
                    kept.query->matches(s, counts.data());
                }
                bytes += liveHeader + n;
                if (batch.size() >= chunk) {
                    temp.write(batch.data(), (u32)batch.size());
                    batch.clear();
                }
                return false;
            });
            temp.write(batch.data(), (u32)batch.size());
            for (const auto& block : kept.blocks)
                for (size_t k = 0; k < block.hits->ruleCounts.size(); ++k)
                    kept.ruleCounts[k] += block.hits->ruleCounts[k];
            reader.file.reset();
            log.reset();
            try {
                temp.commit(live->path);
            } catch (...) {
                ensureLive();
                log->seek(liveSize);
                throw;
            }
            kept.latest = state.latest;
            resetResults();
            state = move(kept);
            liveSize = bytes;
            processed = state.total;
            rev = state.rev;
            ++cancelFind;
            ensureLive();
            log->seek(liveSize);
        }
        prune();
        return {{"removed", removed}, {"revision", rev}};
    }

    Json initialStyle() const {
        Json v = {{"line", "straight"}, {"dx", nullptr}, {"dy", nullptr}};
        v.update(defaults);
        for (auto field : {"dotColor", "lineColor", "bubbleBorderColor", "textColor"})
            if (v[field].is_null())
                v[field] = "#ff0000";
        return style(v);
    }

    // 按任务开始时的全部日志快照扫描。每组收藏沿用查询引擎的组合规则，不修改当前筛选。
    Json markFavorites(const Json& data) {
        const auto ticket = number(data, "ticket");
        State s;
        {
            Lock lock(guard);
            if (scanning || indexing || !complete)
                fail(state.en ? "Wait for indexing to finish." : "请等待索引完成后再标注。");
            if (state.rev != number(data, "revision", UINT64_MAX))
                fail("text0246");
            s = state;
        }
        auto cancelled = [&] { return closing || ticket != markTicket; };
        const Json aborted = {{"cancelled", true}};
        if (cancelled())
            return aborted;
        const auto& items = data.at("items");
        if (!items.is_array() || items.size() > 100)
            fail("text0135");

        // 描述长度及去重编号每条收藏只算一次，避免在高命中率下反复分配字符串。
        struct MarkRule {
            Query query;
            string description;
            size_t units, group;
        };

        vector<MarkRule> queries;
        unordered_map<string, size_t> groups;
        for (const auto& item : items) {
            if (cancelled())
                return aborted;
            auto desc = item.value("description", string{});
            if (desc.find_first_not_of(" \t\r\n") == string::npos)
                continue;
            Query q(item);
            if (q.active()) {
                auto group = groups.emplace(desc, groups.size()).first->second;
                auto units = MultiByteToWideChar(CP_UTF8, 0, desc.data(), (int)desc.size(), nullptr, 0);
                queries.push_back({move(q), move(desc), (size_t)units, group});
            }
        }
        if (queries.empty())
            fail(s.en ? "Select a favorite with a description and active conditions."
                      : "请选择带描述且条件有效的收藏。");
        vector<u64> reported(groups.size(), UINT64_MAX);
        unordered_set<string> existing;
        {
            Lock lock(annotationMutex);
            for (auto& [key, value] : notes.items())
                existing.insert(key);
        }
        // 只暂存命中行，不在每行上构造 JSON，进度通知限制在每秒约十次。
        Reader reader;
        Json pending = Json::object();
        u64 scanned = 0, skipped = 0, oversized = 0, bytes = 0;
        bool limited = false;
        auto report = [&] {
            send("mark-progress", {{"done", scanned}, {"total", s.total}, {"found", pending.size()}});
        };
        report();
        auto last = GetTickCount64();
        s.visit(0, s.total, false, true, [&](const Block& b, u32 k, u64 rank) {
            if (cancelled())
                return true;
            if (!(rank % 128) && GetTickCount64() - last >= 100) {
                last = GetTickCount64();
                {
                    Lock lock(guard);
                    if (state.rev != s.rev)
                        fail("text0246");
                }
                report();
            }
            reader.block(b);
            auto text = reader.text(b, k, s.en);
            string body;
            size_t units = 0;
            for (const auto& [q, desc, n, group] : queries) {
                if (reported[group] == rank || !q.matches(text))
                    continue;
                reported[group] = rank;
                if (units + n + !body.empty() > 2000) {
                    ++oversized;
                    break;
                }
                if (!body.empty()) {
                    body += '\n';
                    ++units;
                }
                body += desc;
                units += n;
            }
            ++scanned;
            if (body.empty())
                return false;
            auto row = s.row(reader, b, k);
            auto key = row.at("noteKey").get<string>();
            if (existing.contains(key) || pending.contains(key)) {
                ++skipped;
                return false;
            }
            bytes += body.size() + row.at("text").get_ref<const string&>().size();
            if (existing.size() + pending.size() >= 10000 || bytes > 24ull * 1024 * 1024) {
                limited = true;
                return true;
            }
            row.erase("noteKey");
            pending[key] = {{"body", move(body)}, {"row", move(row)}};
            return false;
        });
        if (cancelled())
            return aborted;
        report();
        // 和手工编辑串行提交。写临时文件期间不持有日志锁，提交前复核来源及取消状态。
        size_t added = 0;
        if (!pending.empty()) {
            Lock lock(annotationMutex);
            const auto initial = initialStyle();
            Json staged = {{"notes", notes}, {"contexts", contexts}, {"styles", styles}};
            for (auto& [key, value] : pending.items()) {
                if (notes.contains(key)) {
                    ++skipped;
                    continue;
                }
                if (notes.size() + added >= 10000) {
                    limited = true;
                    break;
                }
                staged["notes"][key] = move(value["body"]);
                staged["contexts"][key] = move(value["row"]);
                staged["styles"][key] = initial;
                ++added;
            }
            if (cancelled())
                return aborted;
            auto serialized = staged.dump();
            File tmp(dir / L"annotations.json.part", GENERIC_WRITE, CREATE_ALWAYS);
            tmp.write(serialized.data(), (u32)serialized.size());
            Lock stateLock(guard);
            if (cancelled())
                return aborted;
            if (state.rev != s.rev)
                fail("text0246");
            tmp.commit(dir / L"annotations.json");
            notes.swap(staged["notes"]);
            contexts.swap(staged["contexts"]);
            styles.swap(staged["styles"]);
        }
        if (added)
            send("annotations-changed", nullptr);
        return {{"added", added},     {"skipped", skipped}, {"oversized", oversized},
                {"limited", limited}, {"scanned", scanned}, {"total", s.total}};
    }

    void saveNotes() { persistNotes({{"notes", notes}, {"contexts", contexts}, {"styles", styles}}); }

    void persistNotes(const Json& document) {
        auto bytes = document.dump();
        File tmp(dir / L"annotations.json.part", GENERIC_WRITE, CREATE_ALWAYS);
        tmp.write(bytes.data(), (u32)bytes.size());
        tmp.commit(dir / L"annotations.json");
    }

    void prune() {
        Lock lk(annotationMutex);
        if (notes.empty())
            return;
        auto s = snapshot();
        Reader r;
        bool changed = false;
        vector<string> gone;
        for (auto& [key, ctx] : contexts.items()) {
            if (stop)
                return;
            if (ctx.contains("file")) {
                if (!s.fileMode ||
                    std::find(files.begin(), files.end(), ctx["file"].get<string>()) == files.end())
                    continue;
            } else if (s.fileMode && !captured.total)
                continue;
            try {
                auto row = s.lookup(r, ctx);
                if (!row.is_object() || row.at("noteKey") != key)
                    gone.push_back(key);
                else if (ctx.at("id") != row.at("id") ||
                         (row.contains("liveId") && !ctx.contains("liveId"))) {
                    if (row.contains("liveId"))
                        ctx["liveId"] = row.at("liveId");
                    ctx["id"] = row.at("id");
                    changed = true;
                }
            } catch (...) {
            } // 临时读失败不代表原文已被删除。
        }
        for (auto& key : gone) {
            notes.erase(key);
            contexts.erase(key);
            styles.erase(key);
            changed = true;
        }
        if (changed) {
            saveNotes();
            send("annotations-changed", nullptr);
        }
    }

    Json note(const string& name, const Json& j) {
        Lock lk(annotationMutex);
        if (name == "annotation-delete") {
            // 只复制保留项。临时文件替换成功后才更新内存，写入失败可原样重试。
            const auto& keys = j.at("keys");
            if (!keys.is_array() || keys.empty())
                fail("text0263");
            std::set<string> removed;
            for (const auto& item : keys) {
                auto key = item.get<string>();
                if (!hexString(key, 64))
                    fail("text0263");
                removed.insert(key);
            }
            Json staged = Json::object();
            auto retain = [&](const char* field, const Json& source) {
                auto& target = staged[field] = Json::object();
                for (const auto& [key, value] : source.items())
                    if (!removed.contains(key))
                        target[key] = value;
            };
            retain("notes", notes);
            retain("contexts", contexts);
            retain("styles", styles);
            auto count = notes.size() - staged["notes"].size();
            persistNotes(staged);
            notes.swap(staged["notes"]);
            contexts.swap(staged["contexts"]);
            styles.swap(staged["styles"]);
            return count;
        }
        if (name == "annotation-default") {
            if (!j.empty())
                defaults = j;
            return defaults;
        }
        if (name == "annotation-list" && j.value("compact", false)) {
            // 侧栏只需来源和行号，完整原文留在原生端供跳转核对。
            Json locations = Json::object();
            for (auto& [key, row] : contexts.items()) {
                auto& location = locations[key];
                for (auto field : {"file", "id"})
                    if (row.contains(field))
                        location[field] = row.at(field);
            }
            return {{"notes", notes}, {"contexts", move(locations)}};
        }
        if (name == "annotation-list")
            return {{"notes", notes}, {"contexts", contexts}};
        if (name == "annotations" && j.empty())
            return notes;
        if (name == "annotation-style" && j.empty()) {
            Json values = styles;
            values["__default"] = defaults;
            return values;
        }
        auto key = j.value("key", string{});
        if (!hexString(key, 64))
            fail("text0263");
        if (name == "annotation-style") {
            if (j.value("reset", false))
                styles.erase(key);
            else {
                if (!styles.contains(key) && styles.size() >= 10000)
                    fail("text0264");
                styles[key] = style(j.at("value"));
                // 拖动标注只更新当前坐标，避免旧标注的外观覆盖用户最后设置的样式。
                if (!j.value("positionOnly", false)) {
                    defaults = styles.at(key);
                    for (auto k : {"dx", "dy", "pointDx"})
                        defaults.erase(k);
                }
            }
            saveNotes();
            return styles;
        }
        if (name == "annotations") {
            auto body = j.at("text").get<string>();
            if (j.value("appendConversion", false)) {
                Lock stateLock(guard);
                if (state.rev != number(j, "revision", UINT64_MAX) || rowKey(j.at("row")) != key)
                    fail("text0246");
                if (notes.contains(key)) {
                    const auto& prior = notes.at(key).get_ref<const string&>();
                    if (("\n" + prior + "\n").find("\n" + body + "\n") != string::npos)
                        return notes;
                    body = prior + "\n" + body;
                }
            }
            if (MultiByteToWideChar(CP_UTF8, 0, body.data(), (int)body.size(), nullptr, 0) > 2000)
                fail("text0265");
            auto start = body.find_first_not_of(" \t\r\n");
            if (start == string::npos) {
                notes.erase(key);
                contexts.erase(key);
                styles.erase(key);
            } else {
                if (!notes.contains(key)) {
                    if (notes.size() >= 10000)
                        fail("text0266");
                    styles[key] = initialStyle();
                }
                notes[key] = body.substr(start, body.find_last_not_of(" \t\r\n") - start + 1);
                if (j.contains("row") && j.at("row").is_object()) {
                    auto& row = j.at("row");
                    if (row.contains("text") && row.at("text").is_string() && rowKey(row) == key) {
                        Json c = Json::object();
                        for (auto k : {"id", "liveId", "file", "offset", "text"})
                            if (row.contains(k))
                                c[k] = row.at(k);
                        contexts[key] = move(c);
                    }
                }
            }
            saveNotes();
            return notes;
        }
        if (name == "annotation-jump" && !notes.contains(key))
            fail("text0262");
        auto token = ++cancelJump;
        Json ctx = j.value("context", contexts.value(key, Json()));
        State s;
        bool pending;
        {
            Lock lock(guard);
            if (ctx.contains("file") &&
                std::find(files.begin(), files.end(), ctx["file"].get<string>()) == files.end())
                return {{"openFile", ctx["file"]}};
            pending = scanning;
            s = state;
        }
        Reader reader;
        Json row = nullptr;
        if (ctx.is_object())
            row = s.lookup(reader, ctx);
        if (!row.is_object() || row.at("noteKey") != key) {
            if (pending)
                return {{"pending", true}};
            if (ctx.is_object())
                fail("text0249");
            s.visit(0, s.total, false, true, [&](const Block& b, u32 k, u64) {
                if (token != cancelJump)
                    fail("text0247");
                auto a = s.row(reader, b, k);
                if (a.at("noteKey") != key)
                    return false;
                row = move(a);
                return true;
            });
        }
        if (!row.is_object())
            fail("text0249");
        if (name == "note-resolve")
            return row;
        contexts[key] = row;
        saveNotes();
        return {{"row", row}};
    }

    Json call(const string& name, const Json& data) {
        // 点击导入明细才汇总已有块计数，不重读源文件，也不增加轮询数据量。
        if (name == "result-history")
            return resultHistory(data);
        if (name == "import-details") {
            Lock lk(guard);
            Json rows = Json::object();
            if (state.fileMode && complete) {
                for (const auto& path : files)
                    rows[path] = u64{};
                for (const auto& b : state.blocks)
                    if (!b.source->live())
                        rows[b.source->name].get_ref<u64&>() += b.count();
            }
            return rows;
        }
        if (name == "stats")
            return stats();
        if (name == "page")
            return page(data);
        if (name == "inspect-line") {
            if (number(data, "end") != number(data, "start") + 1)
                fail("text0246");
            return copyRange(data, 2 * 1024 * 1024);
        }
        if (name == "mark-ticket" || name == "mark-cancel")
            return ++markTicket;
        if (name == "mark-favorites")
            return markFavorites(data);
        if (name == "copy-range")
            return copyRange(data);
        if (name == "locate")
            return locate(data);
        if (name == "rules" || name == "files" || name == "live" || name == "cancel-query" ||
            name == "cancel-files")
            return configure(name, data);
        if (name == "ingest") {
            Json hits = Json::array();
            ingest(data.at("lines").get<vector<string>>(), &hits);
            Lock lk(guard);
            return {{"revision", state.rev}, {"hits", move(hits)}};
        }
        if (name == "language") {
            Lock lk(guard);
            state.en = data.value("language", string{}) == "en";
            return true;
        }
        if (name == "find-page")
            return Query::findPage(data);
        if (name == "find-global")
            return find(data);
        if (name == "find-cancel") {
            Lock lk(guard);
            ++channels[data.value("channel", string{})];
            return true;
        }
        if (name == "export-all")
            return exportAll(data);
        if (name == "clear-range")
            return clearRange(data);
        if (name == "clear") {
            join();
            ++cancelFind;
            Lock notesLock(annotationMutex);
            Lock stateLock(guard);
            auto q = state.query;
            auto rev = state.rev + 1;
            bool en = state.en;
            resetResults();
            state = State{};
            captured = State{};
            state.en = en;
            state.rev = rev;
            state.query = q;
            state.ruleCounts.resize(q->ruleCount());
            log.reset();
            files.clear();
            identity = nullptr;
            notes.clear();
            styles.clear();
            contexts.clear();
            evicted = liveSize = processed = progress = 0;
            complete = true;
            scanning = indexing = false;
            error.clear();
            Engine::erase(dir);
            send("annotations-changed", nullptr);
            return {{"revision", rev}};
        }
        if (name == "note-resolve-cancel") {
            ++cancelJump;
            return true;
        }
        if (name == "note-resolve" || name.starts_with("annotation"))
            return note(name, data);
        fail("text0451");
    }
};

Engine::Engine(std::filesystem::path projectFolder, Send send)
    : impl(std::make_unique<Impl>(std::move(projectFolder), std::move(send))) {
}

Engine::~Engine() = default;

Json Engine::call(const std::string& name, const Json& data) {
    if (name == "trim-live") {
        impl->trimLive(data.at("bytes").get<uint64_t>());
        return true;
    }
    std::shared_lock access(impl->retention);
    if (data.is_null())
        return impl->call(name, Json::object());
    return impl->call(name, data);
}

void Engine::cancel(const std::string& name) {
    impl->cancel(name);
}

void Engine::ingest(std::vector<std::string> lines) {
    impl->ingest(lines);
}

void Engine::erase(const std::filesystem::path& dir) {
    for (auto name : {L"logs.bin", L"lines.idx", L"hits.idx", L"annotations.json"}) {
        std::filesystem::remove(dir / name);
        std::filesystem::remove(dir / (std::wstring(name) + L".part"));
    }
}
