// 用户设置和查询参数的公共入口。多个项目共用同一用户目录中的偏好设置。
#pragma once
#include "common.h"
Json normalizeQuery(const Json& input);
Json pageLimits(const Json& stats);

class Settings {
    fs::path root;
    Json favorites(const Json& data, const fs::path& file);

public:
    Json data;
    explicit Settings(const fs::path& root);
    void save(const Json& changes);
    Json handle(const string& name, const Json& input, const fs::path& file = {});
};
