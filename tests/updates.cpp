// 默认测试采用内存传输模拟 GitHub 元数据、流式下载与取消。不会启动任何下载内容。
#include "updates.h"
#include <cassert>
#include <future>
#include <iostream>

static fs::path chosen;

fs::path pickSave(HWND, const wstring&) {
    return chosen;
}

template <class F> static void rejects(F fn) {
    try {
        fn();
    } catch (const std::exception&) {
        return;
    }
    throw std::runtime_error("expected update rejection");
}

int main(int argc, char**) {
    auto root = fs::temp_directory_path() / wide("logcatch-update-" + uuid());
    fs::create_directory(root);

    struct Cleanup {
        fs::path dir;

        ~Cleanup() {
            std::error_code ec;
            fs::remove_all(dir, ec);
        }
    } cleanup{root};

    if (argc > 1) {
        // 可选联网冒烟，只读取最新版本元数据，然后检验 WinHTTP 中断。
        Updates live(root, nullptr, [](string, Json) {});
        auto result = live.call("update-check", object, true);
        std::cout << "WinHTTP metadata: " << str(result, "status") << " " << str(result, "error") << "\n";
        auto pending = std::async(std::launch::async, [&] { live.call("update-check", object, true); });
        Sleep(5);
        live.cancel();
        pending.get();
        std::cout << "WinHTTP thread stopped\n";
        return 0;
    }

    for (bool installer : {false, true}) {
        const auto hash = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        string filename = "LogCatchNative-9.0.1-win-x64.exe";
        Json asset{
            {"name", filename}, {"digest", "sha256:" + string(hash)}, {"size", 3}, {"state", "uploaded"}};
        Json release{{"tag_name", "v9.0.1"}, {"assets", Json::array({asset})}, {"body", "new build"}};
        string body = "abc";
        bool block = false;
        Json latest;
        int reminders = 0;
        std::promise<void> ready;
        auto transport = [&](const wstring& host, const wstring& path, HANDLE stop,
                             const Updates::Chunk& chunk) {
            if (host == L"api.github.com") {
                assert(path == L"/repos/RosesJack/LogCatch_native/releases/latest");
                chunk(dump(release));
            } else {
                assert(host == L"github.com");
                assert(path == L"/RosesJack/LogCatch_native/releases/download/v9.0.1/" + wide(filename));
                chunk(body.substr(0, 1));
                if (block) {
                    ready.set_value();
                    WaitForSingleObject(stop, 5000);
                    throw std::runtime_error("interrupted");
                }
                chunk(body.substr(1));
            }
        };
        auto events = [&](string name, Json data) {
            if (name == "update-state")
                latest = data;
            else if (name == "update-reminder")
                ++reminders;
            else
                throw std::runtime_error("bad event");
        };
        Updates service(root, nullptr, events, transport, installer);
        assert(service.call("update-info", object, true).at("channel") ==
               (installer ? "installer" : "portable"));
        if (installer) {
            filename = "LogCatchNative-Setup-9.0.1.exe";
            asset["name"] = filename;
            release["assets"][0] = asset;
            chosen = root / L"updates" / wide(filename);
        } else
            chosen = root / L"测试更新.exe";

        auto check = [&](bool automatic = false) {
            return service.call("update-check", {{"automatic", automatic}}, true);
        };
        auto download = [&] { return service.call("update-download", object, true).get<bool>(); };
        rejects(download);
        auto info = check(true);
        assert(info.at("available") && info.at("notify") && reminders == 1);
        assert(info.at("releaseUrl") == "https://github.com/RosesJack/LogCatch_native/releases/tag/v9.0.1");
        Updates second(root, nullptr, events, transport, installer);
        assert(!second.call("update-check", {{"automatic", true}}, true).at("notify") && reminders == 1);
        assert(latest.at("sha256") == hash);
        release["assets"][0]["name"] = "LogCatch-Setup-9.0.1.exe";
        assert(!check().at("available") && latest.at("status") == "error");
        rejects(download);
        release["assets"][0]["name"] =
            installer ? "LogCatchNative-9.0.1-win-x64.exe" : "LogCatchNative-Setup-9.0.1.exe";
        assert(check().at("downloadUrl").is_null());
        release["assets"][0] = asset;
        for (auto wrong : {"sha256:bad", "sha1:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}) {
            release["assets"][0]["digest"] = wrong;
            assert(!check().at("available"));
        }
        release["assets"][0] = asset;
        for (auto wrong : {"v9.0.1-rc1", "v9.0/1", "1.2.3.4", "9.0.1/../bad", "v1.2.9007199254740992"}) {
            release["tag_name"] = wrong;
            assert(!check().at("available"));
        }
        release["tag_name"] = "v9.0.1";
        release["draft"] = true;
        assert(!check().at("available"));
        release["draft"] = false;
        release["prerelease"] = true;
        assert(!check().at("available"));
        release["prerelease"] = false;
        release["assets"][0]["size"] = 2147483649ull;
        assert(!check().at("available"));
        release["assets"][0] = asset;
        assert(check().at("available"));
        if (!installer) {
            const auto save = chosen;
            chosen = executable();
            rejects(download);
            chosen.clear();
            assert(!download());
            chosen = save;
        }
        for (auto damaged : {"xyz", "ab", "abcd"}) {
            body = damaged;
            rejects(download);
            assert(latest.at("downloadStatus") == "error" && !fs::exists(chosen));
        }
        body = "abc";
        block = true;
        auto started = ready.get_future();
        auto running = std::async(std::launch::async, download);
        started.get();
        service.cancel();
        assert(!running.get() && !fs::exists(chosen) && latest.at("downloadStatus") == "cancelled");
        block = false;
        assert(download() && latest.at("downloadStatus") == "ready" && latest.at("downloadProgress") == 100);
        assert(fs::file_size(chosen) == 3);
        for (const auto& file : fs::recursive_directory_iterator(root))
            assert(file.path().extension() != ".partial");
        if (installer) {
            auto dir = root / L"updates";
            auto cached = dir / L"LogCatchNative-Setup-1.0.0.exe";
            auto ticket = dir / L"pending-install.json";
            writeText(cached, "xyz");
            writeJson(ticket,
                      {{"version", "1.0.0"}, {"sha256", hash}, {"file", pathText(cached.filename())}});
            check(true);
            assert(fs::exists(ticket) && fs::exists(cached));
            writeText(cached, "abc");
            check(true);
            assert(!fs::exists(ticket) && !fs::exists(cached) && fs::exists(chosen));
        }
        std::cout << "PASS updates (" << (installer ? "installer" : "portable") << ")\n";
    }
}
