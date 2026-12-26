# LogCatch Native

[简体中文](README.md) · **English**

[![Release](https://img.shields.io/github/v/release/RosesJack/LogCatch_native?label=Release)](https://github.com/RosesJack/LogCatch_native/releases/latest) ![Windows x64](https://img.shields.io/badge/Windows-x64-0078D4) ![C++20](https://img.shields.io/badge/C%2B%2B-20-00599C) [![Apache 2.0](https://img.shields.io/badge/License-Apache--2.0-467042)](LICENSE)

Capture Android and HarmonyOS NEXT logs on Windows or open local UTF-8 files. Keep the full log on the left and matching lines on the right. Click a match’s line number to see what happened before and after it.

**[Download the latest release](https://github.com/RosesJack/LogCatch_native/releases/latest)** · [Release notes](https://github.com/RosesJack/LogCatch_native/releases) · [Report an issue](https://github.com/RosesJack/LogCatch_native/issues)

[Downloads](#download) · [Quick start](#start) · [Walkthrough](#walkthrough) · [Projects](#projects) · [Benchmarks](#performance) · [Build](#build) · [Contributing](#contributing)

![All 600 log lines on the left and 90 timeout or retry matches on the right](docs/media/en-overview.png)

> The screenshots and recordings use synthetic logs in the v1.18.16 development build. Check the release notes for features available in published builds.

<a id="download"></a>

## Choose a Windows x64 download

Windows 10 22H2 or Windows 11 is recommended. Under **Assets** on the release page, choose one file. All three editions reuse the [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/) when available.

| Use case | File | If WebView2 is missing |
| --- | --- | --- |
| Run directly | `LogCatchNative-<version>-win-x64.exe` | Asks before downloading the runtime, then opens the selected files. Canceling creates no project |
| Install for regular use | `LogCatchNative-Setup-<version>.exe` | Downloads Microsoft’s bootstrapper and installs the runtime first |
| Install without internet access | `LogCatchNative-Setup-Offline-<version>-x64.exe` | Includes Microsoft’s standalone x64 runtime installer |

Both installers let you choose the destination, create shortcuts and open files or folders from File Explorer’s context menu. The portable edition also saves data in your user profile. The bootstrapper progress indicator covers the initial download only. You can retry failed setup, and uninstalling LogCatch leaves the shared runtime in place.

<a id="start"></a>

## Open logs or start capturing

Open, drop or use Explorer’s context menu to import ZIP, 7z, TAR, GZ and other archives. Format support depends on the Windows archive component. Password prompts are unavailable. Each import allows 8 levels, 50,000 entries and 8 GiB of cumulative output. Extracted files stay in the project cache until cleared. Right-click a log to open the outermost archive.

- **Try the demo.** Open the **More** menu and start the demo to practice filtering and navigating logs without a device.
- **Local files.** Select files, scan a folder recursively or drop files into the window. Non-log files are included by default. Choose Ask or Skip in Preferences. Start a new project, append in timestamp order or replace the entire list, including unchecked files. Right-click to change file name display.
- **Capture from a device.** Open the device toolbar, select a connected Android or HarmonyOS NEXT device and start capture. LogCatch looks for `adb.exe` and `hdc.exe` automatically. You can also select the executable under **More → Language and preferences → Device tools**. Pausing the display keeps capture and its timer running.
- **Follow latest.** Scroll up quickly to stop following. Click **»** or the new lines indicator to resume. Hold **»** or **Follow latest** to pin following. Click the pin to release it.

You can also pass file paths on the command line. In PowerShell, replace the executable name and paths with your own.

~~~powershell
& ".\LogCatchNative-1.18.28-win-x64.exe" "D:\logs\client.log" "D:\logs\network.log"
~~~

> **Keep your capture**　For live or restored captures, choose **New project** to preserve this window. **Replace and open** stops capture and clears logs, the file list, annotations and filters before importing. This cannot be undone even if the import fails. Source files stay on disk. When logs are present, you are prompted each time you open files.

### HarmonyOS NEXT logs

Use HDC for live capture. For encoded local logs, select the adjacent `hilog_dict` archive along with the logs. Set the path to `hilogtool.exe` in Preferences if needed. Export from the workspace remains available. Direct retrieval of persisted device logs is suspended.

### Manage project files

Click the file count to review paths, line counts, skipped files and failures. Search, drag, Shift-click or select all matches, then click **Reload**. Right-click a file to unload it. Unchecked files stay in the list and on disk. When restoring a missing source, you can confirm removal of its entry.

Appending checks Windows paths. Archive members are identified by the original archive path and internal path. Copies in different folders count as separate files.

<a id="walkthrough"></a>

## Walkthrough: investigate a timeout and retry

### 1. Filter with the top search bar

Type `timeout` and press **Enter**. Choose **OR**, pick a second highlight color, then type `retry` and press **Enter** again. In this example, the match count rises from 30 to 90 while **All logs** keeps all 600 lines.

![Adding timeout and retry as separate filters with different highlight colors](docs/media/en-filter.gif)

- **Combine conditions.** AND and OR evaluate from left to right. For example, `timeout OR retry AND Network` means `(timeout OR retry) AND Network`. With regex enabled, try `timeout|retry|HTTP 5[0-9]{2}` to catch several failure patterns.
- **Tune each rule.** Rules keep their own color, case sensitivity, regex and whole-word settings. Right-click a rule to change several options together, exclude it or temporarily disable it.
- **Narrow results by process and severity.** Check up to 10 processes. Close the list to apply the selection or press **Esc** to discard changes. Selected processes appear first when you reopen the list. During capture, LogCatch periodically looks up selected names to follow restarted processes. Process and severity filters affect **Matches** only.
- **Choose when to search.** Under **Language and preferences → General**, automatic mode runs a search when filters change. Manual mode lets you edit several conditions before pressing **Enter** or clicking Search.

#### Try a keyword without losing the current query

Suggestions highlight the matching part of a favorite or recent term. Use **↑ / ↓** to select one. Press **Enter** to fill the field and **Enter** again to submit. The **×** inside the field clears only the draft. The **×** on a filter removes that rule.

![Suggestions for ne with bookmarks for favorites and clocks for history](docs/media/en-search-suggestions.png)

Click the bar chart beside the time filter to **count matching lines for each keyword independently**. Suppose 30 lines contain `timeout`, 70 contain `retry` and 10 contain both. With no other filters, OR returns 90 lines and AND returns 10. The two keyword counts stay at 30 and 70. **Alt-click** a keyword to inspect its matches alone. Repeat to restore the combination.

#### Save a reusable investigation

- Open the star menu. **Save current** starts with your active rules and **Add** starts with a blank form. Create a group separately or move a favorite using the picker at the bottom right of its card.
- **Use now** replaces the current filters. **Append** keeps existing keywords. Favorites stays open for both actions. Press **Esc** to close it.
- Select favorites with descriptions to annotate matching lines in bulk. Entries without descriptions are skipped. Share filters as JSON. Import appends unique keywords by default and keeps existing settings. Replace overwrites the entire collection.

### 2. Find a line and inspect its context

**Read surrounding events.** Hover over a match and click the arrow on its left, or **Alt-click** the row. Scroll independently through up to 1,000 lines on either side. Right-click inside the preview to add filters or annotations. Press **Esc** to collapse it or click a line number to jump to All logs. A new query or reload closes the preview.

**Revisit results.** Click the clock beside the match count to search by name or filter. The window keeps up to 20 results. Large indexes can evict older results sooner. Reloading files, switching sources or closing the window clears this history.

Focus a panel, press **Ctrl+F** and type `HTTP 503`. Find wraps within that panel without changing the filters above. If **Matches** contains only timeout and retry lines, look for the 503 response in **All logs**.

![Finding HTTP 503 in All logs and moving forward and backward between occurrences](docs/media/en-find.gif)

| Action | How |
| --- | --- |
| Find selected text | Select text in the log, then press **Ctrl+F** |
| Next / previous occurrence | Press **Enter** / **Shift+Enter** in the find field or use the arrows |
| Clear / close | The × inside the field clears the text and keeps the options. The outer × or **Esc** closes and clears Find |
| Read surrounding lines | Click a line number in **Matches** |
| Switch panels or swap their positions | Press **Alt+Q**. Choose a single panel, side-by-side or stacked layout and drag the divider to resize |
| Hide or show the toolbar | Press **Ctrl+Shift+H**. In full screen, press **Esc** to exit |

Find supports case sensitivity, regex, whole words and whole lines. Toggle wrapping for long messages or scroll horizontally with line numbers pinned on the left. Customize the theme, fonts, severity colors and shortcuts to suit your setup.

### 3. Annotate a significant event

Right-click a log entry and add a note such as “Check the retry delay after HTTP 503”. Drag the bubble or anchor to keep the message readable. Click the bubble to change the connector, colors, stroke width or dash pattern. Lines, borders and text start in red. New notes inherit your latest style. Open the annotations sidebar to search, edit, delete or jump to an annotated line.

![An annotation pointing to HTTP 503 with its source line listed in the sidebar](docs/media/en-notes.png)

### 4. Export the interval you need

Export from **All logs** for full context or from **Matches** for filtered records. Press **Ctrl+A** then **Ctrl+C** to copy the entire view. Export selections that exceed the clipboard limit. For a longer interval, click the pane’s export button to set a time range and file size.

<img src="docs/media/en-export.png" width="420" alt="Custom time range with a 100 MB split size">

- Choose all time, the last few hours or a custom start and end time. Continuation lines inherit the preceding timestamp read from the same source. A time filter skips lines whose time cannot be determined.
- Save a single file or split the output into parts. The default is 100 MiB per part. Each line stays intact, so a single oversized line can exceed the target size.
- Each file uses the local timestamp of its first line. Duplicate names receive a numeric suffix. An all-time export falls back to the export time if the first timestamp is unavailable.

<a id="projects"></a>

## Projects, storage and updates

### Where to find settings

Open **More → Language and preferences**. To revisit the workspace controls, replay the tour from **More**.

| Section | Settings |
| --- | --- |
| General | Language, animations and automatic or manual search |
| Live capture | Stop at a limit or roll over, retention size and capture on search |
| Files and storage | Non-log files, project cache location and export folder |
| Device tools | Locate ADB and HDC automatically or set their paths, and configure `hilogtool.exe` |

![Live capture settings with stop limits and the capture on search prompt](docs/media/en-capture-settings.png)

### Find a project or an export

- Choose **Open recent projects** from Open to manage projects. A red dot on the bell indicates unread activity. The bell opens the last 80 notifications for this project, grouped by date. Use **Open folder** on an export notification after the toast disappears. Clearing the project removes its notifications.
- Each window owns one project. Start a new project to keep the current one for later. Search by project, file or device, rename a project, or open and clear projects in batches. Replay the 13-step guide, including context menus, under **More → Product tour**. **Keep the original local files** because their indexes refer to those files.
- Capture stops after two cumulative hours per cycle or at 10 GiB per project by default, whichever comes first. Starting another cycle after the time limit keeps earlier logs. At the storage limit, start a new project or adjust the limit in Preferences.
- Enable rolling capture in Preferences to keep the latest 3 GiB by default without a time limit. The cache volume must support sparse files (NTFS recommended). Eviction clears result history. Older versions cannot read the cache after eviction. Export important logs first.
- User data defaults to `%APPDATA%\LogCatchNative`. Pass `--user-data-dir="D:\LogCatchData"` to isolate a profile. Changing the project cache folder in Preferences affects new windows. Old projects stay in their original folder. Switch back and open a new window to access them, or clear the field to restore the default.
- This project builds on [LogCatch](https://github.com/RosesJack/LogCatch) 1.18.11. Its data is separate from the Electron edition. SQLite caches do not migrate automatically. Exchange themes and favorites through JSON.
- The updater checks this repository’s latest stable release. Portable users choose a new EXE location and keep the previous copy. Both installed editions use the standard installer update channel. For disconnected machines, transfer a new offline installer manually. Version 1.18.11 still checks the original repository and needs a one-time manual upgrade.
- For releases, tag `vMAJOR.MINOR.PATCH` and omit the leading `v` in asset names. Publish the portable EXE and standard installer together, optionally including the offline installer. The updater selects the matching package type and verifies the file length and GitHub SHA-256 digest.

<a id="performance"></a>

## Large log benchmarks

A case-insensitive search for `ERROR` found 100,000 matches in **10 million lines** in **122.0 ms**. With the file and query unchanged, the engine reused the index and matches in **15.2 ms**.

| Log size | Initial index | Search for `ERROR` | Reopen with cache | Read 200 rows |
| --- | ---: | ---: | ---: | ---: |
| 1 million lines (99.86 MB) | 23.1 ms | 17.5 ms | 3.7 ms | 0.85 ms |
| 10 million lines (998.6 MB) | 136.5 ms | 122.0 ms | 15.2 ms | 0.88 ms |

The engine scans chunks in parallel and merges results in file order. The viewer uses the index to retrieve rows and renders only those near the viewport. With ten times as many lines, indexing and searching took longer, while reading 200 indexed rows still took less than 1 ms in this test.

<details>
<summary>Test environment and reproduction steps</summary>

Windows 11 Pro, Intel Core i5-13490F, LogCatch Native v1.18.16 Release x64. The [benchmark](tests/engine.cpp) generates a UTF-8 log with Chinese text and one `ERROR` every 100 lines. Each value is the median of five runs per size. Each run averages 50 reads of 200 rows, including row keys and JSON construction.

Windows may cache the freshly written file. Timings exclude startup, UI transfer and rendering. Cold disk reads, complex regular expressions and different line lengths can change the results. After [building with `-Tests`](#build-and-test), run these PowerShell commands from the repository root.

```powershell
foreach ($millions in 1, 10) {
    1..5 | ForEach-Object { ./build/release/engine-test.exe $millions }
}
```

</details>

### Comparison on 10 million lines

When you refine a query repeatedly, waiting for the results interrupts the investigation. On the same nearly 1 GB log, Notepad++ took **3.2 seconds** to list 100,000 matches. LogCatch indexed all matches and showed the first screen in **0.24 seconds**, about **1/13** of the wait.

| Operation | LogCatch Native 1.18.16 | Notepad++ 8.8.7 | Time saved with LogCatch |
| --- | ---: | ---: | ---: |
| Launch and load 10 million lines | **820 ms** | 1,261 ms | 35% |
| Find `error` ignoring case, 100,000 matching lines | **244 ms** | 3,210 ms | 92% |

<details>
<summary>How we timed the applications</summary>

We alternated applications on the same Windows 11 PC and took the median of three runs per application. Both opened the same 998.6 MB synthetic UTF-8 log without flushing the OS file cache. LogCatch used a fresh project each time. Notepad++ ran in a separate instance with plugins and session restore disabled.

- **Loading** started at process launch. For LogCatch, timing ended when indexing finished, the total line count was correct and the first rows were present. For Notepad++, timing ended when the editor was visible and the loaded byte count matched the file size.
- **Searching** started when submitting the prefilled keyword. Notepad++ ran Find All in Current Document and populated the results pane. LogCatch indexed all matches and displayed the count and first highlighted rows, rendering further rows on demand. These timings include UI automation overhead.
- Results depend on file size and match count. In a preliminary test with 3 million lines, LogCatch did not show the same loading advantage.

</details>

<a id="build"></a>

## Build and test

Install Visual Studio 2022 with Desktop development with C++, the Windows SDK, PowerShell 7 and NSIS 3. The first build downloads and verifies pinned versions of the WebView2 SDK and RE2. Building the application does not require Electron or Node.js.

~~~powershell
./build.ps1 -Tests -Millions 10 -Package
./tests/startup.ps1 -Runs 2
~~~

Run `./build.ps1 -Tests -Offline` to produce all three downloads. This also fetches Microsoft’s full x64 runtime installer. The optional `./build/release/runtime-test.exe --live` checks the online bootstrapper and offline installer signature without installing the runtime.

Optional differential and window tests require Node.js, Playwright and a sibling checkout of the original LogCatch project with dependencies installed. The window test uses an isolated profile and a temporary debugging port for the test process.

~~~powershell
node tests/query-diff.cjs build/release/query-test.exe
node tests/ui.cjs
~~~

Device capture, installation and upgrades also need testing on real machines.

## Source guide

Win32 and C++20 handle the desktop window and backend. The executable embeds the UI and serves it from memory through the system WebView2 Runtime. Rapid restarts may use an alternate WebView2 profile. RE2 links statically and Unicode processing uses system ICU. Workers scan blocks in parallel and publish results in order. Line offsets and matches use disk-backed indexes.

| Area | Start here | Key detail |
| --- | --- | --- |
| Startup and messaging | `src/window.cpp`, `ui/bridge.js`, `src/dispatch.cpp` | Request IDs correlate asynchronous responses across task queues |
| Capture and recovery | `src/devices.cpp`, `src/engine.cpp` | Decode pipe bytes in batches and recover complete records from `logs.bin` |
| Search and highlighting | `src/settings.cpp`, `src/query.cpp`, `ui/renderer.js` | Match UTF-8 bytes and convert ranges to UTF-16 for highlighting |
| Continuous scrolling | `src/engine.cpp`, `ui/reading.js`, `ui/renderer.js` | Render near the viewport and preserve the visible anchor when replacing rows |
| Project management | `src/project.cpp`, `ui/cache-manager.js` | Each window holds an exclusive project lock and reports readiness |
| Installation and updates | `src/updates.cpp`, `scripts/installer.nsi` | Keep registry paths, installed file names and update detection consistent |
| Runtime setup | `src/runtime.cpp`, `src/http.cpp` | Verify Microsoft signatures and recheck the runtime after installation |

### Formatting and comments

Use UTF-8 and LF. Document each source file’s purpose and explain constraints around threading, indexing, cancellation and recovery. Keep the keys in `ui/locales/en.json` and `ui/locales/zh-CN.json` synchronized. Both are strict JSON. Exclude third-party code, generated files and binaries from formatting.

Run clang-format 19 and Prettier 3 from the repository root.

~~~powershell
$nativeFiles = Get-ChildItem src, tests -Recurse -File -Include *.cpp, *.h
clang-format --dry-run --Werror $nativeFiles.FullName
prettier --check 'ui/*.js' 'ui/*.css' 'ui/*.html' 'tests/*.cjs'
~~~

<a id="contributing"></a>

## Contributing

Search [existing issues](https://github.com/RosesJack/LogCatch_native/issues) first. Include the app and Windows versions, log source, steps to reproduce, expected outcome and actual behavior. Prefer synthetic logs. Remove device identifiers, accounts and tokens before sharing.

Include test steps with your change. For UI changes, attach screenshots and update both translations and usage tips. See [AGENTS.md](AGENTS.md) for release checks.

## License

Licensed under Apache-2.0. See [LICENSE](LICENSE), [NOTICE](NOTICE) and the licenses in [third_party](third_party).
