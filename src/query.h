// 查询接口。传入 UTF-8 日志，返回可供 WebView2 文本节点直接使用的位置。
#pragma once

#include <memory>
#include <string_view>
#include <vector>
#include <nlohmann/json.hpp>

using Json = nlohmann::json;

// 规则快照不可变，多个扫描线程可以共用。所有返回给页面的位置均为 UTF-16 单元。
class Query {
public:
    // 接受 rules 的完整参数，或 find-global / find-page 的 {query, options}。
    explicit Query(const Json& data);
    // 新项目保存 PID 列表，旧项目和历史查询仍可能只有一个 pid。
    static std::vector<std::string> processIds(const Json& data);
    bool active() const;
    // 来源可以按块排除，只有内容条件需要读取每行。
    bool hasContentFilter() const;
    bool hasSourceFilter() const;
    bool acceptsSource(const std::string& path) const;
    size_t ruleCount() const;
    bool matches(std::string_view utf8, uint64_t* counts = nullptr) const;
    // 普通关键词由页面着色。此时返回 null，区别于需要高亮但未命中的空数组。
    Json ranges(std::string_view utf8, int limit = 1000) const;
    Json find(std::string_view utf8, int offset, bool forward) const;
    static Json findPage(const Json& data);

private:
    struct Impl;
    std::shared_ptr<const Impl> impl_;
};
