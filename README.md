# LogCatch Native

Windows x64 原生版，对应 [LogCatch](https://github.com/RosesJack/LogCatch) 1.18.11。双击 dist 中的 win-x64.exe 即可启动。Setup 安装版另提供目录选择、快捷方式和资源管理器多文件右键入口。需要系统安装 Microsoft Edge WebView2 Runtime，推荐 Windows 10 22H2 或 Windows 11。免安装版也会在用户目录保存数据。

## 使用

- 打开一个或多个 UTF-8 文件，或将路径作为命令行参数传入。按首行时间排序，支持磁盘索引复用和追加扫描。打开历史项目需要保留源文件。
- 连接 Android 或 HarmonyOS NEXT 设备，自动发现或手动选择 adb.exe、hdc.exe。也可以在更多菜单中运行演示。暂停显示时继续采集，默认每项目累计 2 小时或 10 GiB。
- 支持左结合 AND/OR、多色关键词、排除、禁用、正则、全词、级别、进程、历史和收藏。可分屏、查找、定位上下文、标注、复制、导出、切换语言和自定义主题及快捷键。
- 默认数据目录为 %APPDATA%\LogCatchNative，可用 --user-data-dir=路径 指定另一目录。与 Electron 版本隔离，旧 SQLite 缓存不自动迁移。收藏和主题可以通过 JSON 交换。
- [下载与版本记录](https://github.com/RosesJack/LogCatch_native/releases)。应用只检查本仓库最新正式版。旧版 1.18.11 指向原版仓库，需要手动升级一次。
- 免安装版下载 `LogCatchNative-版本号-win-x64.exe`，自行选择保存位置，保留旧程序。安装版根据当前用户的安装记录和程序路径识别，下载 `LogCatchNative-Setup-版本号.exe`，确认后运行安装向导。
- 发布时使用 `v主版本.次版本.修订号` 标签，在同一条正式 Release 上传两个文件，文件名中的版本号不带 v。更新器只接受对应类型的文件，核对长度和 GitHub 提供的 SHA-256，不会跨类型升级。

## 架构与构建

Win32 和 C++20 管理窗口、设备、扫描、项目及更新。ui 包含原版渲染模块与 WebView2 消息桥。页面资源编译进 EXE，从本地内存提供。WebView2 使用系统运行时，快速重启时可能使用备用配置目录。RE2 静态链接，Unicode 处理使用系统 ICU。文件按块并行处理，按原顺序发布结果。行偏移和命中索引映射到磁盘，实时数据写入项目的 logs.bin。

在 VS 2022 桌面 C++ 工作负载、Windows SDK、PowerShell 7 和 NSIS 3 环境中执行。首次构建下载并校验固定版本的 WebView2 SDK 与 RE2。构建无需 Electron 或 Node.js。

~~~powershell
./build.ps1 -Tests -Millions 10 -Package
./tests/startup.ps1 -Runs 2
~~~

可选的差分和窗口测试使用 Node.js、Playwright 和相邻的原版项目及其已安装依赖。窗口测试仅为测试进程启用临时调试端口和独立配置目录。

~~~powershell
node tests/query-diff.cjs build/release/query-test.exe
node tests/ui.cjs
~~~

本机一次 Release 测试中，刚写入的 998,600,000 字节合成文件共 1,000 万行，建索引 133.4 ms，忽略大小写搜索 ERROR 111.4 ms，同查询重开 14.6 ms，读取 200 行平均 0.92 ms。结果受系统文件缓存影响，不包含前端传输与绘制，不代表冷盘或所有查询速度。真机采集和实际安装升级仍需实机验证。

Apache-2.0，见 LICENSE、NOTICE 及 third_party 中的许可文件。
