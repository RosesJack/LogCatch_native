// 统一网络传输层。调用线程在每个数据块到达时消费内容，不需要缓存整个安装包。
#pragma once
#include "common.h"

using HttpChunk = std::function<void(std::string_view)>;
void readHttps(const wstring& host, const wstring& path, HANDLE stop, const HttpChunk& chunk, DWORD* length);

inline void httpGet(const wstring& host, const wstring& path, HANDLE stop, const HttpChunk& chunk) {
    readHttps(host, path, stop, chunk, nullptr);
}
