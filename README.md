# LogCatch Native

Windows x64 原生版，对应 [LogCatch](https://github.com/RosesJack/LogCatch) 1.18.11。推荐 Windows 10 22H2 或 Windows 11。安装版提供目录选择、快捷方式和资源管理器多文件右键入口。免安装版也会在用户目录保存数据。

## 选择下载文件

界面使用 [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)。已有可用运行库时，以下三种版本都会跳过补装。

| 文件 | 缺少运行库时的行为 |
| --- | --- |
| `LogCatchNative-版本号-win-x64.exe` | 先询问，点击「立即安装」后联网补装，完成后继续打开原来选中的文件。取消不创建项目。 |
| `LogCatchNative-Setup-版本号.exe` | 在安装 LogCatch 之前自动从微软下载引导程序并安装运行库。 |
| `LogCatchNative-Setup-Offline-版本号-x64.exe` | 包含微软的 x64 独立安装程序，可在无法联网的电脑上补装运行库。 |

在线引导程序的下载进度不包含后续由微软安装器管理的下载。校验或安装失败时可以重试。卸载 LogCatch 会保留系统共享的运行库。离线安装版与普通安装版使用相同的安装目录和更新渠道。无法联网时，手动复制新版安装包到目标电脑运行即可。

## 使用

- 打开一个或多个 UTF-8 文件，或将路径作为命令行参数传入。按首行时间排序，支持磁盘索引复用和追加扫描。打开历史项目需要保留源文件。
- 连接 Android 或 HarmonyOS NEXT 设备，自动发现或手动选择 adb.exe、hdc.exe。也可以在更多菜单中运行演示。暂停显示时继续采集。默认每轮累计 2 小时，到限后手动开始新一轮会保留已有日志。每项目默认空间上限为 10 GiB。
- 在进程列表中可连续勾选最多 10 个进程，收起时一次应用，按 Esc 放弃本次改动。再次展开时已选进程置顶。向上滚动浏览历史不会关闭跟随最新，新日志到达后会回到底部。
- 支持左结合 AND/OR、多色关键词、排除、禁用、正则、全词、级别、进程、历史和收藏。可分屏、查找、定位上下文、标注、复制、导出、切换语言和自定义主题及快捷键。
- 默认数据目录为 %APPDATA%\LogCatchNative，可用 --user-data-dir=路径 指定另一目录。与 Electron 版本隔离，旧 SQLite 缓存不自动迁移。收藏和主题可以通过 JSON 交换。
- [下载与版本记录](https://github.com/RosesJack/LogCatch_native/releases)。应用只检查本仓库最新正式版。旧版 1.18.11 指向原版仓库，需要手动升级一次。
- 免安装版下载 `LogCatchNative-版本号-win-x64.exe`，自行选择保存位置，保留旧程序。安装版根据当前用户的安装记录和程序路径识别，下载 `LogCatchNative-Setup-版本号.exe`，确认后运行安装向导。
- 发布时使用 `v主版本.次版本.修订号` 标签，在同一条正式 Release 上传两个文件，文件名中的版本号不带 v。更新器只接受对应类型的文件，核对长度和 GitHub 提供的 SHA-256，不会跨类型升级。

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

本机一次 Release 测试中，刚写入的 998,600,000 字节合成文件共 1,000 万行，建索引 133.4 ms，忽略大小写搜索 ERROR 111.4 ms，同查询重开 14.6 ms，读取 200 行平均 0.92 ms。结果受系统文件缓存影响，不包含前端传输与绘制，不代表冷盘或所有查询速度。真机采集和实际安装升级仍需实机验证。

Apache-2.0，见 LICENSE、NOTICE 及 third_party 中的许可文件。
