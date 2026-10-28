# v0.1.2：界面缩放、样例输出与 clangd 补全

日期：2026-10-28。根据用户试用反馈，继续保留独立控制台与编译结果表，新增整体缩放、独立字号、专用样例输出和开源补全模块。

## 实现

- 标题栏按钮及原生菜单调整整个界面 75%—150%；设置调整界面字号 11—18、编辑器字号 11—32。Monaco、Diff 与样例输入/输出跟随代码字号，配置持久化。窗口可调整大小，窄窗口收起学习侧栏。
- 样例面板并排显示标准输入与只读程序输出，标准错误单独显示。仅面板右侧“编译运行”使用样例输入；顶部按钮和 F5 继续打开独立控制台，供用户实时输入。普通运行保留上次样例结果。
- 空的样例输入也发送 EOF，避免无输入程序一直等待；可选“比较预期输出”，未勾选时仅运行并显示输出。
- 内置官方 LLVM clangd 23.1.0 与内建头文件，Monaco provider 经受限 IPC/LSP 获取语义补全。本机运行，可关闭或选择外部 clangd。支持 C/C++ 成员、工程头文件和 MinGW 标准库。
- 修复 Monaco URI 的查询参数重复解码问题，确保包含中文、空格、& 和 + 的文件名也能补全；更改编译器或标准时重启补全服务。
- F5 弹出真实 Windows 控制台；编译和链接错误在下方表格显示并可定位，内嵌终端保持移除。

## 实际检查结果

| 检查 | 结果 |
|---|---|
| `npm run typecheck` | 通过 |
| `npm test` | 34/34 通过，0 失败、0 跳过，113.018 秒 |
| `npm run test:e2e`，最终完整运行 | 13/13 通过，0 失败、0 跳过，86.275 秒 |
| `npm run package` | Windows NSIS x64 安装包生成成功 |
| `npm run test:package` | 7 个场景通过；Renderer 异常 0 |
| `node scripts/verify-package.mjs` | 373 个应用及 clangd 资源文件与构建一致 |
| `npm audit --omit=dev --json` | 运行依赖报告漏洞 0 |
| 官方 clangd 下载 | 固定 ZIP SHA-256 校验通过，实际执行版本 23.1.0 |

新增核心测试使用真实 clangd，验证工程头文件成员、std::vector 的 push_back/size、C 结构体、未保存内容及中文/emoji 的 UTF-16 列位置；验证模块关闭与越界工程路径拒绝。执行测试还验证空 stdin 立即 EOF、非零退出码和 stdout/stderr 分离。

桌面测试通过实际 Monaco 建议列表双击插入结构体成员，使用包含特殊字符的文件名，随后关闭模块并核对空补全结果。缩放测试核对实际 Electron zoomFactor、字体 CSS、持久化、900×600 窗口及 150% 缩放时主要按钮可见。高倍缩放截图通过 Electron capturePage 获取，避免自动化页面截图在缩放下裁切。

打包测试使用独立临时配置与工程，覆盖 C++、C、BFS 三个样例及专用输出框、真实原生控制台输入/输出/结束保留/按键关闭、缩放与字号及重载持久化、内置 clangd 路径和成员插入、编译错误表及不存在内嵌终端。输入驱动仅附加到测试创建的控制台 PID。未覆盖安装用户已有版本；本次验证运行的是打包后的免安装目录，原 v0.1.0 安装/卸载记录继续保留。

## 证据与交付

- [桌面测试 JSON](evidence-v0.1.2/e2e-results.json)
- [打包版验证记录](evidence-v0.1.2/package-smoke.json)
- [打包文件与安装包校验值](evidence-v0.1.2/packaged-files.json)
- [真实控制台屏幕文本](evidence-v0.1.2/packaged-console-screen.txt)
- [样例输入和程序输出](evidence-v0.1.2/sample-output-v0.1.2.png)
- [界面与代码字号](evidence-v0.1.2/display-settings-v0.1.2.png)
- [窄窗口](evidence-v0.1.2/display-narrow-v0.1.2.png)
- [特殊文件名的语义补全](evidence-v0.1.2/clangd-completion-v0.1.2.png)
- [打包版语义补全](evidence-v0.1.2/packaged-clangd-v0.1.2.png)
- [打包版编译错误](evidence-v0.1.2/packaged-compiler-errors-v0.1.2.png)

安装包：`release/v0.1.2/CodeMentor-Studio-0.1.2-Setup.exe`，159,292,384 字节。

SHA-256：`ff67f1264910458a8027984b1a93106fdc120c68ed993b6300ad98a605653b55`。

源码、测试、补全下载脚本和上游许可随 Git 保留；clangd 二进制不计入源码仓库，安装包已包含。备份与恢复方法见 [backup.md](backup.md)，实际提交和校验值以独立备份目录的清单为准。此阶段仅使用 LSP 补全，不包含调试器、引用导航或复杂工程配置导入。
