// 每个窗口持有一个 Workbench。各后台队列共享它的资源，退出时必须先停止任务。
#pragma once
#include "project.h"
#include "settings.h"
#include "engine.h"
#include "devices.h"
#include "updates.h"
#include <shared_mutex>
#include <future>

class Workbench {
    HWND hwnd;
    std::function<void(Json)> output;
    Send send;
    Project project;
    Settings settings;
    std::atomic<bool> english, closing{false};
    std::shared_mutex lifetime;
    std::unique_ptr<Engine> engine;
    Devices devices;
    Updates updates;
    Queue control, discovery, findAll, findHit, marking, exports, network, dialogs;
    ULONGLONG started = 0, checkpoint = 0;
    uint64_t baseElapsed = 0;
    string lastError;
    bool booting = true;
    Json boot, externalPaths = array;
    // 窗口线程直接回传用户选择，不阻塞控制队列。
    std::mutex promptLock;
    std::map<string, std::promise<Json>> prompts;
    Json askUser(Json options);
    Json dispatch(const string& name, Json& input, const Json& files);
    void asyncDispatch(const string& id, const string& name, Json input, Json files);
    void select(const string& id, const string& name, Json data);
    void result(const string& id, Json value);
    void failure(const string& id, const std::exception& e);
    void initEngine();
    void clearCurrent();
    void stop();
    string limitReason() const;
    Json openFiles(const Json& paths, bool append = false, bool includeLive = false, Json failed = array,
                   bool replace = false);
    void selectImport(const string& id, Json paths);
    void updateTitle();
    Json bootstrap(bool loading);
    void checkTarget(const fs::path& path);

public:
    Workbench(HWND hwnd, const Launch& args, std::function<void(Json)> output);
    ~Workbench();

    const Json& initial() const { return boot; }

    void request(string id, string name, Json data);
    void timer();
};
