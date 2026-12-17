**简体中文** · [English](README.en.md)

# LogCatch Native

在 Windows 上采集 Android 和 HarmonyOS NEXT 日志，或直接分析本地 UTF-8 文件。左侧保留完整日志，右侧只看命中结果。点击命中行号，就能回到原文查看前后发生了什么。

**[下载最新版本](https://github.com/RosesJack/LogCatch_native/releases/latest)** · [版本记录](https://github.com/RosesJack/LogCatch_native/releases) · [反馈问题](https://github.com/RosesJack/LogCatch_native/issues) · [性能实测](#大日志性能实测) · [构建与测试](#架构与构建)

![左右分屏展示 600 行原始日志和 90 行超时或重试记录](docs/media/zh-overview.png)

> 截图和动图来自 v1.18.16 开发版，使用模拟日志。已发布版本的功能以对应的发布说明为准。

## 大日志性能实测

在 **1,000 万行**日志中忽略大小写搜索 `ERROR`，引擎用 **122.0 ms** 找到 10 万条记录。文件和查询条件都没变时，重开可复用索引和命中结果，本次实测耗时 **15.2 ms**。

| 日志规模 | 首次建索引 | 搜索 `ERROR` | 复用缓存重开 | 读取 200 行 |
| --- | ---: | ---: | ---: | ---: |
| 100 万行（99.86 MB） | 23.1 ms | 17.5 ms | 3.7 ms | 0.85 ms |
| 1,000 万行（998.6 MB） | 136.5 ms | 122.0 ms | 15.2 ms | 0.88 ms |

引擎按块并行扫描文件，按原始顺序合并结果。浏览时按索引读取日志，窗口只渲染可见区域附近的行。测试中，日志量增加到 10 倍，建索引和搜索耗时随之增加，但读取 200 行仍在 1 ms 以内。

<details>
<summary>测试环境与复现方法</summary>

Windows 11 专业版，Intel Core i5-13490F，LogCatch Native v1.18.16 Release x64。[测试程序](tests/engine.cpp) 每轮生成含中文的 UTF-8 日志，每 100 行有 1 行包含 `ERROR`。每种规模运行 5 次，表中取中位数。读取 200 行的耗时先在每轮取 50 次平均值，包含行标识和 JSON 构造。

文件刚写入，可能命中系统缓存。计时不含程序启动、界面传输和绘制。冷盘读取、复杂正则和日志行长度都会影响结果。按[构建说明](#架构与构建)完成 `-Tests` 构建后，在仓库根目录运行以下 PowerShell 命令。

```powershell
foreach ($millions in 1, 10) {
    1..5 | ForEach-Object { ./build/release/engine-test.exe $millions }
}
```

</details>

### 千万行日志实测，Notepad++ 慢在哪里？

反复排查大日志时，最影响节奏的是每次改关键词后都要等结果。对同一份接近 1 GB 的日志，Notepad++ 列出 10 万条匹配需要约 **3.2 秒**，LogCatch 用约 **0.24 秒**完成筛选并显示首屏，查询耗时约为 Notepad++ 的 **1/13**。

| 操作 | LogCatch Native 1.18.16 | Notepad++ 8.8.7 | LogCatch 节省的时间 |
| --- | ---: | ---: | ---: |
| 启动应用并加载 1,000 万行 | **820 ms** | 1,261 ms | 35% |
| 忽略大小写查找 `error`，命中 10 万行 | **244 ms** | 3,210 ms | 92% |

<details>
<summary>两款应用如何计时</summary>

在同一台 Windows 11 电脑上交替测试，每款应用各启动 3 次，取中位数。使用同一份 998.6 MB 的 UTF-8 合成日志，未清空系统文件缓存。LogCatch 每次使用新项目，Notepad++ 使用独立实例，禁用插件和会话恢复。

- **加载**从启动进程开始。LogCatch 计到索引完成、总行数正确且首屏已有日志行；Notepad++ 计到编辑器可见且载入字节数与文件一致。
- **查询**从提交已输入的关键词开始。Notepad++ 执行“在当前文件中查找”，等待全部匹配写入结果窗口。LogCatch 建立完整命中索引，显示命中总数和首屏高亮，后续按需渲染。上表衡量这两种实际操作的等待时间，包含界面自动化开销。
- 结果随文件大小和命中数量变化。例如在 300 万行的预试中，LogCatch 启动加载没有表现出同样的优势。

</details>

## 选择 Windows x64 版本

推荐 Windows 10 22H2 或 Windows 11。打开下载页，在 **Assets** 中选择一个文件。三种版本都会复用已安装的 [WebView2 运行库](https://developer.microsoft.com/microsoft-edge/webview2/)。

| 使用场景 | 文件名 | 缺少运行库时 |
| --- | --- | --- |
| 直接运行或临时排查 | `LogCatchNative-<版本>-win-x64.exe` | 确认后联网补装，继续打开所选文件。取消不会创建项目 |
| 日常使用 | `LogCatchNative-Setup-<版本>.exe` | 安装前从微软下载引导程序并补装 |
| 内网或无网络环境 | `LogCatchNative-Setup-Offline-<版本>-x64.exe` | 包含微软 x64 独立安装程序，可离线补装 |

安装版可选择目录、创建快捷方式，并支持从资源管理器右键打开多个文件。免安装版也会在用户目录保存数据。在线引导程序的进度不包括微软安装器后续的下载，失败可重试。卸载应用会保留共享运行库。

## 打开日志或开始采集

- **先试用**。没有设备时，打开「更多」菜单启动演示，练习暂停、筛选和定位。
- **本地文件**。点击文件夹图标，一次选择一个或多个 UTF-8 文件。应用按各文件首行时间排列文件，底部显示文件数。右键日志可隐藏文件名、显示简短文件名或完整文件名。重新打开时可复用磁盘索引，文件追加后可增量扫描。
- **设备采集**。打开设备工具栏，选择已连接的 Android 或 HarmonyOS NEXT 设备，点击开始采集。应用可自动寻找 `adb.exe` 或 `hdc.exe`，也可在「更多」中手动指定。暂停显示期间，采集和计时仍会继续。
- **跟随最新**。向上滚动不会取消跟随，收到新日志时会回到底部。要停留在历史记录，取消勾选「跟随最新」或暂停显示。

也可以从命令行打开文件。以下示例使用 PowerShell，将程序名和文件路径换成本机实际值。

~~~powershell
& ".\LogCatchNative-1.18.17-win-x64.exe" "D:\logs\client.log" "D:\logs\network.log"
~~~

## 示例：排查请求超时与重试

### 1. 用顶部搜索框筛选

输入 `timeout`，按 **Enter**。选择 **OR**，换一个高亮颜色，再输入 `retry` 并按 **Enter**。示例中的 600 行原文保持不变，命中结果从 30 行增加到 90 行。

![依次添加 timeout 和 retry，观察命中数量与颜色变化](docs/media/zh-filter.gif)

- **组合条件**。AND 和 OR 从左到右计算。例如 `timeout OR retry AND Network` 等价于 `(timeout OR retry) AND Network`。正则模式下也可用 `timeout|retry|HTTP 5[0-9]{2}` 查找多种异常。
- **单独调整规则**。每条条件独立保存颜色、大小写、正则和全词匹配选项。右键条件可一次调整多个选项，也可以排除或临时禁用条件。
- **按进程和级别缩小范围**。进程列表可多选 10 项，收起时统一应用，按 **Esc** 放弃改动。已选进程在下次展开时置顶。采集期间会按名称重新查找重启后的进程。进程和日志级别筛选只影响命中结果。
- **控制执行时机**。偏好设置中，自动模式在追加或修改筛选条件后执行，手动模式允许先调整多条条件，再按 **Enter** 或点击搜索。常用组合可以加入收藏、填写描述或通过 JSON 分享。

### 2. 在窗口内查找并回看原文

点击要查找的窗口，按 **Ctrl+F**，输入 `HTTP 503`。窗口查找在当前面板内循环定位，不改动顶部筛选条件。若当前只显示 `timeout` 和 `retry` 的命中行，请在「全部日志」里查找 503。

![在全部日志中查找 HTTP 503，向后再向前定位](docs/media/zh-find.gif)

| 操作 | 方法 |
| --- | --- |
| 从选中文字开始查找 | 选中日志正文，再按 **Ctrl+F** |
| 下一个 / 上一个 | 在查找框内按 **Enter** / **Shift+Enter**，或点击上下箭头 |
| 清空 / 关闭 | 框内 × 清除文字并保留选项，右侧 × 或 **Esc** 关闭并清空 |
| 查看命中行上下文 | 点击「命中结果」的行号 |
| 切换窗口或交换分屏 | **Alt+Q**。支持单窗口、左右分屏、上下分屏，拖动分隔条调整比例 |
| 收起或展开工具栏 | **Ctrl+Shift+H**。全屏时按 **Esc** 退出全屏 |

窗口查找支持区分大小写、正则、全词和整行匹配。长行可切换自动换行，横向滚动时行号固定在左侧。主题、字体、日志级别颜色和快捷键均可调整。

### 3. 标记关键行

右键目标日志添加标注，例如「检查 HTTP 503 后的重试间隔」。拖动气泡或锚点可避开正文。点击气泡可调整直线、折线、颜色、线宽和虚实线。默认连线、边框和文字为红色，新标注沿用上次调整的外观。展开右侧标注栏可搜索、编辑、删除或跳转到原文。

![标注连线指向 HTTP 503，侧栏列出标注和来源行号](docs/media/zh-notes.png)

### 4. 导出需要分享的时间段

从「全部日志」导出完整上下文，或从「命中结果」只导出筛选后的记录。只要屏幕上的几行时，可直接复制或导出可见行。需要更多记录时，打开导出菜单，选择「导出全部日志」。

<img src="docs/media/zh-export.png" width="420" alt="指定起止时间，按每个文件 100 MB 分卷导出">

- 可导出全部时间、最近若干小时或自定义起止时间。无时间的续行沿用同一来源上一条已读取的时间。指定时间范围时，无法确定时间的行会跳过。
- 可生成单个文件或多个文件。默认每卷 100 MiB，可修改。分卷保留完整日志行，因此单行超出上限时文件可能更大。
- 文件按首行的本地时间命名，重名自动追加序号。全部时间导出时，首行无法确定时间则使用导出时间。

## 项目、存储与升级

- 每个窗口独立使用一个项目。新建项目会保留原项目，在项目管理中可重命名、重新打开或清理。**请保留本地源文件**，项目索引依赖它们。
- 默认每轮累计采集 2 小时，每项目 10 GiB，先到达的上限生效。时长到限后手动开始新一轮可保留旧日志。空间到限后可新建项目或调整偏好设置。
- 默认用户目录为 `%APPDATA%\LogCatchNative`，可用 `--user-data-dir="D:\LogCatchData"` 指定独立目录。偏好设置中的项目缓存路径对新窗口生效。旧项目保留在原目录，切回原路径并重新打开窗口即可访问，留空恢复默认。
- 本项目源自 [LogCatch](https://github.com/RosesJack/LogCatch) 1.18.11，与 Electron 版隔离，不自动迁移 SQLite 缓存。主题和收藏可通过 JSON 交换。
- 应用检查本仓库最新正式版。免安装版另存新版 EXE，保留原程序。普通和离线安装版共用安装更新渠道，确认后运行安装向导。离线电脑需手动复制新离线包。1.18.11 指向旧仓库，需先手动升级一次。
- 发布使用 `v主版本.次版本.修订号` 标签，文件名版本不带 `v`。同一正式版应提供免安装和普通安装文件，另可附加离线包。更新器按安装类型选择文件，校验长度和 GitHub 提供的 SHA-256。


## 源码阅读指南

| 想了解的功能 | 从哪里开始 | 关键约定 |
| --- | --- | --- |
| 启动与消息传递 | `src/window.cpp`、`ui/bridge.js`、`src/dispatch.cpp` | 页面按请求 ID 接收异步结果。原生端按任务类型分队列处理。 |
| 采集与恢复 | `src/devices.cpp`、`src/engine.cpp` 的 `ingest` 和 `restoreLive` | 管道以字节到达，解码成行后批量写入。重启时只能恢复完整记录。 |
| 搜索与高亮 | `src/settings.cpp`、`src/query.cpp`、`ui/renderer.js` | 每条规则独立保存选项。引擎按 UTF-8 字节匹配，页面用 UTF-16 偏移高亮。 |
| 连续滚动 | `src/engine.cpp` 的 `page`、`ui/reading.js`、`ui/renderer.js` 的 `renderView` | 页面只渲染视口附近的行。切片外用占位高度表示，切换切片时保留可见行的位置。 |
| 项目管理 | `src/project.cpp`、`ui/cache-manager.js` | 每个窗口独占一个项目目录。打开历史项目时要等新窗口报告就绪。 |
| 升级与安装 | `src/updates.cpp`、`scripts/installer.nsi` | 注册表中的安装目录、安装后的文件名和更新器的识别条件需保持一致。 |
| 运行库引导 | `src/runtime.cpp`、`src/http.cpp` | 在打开项目之前检测运行库。下载和离线安装都要验证微软签名，并在安装结束后重新检测。 |

## 代码格式与注释

源码使用 UTF-8 和 LF。C++ 使用仓库的 `.clang-format`，界面和 Node.js 测试使用 `.prettierrc.yaml`。新增源文件时，在文件开头说明职责。在跨线程读写、索引换算、异步取消和异常恢复等位置写清原因和约束，修改逻辑时同步更新注释。

`ui/locales/zh-CN.json` 和 `ui/locales/en.json` 是严格 JSON，分别存放简体中文和英文文案。两份文件使用相同的消息键，不要添加注释字段。新增文案时同步维护两份语言包。第三方代码、生成文件和二进制资源不参与源码格式化。

在仓库根目录使用 clang-format 19 和 Prettier 3 检查格式。

~~~powershell
$nativeFiles = Get-ChildItem src, tests -Recurse -File -Include *.cpp, *.h
clang-format --dry-run --Werror $nativeFiles.FullName
prettier --check 'ui/*.js' 'ui/*.css' 'ui/*.html' 'tests/*.cjs'
~~~

## 架构与构建

Win32 和 C++20 管理窗口、设备、扫描、项目及更新。ui 包含原版渲染模块与 WebView2 消息桥。页面资源编译进 EXE，从本地内存提供。WebView2 使用系统运行时，快速重启时可能使用备用配置目录。RE2 静态链接，Unicode 处理使用系统 ICU。文件按块并行处理，按原顺序发布结果。行偏移和命中索引映射到磁盘，实时数据写入项目的 logs.bin。

在 VS 2022 桌面 C++ 工作负载、Windows SDK、PowerShell 7 和 NSIS 3 环境中执行。首次构建下载并校验固定版本的 WebView2 SDK 与 RE2。构建无需 Electron 或 Node.js。

~~~powershell
./build.ps1 -Tests -Millions 10 -Package
./tests/startup.ps1 -Runs 2
~~~

执行 `./build.ps1 -Tests -Offline` 可同时生成三种文件。构建离线包会从微软获取完整的 x64 运行库，普通构建无需下载它。随后可运行 `./build/release/runtime-test.exe --live` 联网校验引导程序并验证离线文件签名，测试不会安装运行库。

可选的差分和窗口测试使用 Node.js、Playwright 和相邻的原版项目及其已安装依赖。窗口测试仅为测试进程启用临时调试端口和独立配置目录。

~~~powershell
node tests/query-diff.cjs build/release/query-test.exe
node tests/ui.cjs
~~~

真机采集和实际安装升级仍需实机验证。

Apache-2.0，见 LICENSE、NOTICE 及 third_party 中的许可文件。
