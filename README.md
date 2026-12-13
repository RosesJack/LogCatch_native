# LogCatch Native

独立的极致性能、小体积 Windows 版本预研项目。当前仅建立项目边界与设计，尚无可运行界面，不替换 Electron 版本。

技术候选：C++17、Win32、DirectWrite；固定大小读取缓冲、按需行偏移索引、可见行绘制、可取消原生扫描。避免携带 Chromium 或托管运行时。

兼容目标：复用 LogCatch 查询语义测试与基准数据，支持中文、AND/OR 左结合、标注与大文件；先验证文件读取/搜索，再逐步实现界面。不得以删功能或更改搜索含义换取性能数字。

现有版本仓库：https://github.com/RosesJack/LogCatch

协议：Apache-2.0。
