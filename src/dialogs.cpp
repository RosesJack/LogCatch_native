// Windows 原生交互，负责打开与保存文件、复制文本以及确认清理范围。
#include "dialogs.h"
#include <shobjidl.h>
#include <wrl/client.h>
using Microsoft::WRL::ComPtr;

static fs::path selected(IShellItem* item) {
    PWSTR name = nullptr;
    require(SUCCEEDED(item->GetDisplayName(SIGDN_FILESYSPATH, &name)), "text0216");
    fs::path path(name);
    CoTaskMemFree(name);
    return path;
}

fs::path pickSave(HWND hwnd, const wstring& filename) {
    ComPtr<IFileSaveDialog> dialog;
    require(SUCCEEDED(
                CoCreateInstance(CLSID_FileSaveDialog, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&dialog))),
            "FileSaveDialog");
    dialog->SetFileName(filename.c_str());
    auto ext = fs::path(filename).extension().wstring();
    wstring pattern = L"*" + ext;
    COMDLG_FILTERSPEC types[] = {{pattern.c_str(), pattern.c_str()}, {L"*.*", L"*.*"}};
    dialog->SetFileTypes(2, types);
    if (!ext.empty())
        dialog->SetDefaultExtension(ext.c_str() + 1);
    if (FAILED(dialog->Show(hwnd)))
        return {};
    ComPtr<IShellItem> item;
    require(SUCCEEDED(dialog->GetResult(&item)), "text0216");
    return selected(item.Get());
}

Json pickOpen(HWND hwnd, const string& name, const Json& input, bool en) {
    auto t = [en](string key) { return wide(localize(en, key)); };
    ComPtr<IFileOpenDialog> dialog;
    require(SUCCEEDED(
                CoCreateInstance(CLSID_FileOpenDialog, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&dialog))),
            "FileOpenDialog");
    DWORD opts = FOS_NOCHANGEDIR | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST | FOS_FILEMUSTEXIST;
    wstring title, label, all = t("text0215"), pattern;
    if (name == "open-files" && flag(input, "directory")) {
        opts = FOS_PICKFOLDERS | FOS_ALLOWMULTISELECT | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST |
               FOS_NOCHANGEDIR;
        title = en ? L"Open log folders (including subfolders)" : L"打开日志文件夹（包含子文件夹）";
    } else if (name == "choose-cache" && str(input, "target") == "hilogTool") {
        title = L"HarmonyOS SDK · hilogtool.exe";
        label = pattern = L"hilogtool.exe";
    } else if (name == "export-all" || name == "choose-cache") {
        opts = FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST | FOS_NOCHANGEDIR;
        if (name == "choose-cache" && str(input, "target") != "exportDir")
            title = en ? L"Choose project cache folder" : L"选择项目缓存目录";
        else
            title = en ? L"Choose export folder" : L"选择日志导出目录";
    } else if (name == "open-files") {
        opts |= FOS_ALLOWMULTISELECT;
        title = t("text0213");
        label = t("text0214");
        pattern = L"*.log;*.txt;*.out;*.trace;*.zip;*.7z;*.tar;*.tgz;*.gz;*.rar;*.xz;*.bz2;*.zst";
    } else if (name == "tool-path") {
        require(input == "adb" || input == "hdc", "text0218");
        title = t("text0219") + wide(input.get<string>()) + L".exe";
        label = t("text0220");
        pattern = L"*.exe";
    } else {
        title = label = t(name == "theme-share" ? "text0268" : "text0195");
        pattern = L"*.json";
    }
    COMDLG_FILTERSPEC filters[] = {{label.c_str(), pattern.c_str()}, {all.c_str(), L"*.*"}};
    dialog->SetTitle(title.c_str());
    if (!(opts & FOS_PICKFOLDERS))
        dialog->SetFileTypes(2, filters);
    // 导出位置仅作为文件夹选择器的起点，仍允许本次临时更换。
    if (name == "export-all" && !str(input, "exportDir").empty()) {
        ComPtr<IShellItem> folder;
        if (SUCCEEDED(SHCreateItemFromParsingName(wide(str(input, "exportDir")).c_str(), nullptr,
                                                  IID_PPV_ARGS(&folder))))
            dialog->SetFolder(folder.Get());
    }
    dialog->SetOptions(opts);
    if (FAILED(dialog->Show(hwnd)))
        return array;
    ComPtr<IShellItemArray> selection;
    require(SUCCEEDED(dialog->GetResults(&selection)), "text0216");
    DWORD count = 0;
    selection->GetCount(&count);
    require(count && count <= 1000, count ? "text0217" : "text0216");
    auto paths = array;
    for (DWORD i = 0; i < count; ++i) {
        ComPtr<IShellItem> item;
        require(SUCCEEDED(selection->GetItemAt(i, &item)), "text0216");
        paths.push_back(pathText(selected(item.Get())));
    }
    return paths;
}

void copyText(HWND hwnd, const Json& value) {
    require(value.is_string(), "text0211");
    auto text = wide(value.get_ref<const string&>());
    require(text.size() <= 32ull * 1024 * 1024, "text0211");
    size_t bytes = (text.size() + 1) * sizeof(wchar_t);
    HGLOBAL block = GlobalAlloc(GMEM_MOVEABLE, bytes);
    void* ptr = block ? GlobalLock(block) : nullptr;
    if (!ptr) {
        if (block)
            GlobalFree(block);
        throw std::runtime_error("text0211");
    }
    memcpy(ptr, text.c_str(), bytes);
    GlobalUnlock(block);
    for (int tries = 0; tries < 10; ++tries) {
        if (OpenClipboard(hwnd)) {
            bool ok = EmptyClipboard() && SetClipboardData(CF_UNICODETEXT, block);
            CloseClipboard();
            if (ok)
                return;
            break;
        }
        Sleep(5);
    }
    GlobalFree(block);
    throw std::runtime_error("Clipboard busy");
}

string rangeMessage(const Json& input, bool en) {
    auto t = [en](string key) { return wide(localize(en, key)); };
    auto scope = str(input, "scope");
    auto body = t("text0202") + t(flag(input, "filtered") ? "text0203" : "text0204") + t("text0205");
    if (scope == "range")
        body +=
            t("text0206") + wide(dump(input.at("from"))) + L"–" + wide(dump(input.at("to"))) + t("text0207");
    else
        body += t(scope == "current" ? "text0208" : "text0209");
    return utf8(body + t("text0210"));
}
