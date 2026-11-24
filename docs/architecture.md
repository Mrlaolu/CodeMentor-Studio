# 桌面 IDE 架构

## 范围与需求映射

输入为 2026-10-27《毕业设计 教育 IDE 与 Agent 系统 规划方案 AI 版》。用户明确要求先完成 IDE，因此本阶段实现桌面 M02/M03/M04；本地公开样例和事件是桌面扩展能力，不宣称已经实现 M01/M05/M06/M07/M08/M10/M11/M12 或教师 Web 端。

```text
React IDE（sandbox renderer，无 Node）
  ├─ Monaco：编辑/语义补全与片段/查找替换/Diff
  ├─ 界面缩放/独立字号/样例输入与输出
  ├─ 编译结果表：文件/行/列/类型/信息 + 只读编译日志
  └─ window.desktop（受限 preload，contextIsolation）
            │ IPC：校验发送窗口和主 frame
Electron Main
  ├─ 原生目录选择/信任确认/回收站/菜单
  ├─ Workspace：限定根目录、UTF-8、冲突检测、原子替换、快照
  ├─ Store：偏好、信任、最近工程、本地学习元数据
  ├─ ClangdService → 本地 clangd：受限 JSON-RPC，C/C++ 补全
  └─ RunnerHost → 独立进程 Runner：spawn GCC/G++ → 临时二进制 → Windows 原生运行器 → 用户信任的本地程序
```

`electron/core` 不依赖 Electron GUI，可直接用真实文件系统和编译器测试。`shared` 定义 DTO 与三个示例。`src` 负责视图状态，不直接调用 Node 或 shell。构建输出为 `dist` 和 `dist-electron`，由 electron-builder 打包为 Windows NSIS 安装程序。

## 文件与权限

打开工程必须经过原生目录对话框或已授权的最近工程列表。Renderer 只传递相对路径。Workspace 拒绝 `..`、绝对路径、NTFS ADS、Windows 保留设备名、受保护目录及符号链接/junction；读写前解析真实路径并限制在根目录。拒绝二进制、非 UTF-8 与超大文件。删除通过回收站并显示原生确认。

保存使用 SHA-256 的读取版本做乐观并发检测，在写入临时文件后再次检查磁盘版本，再 rename 替换原文件。快照记录保存前后的实际内容，每个路径保留 30 份。渲染端串行保存，避免自动保存与手动保存竞争。仍属于单用户桌面应用，不能作为阻挡拥有同用户权限、恶意并发修改文件系统的攻击者的安全边界。

## 编译与运行

编译器从 PATH 或用户选择的绝对路径探测，使用 `spawn(..., { shell: false })` 和独立参数，避免把文件名拼入 shell。临时产物在 userData/builds 中，任务结束清理。运行时 PATH 添加编译器目录以寻找 MinGW 运行库。

默认编译限时 30 秒，启动等待 45 秒。普通 F5 运行通过自研的 native/console-runner.c 打开独立 Windows 控制台（AllocConsole、CONIN$/CONOUT$、CreateProcessW），不限制等待输入时间。结束后先向 IDE 报告真实退出码，再保留窗口等待按键关闭；帮助进程与执行 Worker 的生命周期分离。关闭控制台用 Job Object 清理程序后代，IDE 主动停止也会终止执行进程树。

样例面板右侧“编译运行”使用受控管道，默认 10 秒（设置 1—60 秒），输出总量最多 1 MiB；空输入也发送 EOF，stdout/stderr 分别显示在专用输出区域，可选比较预期答案。它与 F5 人工输入分开，F5 不会注入练习的预置样例，也不会覆盖上次样例输出。普通程序的输出显示在其独立控制台。诊断优先 UTF-8，对中文 Windows 旧 MinGW 输出回退 GB18030；没有行号的驱动/链接器错误也作为诊断显示。

## 显示与语义补全

窗口支持调整大小，最小 900×600；Electron webContents zoomFactor 实现 75%—150% 整体缩放。界面字号和 Monaco 字号独立保存，Diff 与样例输入/输出跟随代码字号；较窄窗口收起学习侧栏，保留编辑与编译操作。

内置官方 LLVM clangd 23.1.0（Apache-2.0 WITH LLVM-exception）。固定下载 URL 与 SHA-256 保存在 scripts/fetch-clangd.ps1；安装包包含程序、内建头文件与许可，不包含 GCC 编译器。Monaco 注册 C/C++ CompletionItemProvider，通过受限 preload 发送授权相对路径、当前内容和 UTF-16 位置；主进程使用 Content-Length JSON-RPC 帧与 clangd 通信。

服务按工程启动，使用 IDE 已选 GCC/G++、语言标准与工程 include 路径生成 compilationDatabaseChanges。仅允许所检测的驱动参与系统头文件查询，禁用工程 clangd 配置与后台索引；未保存的变更通过 didChange 同步。请求最多返回 150 个补全项，处理取消、版本变化、超时、进程异常与模块关闭。关闭应用、切换工程或更改补全设置时结束服务。此阶段只接入补全；编译诊断仍来自实际 GCC/G++，不宣称实现全部 LSP 功能。

官方资料：https://clangd.llvm.org/installation 、https://clangd.llvm.org/extensions 、https://github.com/clangd/clangd/releases/tag/23.1.0 。

本地执行需要明确工程信任。其权限与用户相同，没有 CPU 配额、内存/磁盘/网络沙箱保证。未来在线判题需接入独立 Judge0 服务，对不可信代码执行资源隔离；本阶段没有将本地 Runner 冒充隔离判题器。

## 桌面安全

`contextIsolation=true`、`nodeIntegration=false`、`sandbox=true`、`webSecurity=true`。preload 仅暴露命名方法，不开放任意 IPC/channel 或 shell。IPC 检查 sender 与主 frame URL；阻止新窗口、导航、webview、权限申请。生产只加载打包 HTML；CSP 禁止外部脚本和网络服务。开发 URL 仅允许未打包模式的固定 loopback 地址。

## 教学 AI

v0.2.0 在桌面侧栏加入教学问答。Electron 主进程通过 Pi AI 和 Pi Agent Core 读取流式 Chat Completions 响应，preload 仅传递配置状态、提问、取消和响应事件。API Key 由 Windows 加密存储。代码与选区按用户选择发送，最近编译诊断来自本机 Runner，已编辑的代码会使旧运行证据失效。

教学提示由用户选择引导提问、概念提示或局部线索。修改建议工具只返回可唯一定位的替换文本；Monaco 用只读对比展示建议，确认应用前再检查编辑器与磁盘版本。当前是本地桌面教学交互，独立教师端与自适应教学评估仍是后续模块。

## 后续接入点

将本地事件模型扩展为带 `request_id/source_code_hash/problem_id/policy_version` 的服务 DTO。在线提交走认证业务 API，由后端调度 Judge0；Agent 只依据当前有效提交证据产生建议，修改代码仍需用户确认。教师端、数据库迁移和模型服务独立开发。本阶段没有数据库，所以没有虚构迁移或表结构落地情况。

参考实现约束核验：Electron 官方 Security 文档（https://www.electronjs.org/docs/latest/tutorial/security）、Monaco 包内 API 定义、Windows AllocConsole / CreateProcessW 官方文档（https://learn.microsoft.com/en-us/windows/console/allocconsole）、electron-builder NSIS（https://www.electron.build/nsis/）。
