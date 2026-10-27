# CodeMentor Studio

面向 C/C++ 编程学习的 Windows 桌面 IDE，基于 Electron + React + Monaco + xterm.js。

本阶段落实用户方案中的 **M02 本地工作区、M03 编辑与多标签、M04 编译运行**，以及桌面安装、版本对比、公开样例自测和本地学习事件。教师端、认证后端、在线判题、认知画像和教学 Agent 属于后续阶段，界面明确标注服务状态。

## 使用安装版

1. 运行 `release/CodeMentor-Studio-0.1.0-Setup.exe`，选择安装位置。安装后从开始菜单或桌面启动 CodeMentor Studio。
2. 在设置中确认 GCC/G++ 检测结果。默认查找系统 PATH，可手动选择已安装的 MinGW-w64 中的 `gcc.exe` 和 `g++.exe`。安装包不含编译器。
3. 打开本地工程，或在欢迎页创建 C++、C、BFS 多文件示例。
4. 用 F5 编译运行；F7 仅编译。BFS 模板自动选择“整个工程”。
5. 在“输入与样例”输入 stdin；留空可直接在终端输入一行并按 Enter。Ctrl+D / Ctrl+Z 发送 EOF。
6. “测试样例”将实际 stdout 与预期输出比较，忽略 CRLF 差异及行尾空格。这里只验证当前公开样例，不代表完整判题成绩。

首次运行每个工程时需要确认信任。本地程序拥有当前用户权限；时间限制和输出限制不是安全沙箱。陌生代码应使用后续隔离判题服务。学生代码不会由 Web 后端执行，本阶段也不启动 Web 后端。

## 从源码启动

需要 Node.js 24 LTS、npm、Windows 10/11 x64，以及支持 C17/C++17 的 GCC/G++。

```powershell
npm ci
npm run build
npm start
```

开发时使用 `npm run dev`（Vite 监听 127.0.0.1:5173；修改 Electron 主进程后需重启）。如果外部环境设置了 `ELECTRON_RUN_AS_NODE`，启动桌面应用前将其从该进程环境移除。标准 Node/npm 环境不需要额外配置。

```powershell
npm run typecheck   # TypeScript
npm test            # 文件系统/安全边界/真实 GCC 运行测试
npm run build
npm run test:e2e    # 真实 Electron 桌面测试
npm run licenses   # 生成依赖及许可清单
npm run package    # Windows NSIS 安装包与免安装目录
npm run test:package # 验证打包版的 C、C++ 和多文件样例
```

测试会创建独立临时工程和配置目录，不修改用户工程。E2E 的原生文件选择框由测试注入返回临时目录，其余编辑器、IPC、文件读写、编译器与进程都是真实执行。

## 功能

- 原生选择工程、最近工程、文件树、筛选、新建文件/文件夹、重命名、回收站删除。
- C/C++ 高亮、基本片段补全、行号、查找替换、多标签、撤销重做、中文 UTF-8 文件。
- 自动保存、Ctrl+S、全部保存、另存为、关闭未保存文件提示、外部文件修改冲突保护。
- 每文件最近 30 个保存版本、Monaco 双栏 Diff、历史还原。
- GCC/G++ 自动检测与自定义路径、C17/C++17/20/23、单文件/整个工程编译。
- xterm 终端、批量和逐行 stdin、stdout/stderr、退出码、停止、1—60 秒运行时限、1 MiB 输出上限、编译错误定位。
- 三个经过真实编译验证的示例、样例比较、运行证据、过期证据提示、本地学习元数据导出/清除。
- 深浅主题、字号设置、原生菜单和快捷键、Windows 安装/卸载。

## 文件与限制

工程文件保存在用户选择的目录。偏好、最近工程、信任记录、历史及事件保存在 Electron `userData` 目录（安装版默认 `%APPDATA%/codementor-studio`）。如需独立配置目录，可启动时传入 `--user-data-dir=绝对路径`，安装版测试使用此参数隔离测试数据。历史代码仅保存在本机；事件不含源码、输入数据或用户身份。可从“学习记录”导出最近 200 条记录并清除事件。卸载默认保留个人配置和历史。

仅打开 UTF-8 文本，单文件上限 2 MiB；二进制或其他编码会明确拒绝，避免静默损坏。目录树上限 3000 项、深度 12；忽略 `.git`、`node_modules`、构建目录和二进制产物。编译最多 100 个源文件。复杂 CMake 工程、GDB、完整 C/C++ LSP、内存/网络隔离和远程同步未包含在此阶段。

工程模式编译工程目录下所有 C/C++ 源文件，应只包含一个程序入口；多个独立练习请用“当前文件”模式或分开目录。链接错误没有行号时请查看完整终端输出。当前交互终端采用行式管道，不支持需要 TTY/全屏控制台的程序。

详细资料：[架构](docs/architecture.md)、[IPC 契约](docs/api-spec.md)、[测试报告](docs/test-report.md)、[备份恢复](docs/backup.md)、[第三方声明](THIRD_PARTY_NOTICES.md)、[AI 使用记录](docs/ai-usage-log.md)。
