// RARLAB UnRAR 7.30 x64. Stream verified member data into our numbered cache files.
// Never pass member paths to the DLL, or allow it to open additional volumes.
#pragma once
#include "common.h"
#include <unrar/unrar.h>

namespace archives {
struct RarReader {
    fs::path dll;
    HMODULE module{};
    HANDLE archive{};
    RARHeaderDataEx header{};
    decltype(&RARCloseArchive) close{};
    decltype(&RARReadHeaderEx) read{};
    decltype(&RARProcessFileW) process{};
    std::function<bool(void*, DWORD)> sink;
    unsigned budget{};

    ~RarReader() {
        if (archive) close(archive);
        if (module) FreeLibrary(module);
        if (!dll.empty()) DeleteFileW(dll.c_str());
    }

    static int CALLBACK receive(UINT msg, LPARAM user, LPARAM p, LPARAM n) noexcept {
        auto& self = *reinterpret_cast<RarReader*>(user);
        if (msg == UCM_LARGEDICT)
            return p > 0 && uint64_t(p) <= self.budget * 1024ull ? 1 : -1;
        if (msg != UCM_PROCESSDATA || n < 0 || n > MAXDWORD) return -1;
        try {
            return self.sink && self.sink(reinterpret_cast<void*>(p), DWORD(n)) ? 1 : -1;
        } catch (...) { return -1; }
    }

    void open(const fs::path& file, const fs::path& root) {
        auto res = FindResourceW(nullptr, MAKEINTRESOURCEW(113), RT_RCDATA);
        require(res != nullptr, "RAR unavailable");
        auto data = LockResource(LoadResource(nullptr, res));
        require(data != nullptr, "RAR unavailable");
        dll = root / (uuid() + ".dll");
        writeText(dll, {static_cast<const char*>(data), SizeofResource(nullptr, res)});
        // Hold a read lock and verify the exact embedded bytes before loading.
        std::unique_ptr<void, decltype(&CloseHandle)> lock(CreateFileW(dll.c_str(), GENERIC_READ,
            FILE_SHARE_READ, nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr), CloseHandle);
        DWORD size = SizeofResource(nullptr, res), got{};
        std::vector<char> bytes(size);
        require(lock.get() != INVALID_HANDLE_VALUE && GetFileSize(lock.get(), nullptr) == size &&
                ReadFile(lock.get(), bytes.data(), size, &got, nullptr) && got == size &&
                !memcmp(bytes.data(), data, size), "RAR unavailable");
        module = LoadLibraryExW(dll.c_str(), nullptr, LOAD_LIBRARY_SEARCH_SYSTEM32);
        require(module != nullptr, "RAR unavailable");
        auto start = reinterpret_cast<decltype(&RAROpenArchiveEx)>(GetProcAddress(module,"RAROpenArchiveEx"));
        close = reinterpret_cast<decltype(close)>(GetProcAddress(module,"RARCloseArchive"));
        read = reinterpret_cast<decltype(read)>(GetProcAddress(module,"RARReadHeaderEx"));
        process = reinterpret_cast<decltype(process)>(GetProcAddress(module,"RARProcessFileW"));
        require(start && close && read && process, "RAR unavailable");
        MEMORYSTATUSEX memory{sizeof(memory)};
        require(GlobalMemoryStatusEx(&memory), "Memory limit");
        budget = unsigned(std::min<uint64_t>(4096, memory.ullAvailPhys >> 22));
        require(budget, "Memory limit");
        RAROpenArchiveDataEx info{};
        info.ArcNameW = const_cast<wchar_t*>(file.c_str());
        info.OpenMode = RAR_OM_EXTRACT;
        info.Callback = receive;
        info.UserData = reinterpret_cast<LPARAM>(this);
        info.MaxAllocate = budget;
        archive = start(&info);
        require(archive && !info.OpenResult, "Cannot open RAR");
    }

    int next() {
        for (;;) {
            header = {};
            int code = read(archive, &header);
            if (code == ERAR_END_ARCHIVE) return 1;
            if (code) return -30;
            if (!(header.Flags & RHDF_DIRECTORY) && !header.RedirType) return 0;
            if (process(archive, RAR_SKIP, nullptr, nullptr)) return -30;
        }
    }
};
}
