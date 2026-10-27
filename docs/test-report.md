# IDE v0.1.0 测试与交付报告

验证日期：2026-10-27（Asia/Shanghai）。本报告对应桌面 IDE 阶段，覆盖原始方案的 M02/M03/M04、Windows 安装包与 Git 备份交付。教师 Web、认证、在线隐藏判题和教学 Agent 仍按总体方案另阶段开发。

## 环境

Windows x64（构建工具报告 10.0.26200），Node.js 24.11.1，npm 11.6.2，Electron 45.0.0，MinGW GCC/G++ 11.4.0。使用真实本地文件、编译器、子进程和 Electron；没有以静态截图或模拟输出代替运行结果。

## 实际执行结果

| 验证 | 命令/证据 | 结果 |
|---|---|---|
| 类型检查 | `npm run typecheck` | 通过 |
| 核心测试 | `npm test` | 25/25 通过，0 失败、0 跳过；实际控制台总耗时 310.809 秒 |
| 生产构建 | `npm run build` | 通过；生成 Renderer、Worker、主进程与 preload |
| 桌面端到端 | `npm run test:e2e` | 9/9 通过，0 失败、0 跳过，39.1 秒；见 evidence/e2e-results.json |
| 编辑/保存/Diff 稳定性复查 | 对该场景 `--repeat-each=3` | 3 次全部通过；明确等待窗口和编辑器获得焦点 |
| Windows 打包 | `npm run package` | NSIS x64 安装包与 win-unpacked 生成成功 |
| 打包版冒烟测试 | `npm run test:package` | C、C++、BFS 三个公开样例全部通过，Renderer 异常 0 |
| 实际安装/卸载 | `./scripts/test-install.ps1` | 安装退出码 0；安装目录内程序三样例通过；卸载退出码 0，已核实程序移除 |
| 打包内容一致性 | `node scripts/verify-package.mjs` | 21 个应用文件与本地构建输出逐字节一致，包括字体、Worker、界面与执行进程 |
| 依赖审计 | `npm audit --json` | 0 个已报告漏洞 |

核心测试的 Node 启动环境对新生成程序出现约 30 秒的进程创建等待；测试等待上限与“程序就绪后的运行时限”分别处理。独立执行进程和父进程看门狗使桌面保持可响应。安装版的三次公开样例（包含编译）实际耗时分别为 C++ 843 ms、C 394 ms、BFS 1328 ms；这些是单次功能验证记录，不是性能基准或学习效果实验。

## 需求与证据

| 需求 | 实际验证 |
|---|---|
| M02 本地工程 | 原生目录选择、最近工程持久化、中文/空格/符号路径、目录树、创建文件/目录、重命名、回收站删除 |
| M03 编辑与多标签 | Monaco 真实输入与保存、多标签、C++ 片段补全、撤销重做、查找替换、自动保存、另存为、关闭未保存提示 |
| 历史与冲突保护 | 30 版本保留上限、前后实际内容、双栏 Diff、快速打开/关闭 Diff、历史还原、外部修改拒绝覆盖 |
| M04 编译运行 | GCC 编译 C、G++ 编译 C++、多文件链接、批量 stdin、xterm 逐行输入、stdout、非零退出码、错误行跳转 |
| 异常处理 | 编译失败不执行、错误输出不算通过、缺少编译器、无限循环超时、主动停止、输出上限、并发任务拒绝 |
| 桌面访问边界 | Renderer 无 require/process、受限 preload、未授权最近目录拒绝、路径穿越/绝对路径/ADS/设备名/junction 拒绝 |
| 数据保护 | 非 UTF-8/二进制/超大文件拒绝；事件无源码与 stdin，支持本地导出/清除；测试使用独立配置与临时工程 |
| 安装交付 | 真实 NSIS 安装→已安装程序运行三个样例→卸载；安装包 SHA-256 与备份清单对应 |
| Git 备份 | `scripts/backup.mjs` 创建全历史 bundle、源码 ZIP、安装包副本，并克隆恢复后核对 HEAD/干净状态/git fsck；具体结果见独立备份中的 backup-manifest.json |

## 安装包

文件：`release/CodeMentor-Studio-0.1.0-Setup.exe`，142,337,228 字节。

SHA-256：`f25482c9da374e1800f5f3c022e47245abc4f6ee6c1ca8ee8ee9b5bab52a7282`。

安装包不包含 GCC/G++，使用电脑上已有工具链或在设置中指定路径。当前没有配置代码签名证书。程序启动、安装、卸载均已实际验证。

## 可查阅证据

- [安装版运行截图](evidence/packaged-smoke.png)
- [版本对比截图](evidence/desktop-diff.png)
- [桌面端到端原始 JSON](evidence/e2e-results.json)
- [安装版三样例运行记录](evidence/package-smoke.json)
- [安装与卸载记录](evidence/install-smoke.json)
- [应用文件与安装包哈希](evidence/packaged-files.json)

测试日志中的临时目录用于隔离测试，完成后已删除；记录仍保留当时的真实路径。所有截图均来自实际应用。

## 交付边界

当前提供受信任本地工程的编译执行，采用时间与输出限制，不提供网络/内存/文件系统沙箱。公开样例自测不等于在线隐藏测试成绩。完整 C/C++ LSP、GDB、复杂 CMake、共享数据库、教师端和教学 Agent 未计入本阶段完成项。第三方实现与自研部分见根目录 THIRD_PARTY_NOTICES.md。
