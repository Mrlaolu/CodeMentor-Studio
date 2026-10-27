# v0.1.1：独立控制台与编译结果改进

日期：2026-10-27。依据用户试用反馈：运行时需要像 Dev-C++ 一样弹出独立窗口输入；移除内嵌终端；编译错误需要直接显示。

## 实现与实际验证

- F5 编译成功后打开真正的 Windows 控制台，stdin/stdout/stderr 直接连接控制台。不会把样例测试数据自动填给普通运行。
- 等待用户输入不限时；样例测试仍保留独立的超时和输出限制。点击 IDE“停止”或关闭控制台可结束运行。
- 学生程序结束后立即将退出码反馈给 IDE，控制台保留输出，并提示“按任意键关闭”。控制台不会随着执行 Worker 退出而消失。
- 移除内嵌终端组件及 xterm 依赖。IDE 底部改为“编译结果 / 编译日志 / 样例测试”。编译日志是只读文本。
- 编译结果表显示文件、行、列、类型和信息，并汇总错误/警告数。点击源码诊断直接跳转。驱动/链接器错误没有行号时也显示，位置以“—”表示，不伪造源码位置。
- 发布目录使用 `release/v0.1.1`，保留用户正在使用的 v0.1.0 文件。新版原生窗口标题为 `CodeMentor Studio 0.1.1`。

## 测试结果

| 检查 | 实际结果 |
|---|---|
| TypeScript 类型检查 | 通过 |
| `npm test` | 29/29 通过，0 失败、0 跳过，26.870 秒 |
| `npm run test:e2e` | 10/10 通过，0 失败、0 跳过，41.9 秒 |
| `npm run package` | Windows NSIS x64 安装包生成成功 |
| `npm run test:package` | 打包版 C、C++、BFS 样例及独立控制台输入共 4 个场景通过；Renderer 异常 0 |
| `node scripts/verify-package.mjs` | 18 个应用文件匹配本地构建，包括独立控制台运行器 |
| `npm audit --omit=dev --json` | 运行依赖报告漏洞 0 |

控制台测试使用独立的原生测试驱动，只附加到本次测试启动的运行器 PID，通过 Windows 控制台输入 API 输入 `20 22`，核对真实屏幕输出 `<answer>42</answer>`，确认窗口可见且程序结束后仍显示关闭提示。测试将样例时限设为 1 秒，延后 1.6 秒输入，验证普通运行不会受样例时限影响；另验证等待输入时仍可停止。打包版也重复了输入、输出、保留窗口和按键关闭检查。

端到端测试覆盖编译错误自动显示、错误数、表头、跳转、无源码位置的链接错误、编译警告、内嵌终端不存在，以及既有文件/编辑功能。此版本未执行覆盖安装或关闭用户正在试用的旧版窗口；原 v0.1.0 安装/卸载记录保留在原测试报告中。

## 可查阅证据

- [编译错误界面](evidence-v0.1.1/compiler-errors.png)
- [打包版界面](evidence-v0.1.1/packaged-smoke.png)
- [独立控制台真实屏幕文本](evidence-v0.1.1/packaged-console-screen.txt)
- [桌面测试 JSON](evidence-v0.1.1/e2e-results.json)
- [打包版验证记录](evidence-v0.1.1/package-smoke.json)
- [应用文件及安装包校验值](evidence-v0.1.1/packaged-files.json)

安装包：`release/v0.1.1/CodeMentor-Studio-0.1.1-Setup.exe`，138,732,894 字节。

SHA-256：`4dbceb58b5ff28f859539ed186ca94d6191cfdc500780e2f9f72bc7d8c78a8f0`。

独立备份见 `docs/backup.md` 及对应备份目录的 `backup-manifest.json`。自研控制台帮助程序与原生测试驱动源码随 Git 保留，构建产物不计入源码仓库。Windows API 使用参考官方 AllocConsole、CreateProcessW 和 Job Object 文档；无命令解释器调用。
