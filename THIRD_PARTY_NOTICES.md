# 第三方组件声明

CodeMentor Studio 将成熟编辑器与桌面运行时集成为 C/C++ 教学 IDE。以下组件均未修改上游源码。工程授权、文件操作与冲突检测、历史快照、编译进程管理、诊断映射、补全与教学 AI 集成、IDE 交互、公开样例自测及测试由本项目实现。

| 组件 | 固定版本 | License | 实际作用 / 上游 |
|---|---|---|---|
| v86 | 0.5.494 | BSD-2-Clause | C11 沙盒的 x86 模拟器。https://github.com/copy/v86 |
| Alpine Linux x86、SeaBIOS、VGA BIOS | 3.22 分支及 v86 3d290f2 固件 | 各组件分别授权 | 沙盒内核、GCC、GDB、运行库及固件。组件记录见 docs/licenses/sandbox-packages.txt |
| Electron | 45.0.0 | MIT；内含 Chromium/Node 的第三方许可 | 桌面窗口、原生对话框、受限 IPC；https://github.com/electron/electron |
| React / React DOM | 19.3.1 | MIT | 界面状态与渲染；https://github.com/facebook/react |
| Monaco Editor | 0.57.0 | MIT | 编辑器、基础 C/C++ 高亮、补全扩展 API、查找替换、Diff；https://github.com/microsoft/monaco-editor |
| LLVM clangd | 23.1.0 | Apache-2.0 WITH LLVM-exception | 本机 C/C++ 语义补全和实时诊断。https://github.com/clangd/clangd/releases/tag/23.1.0 |
| Eclipse CDT GDB Debug Adapter | 2.0.0 | EPL-2.0 | 通过已安装的 GNU GDB 获取运行事件和调用栈。https://github.com/eclipse-cdt-cloud/cdt-gdb-adapter |
| Pi AI / Pi Agent Core / Pi Coding Agent | 1.6.0 | MIT | 模型流式通信、修改建议工具调用、SessionManager 本地会话存储与分支；https://github.com/earendil-works/pi/releases/tag/v1.6.0 |
| jsdiff | 8.0.4 | BSD-3-Clause | 比对样例测试的预期输出与实际输出；https://github.com/kpdecker/jsdiff |
| react-markdown / remark-gfm | 10.1.0 / 4.0.1 | MIT | 教学 AI 的 Markdown、列表和表格；https://github.com/remarkjs/react-markdown / https://github.com/remarkjs/remark-gfm |
| remark-math-extended / rehype-katex / KaTeX | 6.1.1 / 7.0.1 / 0.16.47 | MIT；KaTeX 字体为 OFL-1.1 | 聊天公式解析与本地排版；https://github.com/duz52/remark-math-extended / https://github.com/remarkjs/remark-math / https://github.com/KaTeX/KaTeX |
| Lucide React | 1.62.0 | ISC | 界面图标；https://github.com/lucide-icons/lucide |
| DOMPurify | 3.4.17 | Apache-2.0 OR MPL-2.0 | Monaco 间接依赖，采用 Apache-2.0 许可；https://github.com/cure53/DOMPurify |
| Marked | 14.0.0 | MIT | Monaco 间接依赖的 Markdown 处理；https://github.com/markedjs/marked |
| TypeScript | 5.9.3 | Apache-2.0 | 编译及类型检查；https://github.com/microsoft/TypeScript |
| Vite / React plugin | 8.3.5 / 6.1.2 | MIT | 界面构建；https://github.com/vitejs/vite / https://github.com/vitejs/vite-plugin-react |
| electron-builder | 26.18.0 | MIT | Windows NSIS 安装包；https://github.com/electron-userland/electron-builder |
| Playwright | 1.64.1 | Apache-2.0 | Electron 端到端测试；https://github.com/microsoft/playwright |
| tsx | 4.23.15 | MIT | TypeScript 测试运行；https://github.com/privatenumber/tsx |

[npm 依赖清单](docs/技术专题/npm依赖清单.md) 包含本机实际安装的传递依赖、精确版本与上游；`package-lock.json` 记录所有平台依赖及完整性校验。`docs/licenses/` 保留运行时及直接工具包的原始许可。Electron 自带的 `LICENSE` 与 `LICENSES.chromium.html` 随桌面运行时分发。

通过 npm overrides 将 Monaco 固定的 DOMPurify 3.4.15 升到 3.4.17，以修复 npm audit 报告的漏洞；未修改该组件源码。

Windows 本机编译使用用户自行安装的 GCC / G++ / MinGW-w64。安装包内的 C11 沙盒另含 Alpine Linux 版 GCC 和 GDB，版本及来源见 [沙盒组件记录](docs/licenses/sandbox-packages.txt)。自研 console-runner.c 用 MinGW GCC 构建；其所链接的 GCC Runtime Exception 和 MinGW-w64 运行时声明已保存在 docs/licenses/ 并随安装包分发。开发机验证使用 MinGW GCC/G++ 11.4.0；实际许可应查阅所安装工具链的发行说明。此阶段未集成或复制 Judge0、EduPlanner、MHPO、Theia、LangGraph 的实现。

项目根目录的 `license: UNLICENSED` 表示尚未由项目所有者选择自研代码的开放源码许可，并不改变以上第三方组件的许可义务。

Pi 的上游许可保存在 docs/licenses/Pi-LICENSE.txt。教学提示的等级、IDE 上下文选择、运行证据验证和修改预览由本项目实现。

随包的 KaTeX 字体版权声明及 SIL Open Font License 1.1 保存在 docs/licenses/KaTeX-fonts-OFL.txt。

v0.1.1 已移除 xterm.js 与 addon-fit。独立控制台运行器由本项目通过 Windows API 实现，并不调用 cmd.exe 或 PowerShell。

v0.1.2 引入官方 clangd-windows-23.1.0.zip，下载地址与 SHA-256 固定在 scripts/fetch-clangd.ps1。官方压缩包 SHA-256 为 `23412a240756a162e7b98a282f36aa2a23a88db5ce16a0cbc4fef7253768c810`。完整上游许可保存在 docs/licenses/LLVM-clangd-LICENSE.txt 和安装资源 clangd/LICENSE.TXT。语义分析由 clangd 提供，Monaco provider、受限 IPC 和 LSP 客户端由本项目实现。
