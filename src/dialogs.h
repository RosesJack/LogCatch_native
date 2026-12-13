#pragma once
#include "common.h"
fs::path pickSave(HWND hwnd, const wstring& filename);
Json pickOpen(HWND hwnd, const string& name, const Json& data, bool en);
void copyText(HWND hwnd, const Json& value);
bool confirmRange(HWND hwnd, const Json& input, bool en);
