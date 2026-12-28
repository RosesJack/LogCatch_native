// 项目会话的生命周期。Launch 描述启动意图，Project 持有当前目录的使用权。
#pragma once
#include "common.h"

inline constexpr UINT projectNameMessage = WM_APP + 5;

struct Launch {
    fs::path root, reopenCache;
    string reopen;
    Json paths = array, capture = object;
    bool fresh = false, approved = false;
};

class Project {
    HANDLE lock = INVALID_HANDLE_VALUE;
    std::map<string, std::pair<string, ULONGLONG>> requests;
    fs::path directory(const string& id) const;
    bool claim(const string& id);
    HWND visible(const string& id) const;

public:
    fs::path root, dir, cache;
    string id;
    Json meta;
    explicit Project(const Launch& args);
    ~Project();
    void save();
    void ready(HWND hwnd);
    string title() const;
    void rename(const string& key, const string& name);
    void launch(const Json& paths = array, const Json& capture = object) const;
    Json list(bool quick = false, bool sizesOnly = false) const;
    uint64_t bytes() const;
    Json open(const string& key);
    Json poll(const string& requestId);
    void erase(const string& key);
};
