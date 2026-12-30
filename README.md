<div align="center">

![LogCatch Native — Find the error. Keep the context.](docs/media/en-banner.svg)

**English** · [简体中文](README.zh-CN.md)

[![Release](https://img.shields.io/github/v/release/RosesJack/LogCatch_native?label=Release)](https://github.com/RosesJack/LogCatch_native/releases/latest) ![Windows x64](https://img.shields.io/badge/Windows-x64-0078D4) ![C++20](https://img.shields.io/badge/C%2B%2B-20-00599C) [![Apache 2.0](https://img.shields.io/badge/License-Apache--2.0-467042)](LICENSE)

**[Download for Windows](https://github.com/RosesJack/LogCatch_native/releases/latest)** · [Quick start](#start) · [User guide](docs/guide.md) · [Report an issue](https://github.com/RosesJack/LogCatch_native/issues)

</div>

# LogCatch Native

**LogCatch Native is an open-source Android Logcat viewer for Windows x64.** Capture Android or HarmonyOS NEXT logs live, or open local UTF-8 logs from any application.

## Why LogCatch Native?

Search for `retry` and you’ll find the retry. The previous line says `HTTP 503`, so the filter hides it. LogCatch keeps the full log on the left and matches on the right. Click a line number to jump back, or **Alt-click** a match to preview the surrounding lines.

![Filter for timeout or retry, inspect line 16 and annotate the 503 response](docs/media/en-demo.gif)

*14-second walkthrough made with simulated logs and interface captures.*

<a id="start"></a>

## Quick start

1. [Download a Windows x64 build](https://github.com/RosesJack/LogCatch_native/releases/latest) and launch LogCatch Native.
2. Start the demo from **More**, connect a device, or drop in a folder of logs.
3. Enter `timeout`, press **Enter**, choose **OR**, then add `retry` in a second color. Click a matching line number to see the original request.

<a id="walkthrough"></a>

## What you can do

| When you need to… | Try this |
| --- | --- |
| Catch a fast-moving error | Pause the display while ADB or HDC keeps capturing. Filter by process and log level. |
| Trace one request | Combine keywords with AND, OR, exclusions and regex. Check each keyword’s match count. |
| Read a support bundle | Drop in files, folders or nested archives. Filter by source and time. |
| Revisit a bug | Save filter presets, reopen projects and jump to annotated lines. |
| Share a reproduction | Export original or filtered logs by time range, split into smaller files if needed. |
| Fit the viewer to your screen | Stack the panes or put them side by side. Customize colors, fonts and shortcuts. |

<a id="projects"></a>

[Follow the timeout example](docs/guide.md#walkthrough) · [Manage projects and storage](docs/guide.md#projects)

<a id="performance"></a>

## Performance

![10 million lines, 122 ms keyword search, 15.2 ms cached reopen](docs/media/en-performance.svg)

The C++20 engine found 100,000 case-insensitive matches for `ERROR` in a 998.6 MB synthetic UTF-8 file. Initial indexing took 136.5 ms separately. Reopening reused the same file and query.

Median of five runs on Windows 11 Pro, Intel Core i5-13490F, v1.18.16 x64. Excludes startup, UI transfer and rendering. [Reproduce the benchmark](docs/guide.md#performance).

<a id="download"></a>

## Downloads

Choose one file under [Release assets](https://github.com/RosesJack/LogCatch_native/releases/latest).

| Edition | Best for |
| --- | --- |
| Standalone EXE | Run directly without installing the app |
| Setup | Everyday use with File Explorer integration |
| Offline Setup | Install without internet access, including WebView2 |

[Installation and runtime details](docs/guide.md#download) · [Release notes](https://github.com/RosesJack/LogCatch_native/releases)

## FAQ

**Do I need a phone?** No. Try the built-in demo or open local files. Live capture uses ADB for Android and HDC for HarmonyOS NEXT.

**Does it run on macOS or Linux?** Only Windows x64 is supported. Windows 10 22H2 or Windows 11 is recommended.

**Can I delete the original logs after importing them?** Keep them. Local project indexes refer to the source files.

<a id="build"></a>
<a id="contributing"></a>

## Development

[Build and test](docs/guide.md#build) · [Contribute](docs/guide.md#contributing) · [Report a bug](https://github.com/RosesJack/LogCatch_native/issues/new)

## Support the project

If LogCatch Native helped you track down a bug, consider starring the repository. Have a workflow it could handle better? [Describe your use case](https://github.com/RosesJack/LogCatch_native/issues/new) with a small, anonymized example.

## License

Original LogCatch Native code is licensed under [Apache-2.0](LICENSE). Third-party components retain their own terms. See [NOTICE](NOTICE) and [third_party](third_party), or open **About → Licenses and notices** offline.
