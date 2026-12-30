<div align="center">

![LogCatch Native — 找到异常，回看前因后果。](docs/media/zh-banner.svg)

[English](README.md) · **简体中文**

[![Release](https://img.shields.io/github/v/release/RosesJack/LogCatch_native?label=Release)](https://github.com/RosesJack/LogCatch_native/releases/latest) ![Windows x64](https://img.shields.io/badge/Windows-x64-0078D4) ![C++20](https://img.shields.io/badge/C%2B%2B-20-00599C) [![Apache 2.0](https://img.shields.io/badge/License-Apache--2.0-467042)](LICENSE)

**[下载 Windows 版](https://github.com/RosesJack/LogCatch_native/releases/latest)** · [快速上手](#start) · [使用指南](docs/guide.zh-CN.md) · [反馈问题](https://github.com/RosesJack/LogCatch_native/issues)

</div>

# LogCatch Native

**LogCatch Native 是一款适用于 Windows x64 的开源 Android Logcat 查看器。** 支持实时采集 Android 和 HarmonyOS NEXT 设备日志，也能打开其他应用的本地 UTF-8 日志。

## 为什么用 LogCatch Native？

搜索 `retry` 找到了重试记录，可解释这次重试的上一条日志只写着 `HTTP 503`，被筛选条件隐藏了。LogCatch 在左侧保留完整原文，右侧显示命中结果。点击行号就能回到原文，按住 **Alt** 单击命中记录还能原地预览上下文。

![筛选超时或重试记录，查看第 16 行之前的响应并标注 HTTP 503](docs/media/zh-demo.gif)

*14 秒操作演示，使用模拟日志和界面截图制作。*

<a id="start"></a>

## 快速上手

1. [下载 Windows x64 版本](https://github.com/RosesJack/LogCatch_native/releases/latest)，启动 LogCatch Native。
2. 从「更多」菜单启动演示，也可以连接设备，或把日志文件夹拖入窗口。
3. 输入 `timeout` 并按 **Enter**，选择 **OR**，换一种颜色添加 `retry`。点击命中行号，回到原文查看请求过程。

<a id="walkthrough"></a>

## 常见排查场景

| 遇到的问题 | 可以这样做 |
| --- | --- |
| 报错一闪而过 | 暂停显示，ADB 或 HDC 继续采集，再按进程和日志级别筛选。 |
| 想追踪一次请求 | 用 AND、OR、排除和正则组合条件，查看各关键词的命中行数。 |
| 收到一整包日志 | 拖入文件、文件夹或嵌套压缩包，按来源和时间缩小范围。 |
| 需要反复排查 | 收藏筛选条件，重新打开项目，从标注跳回关键记录。 |
| 需要分享复现过程 | 按时间段导出原文或命中结果，文件太大时可以分卷。 |
| 屏幕空间有限 | 切换上下或左右分屏，自定义配色、字体和快捷键。 |

<a id="projects"></a>

[跟着示例排查超时](docs/guide.zh-CN.md#walkthrough) · [管理项目和存储](docs/guide.zh-CN.md#projects)

<a id="performance"></a>

## 性能实测

![1,000 万行，关键词搜索 122 毫秒，复用缓存重开 15.2 毫秒](docs/media/zh-performance.svg)

在 998.6 MB 的模拟 UTF-8 日志中，C++20 引擎忽略大小写搜索 `ERROR`，找到 10 万条记录。首次建索引单独耗时 136.5 毫秒。重开时文件和查询条件均未改变。

测试环境为 Windows 11 专业版、Intel Core i5-13490F、v1.18.16 x64。取 5 轮中位数，不含启动、界面传输和绘制。[查看测试和复现方法](docs/guide.zh-CN.md#performance)。

<a id="download"></a>

## 下载版本

在[最新发布页](https://github.com/RosesJack/LogCatch_native/releases/latest)的 Assets 中选择一个文件。

| 版本 | 适用场景 |
| --- | --- |
| 免安装版 | 无需安装应用，直接运行 |
| 普通安装版 | 日常使用，支持资源管理器右键打开 |
| 离线安装版 | 无网络环境，内含 WebView2 运行库安装程序 |

[安装与运行库说明](docs/guide.zh-CN.md#download) · [版本记录](https://github.com/RosesJack/LogCatch_native/releases)

## 常见问题

**没有手机可以用吗？** 可以。启动内置演示或打开本地文件即可。实时采集 Android 日志使用 ADB，HarmonyOS NEXT 使用 HDC。

**支持 macOS 或 Linux 吗？** 目前仅支持 Windows x64，推荐 Windows 10 22H2 或 Windows 11。

**导入后可以删除本地日志吗？** 请保留原文件，项目索引需要读取它们。

<a id="build"></a>
<a id="contributing"></a>

## 开发与贡献

[构建与测试](docs/guide.zh-CN.md#build) · [参与贡献](docs/guide.zh-CN.md#contributing) · [报告问题](https://github.com/RosesJack/LogCatch_native/issues/new)

## 支持项目

如果 LogCatch Native 帮你定位了问题，欢迎给仓库点个 Star。如果某个排查步骤还不够顺手，欢迎[分享使用场景](https://github.com/RosesJack/LogCatch_native/issues/new)，并附上一小段脱敏示例。

## 许可证

LogCatch Native 自有代码采用 [Apache License 2.0](LICENSE)。第三方组件遵循各自的许可条款。详见 [NOTICE](NOTICE) 和 [third_party](third_party)，也可在「关于 → 许可证与版权声明」中离线查看。
