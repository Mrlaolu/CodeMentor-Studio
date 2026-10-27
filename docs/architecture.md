# IDE 第一阶段架构

## 范围与需求映射

输入为 2026-10-27《毕业设计 教育 IDE 与 Agent 系统 规划方案 AI 版》。用户明确要求先完成 IDE，因此本阶段实现桌面 M02/M03/M04；本地公开样例和事件是桌面扩展能力，不宣称已经实现 M01/M05/M06/M07/M08/M10/M11/M12 或教师 Web 端。

```text
React IDE（sandbox renderer，无 Node）
  ├─ Monaco：编辑/基础补全/查找替换/Diff
  ├─ xterm：真实进程输出与逐行输入
  └─ window.desktop（受限 preload，contextIsolation）
            │ IPC：校验发送窗口和主 frame
Electron Main
  ├─ 原生目录选择/信任确认/回收站/菜单
  ├─ Workspace：限定根目录、UTF-8、冲突检测、原子替换、快照
  ├─ Store：偏好、信任、最近工程、本地学习元数据
  └─ RunnerHost → 独立进程 Runner：spawn GCC/G++ → 临时二进制 → 用户信任的本地程序
```

`electron/core` 不依赖 Electron GUI，可直接用真实文件系统和编译器测试。`shared` 定义 DTO 与三个示例。`src` 负责视图状态，不直接调用 Node 或 shell。构建输出为 `dist` 和 `dist-electron`，由 electron-builder 打包为 Windows NSIS 安装程序。

## 文件与权限

打开工程必须经过原生目录对话框或已授权的最近工程列表。Renderer 只传递相对路径。Workspace 拒绝 `..`、绝对路径、NTFS ADS、Windows 保留设备名、受保护目录及符号链接/junction；读写前解析真实路径并限制在根目录。拒绝二进制、非 UTF-8 与超大文件。删除通过回收站并显示原生确认。

保存使用 SHA-256 的读取版本做乐观并发检测，在写入临时文件后再次检查磁盘版本，再 rename 替换原文件。快照记录保存前后的实际内容，每个路径保留 30 份。渲染端串行保存，避免自动保存与手动保存竞争。仍属于单用户桌面应用，不能作为阻挡拥有同用户权限、恶意并发修改文件系统的攻击者的安全边界。

## 编译与运行

编译器从 PATH 或用户选择的绝对路径探测，使用 `spawn(..., { shell: false })` 和独立参数，避免把文件名拼入 shell。临时产物在 userData/builds 中，任务结束清理。运行时 PATH 添加编译器目录以寻找 MinGW 运行库。

默认编译限时 30 秒，程序就绪后的运行时限为 10 秒（设置 1—60 秒），启动等待另设 45 秒上限。输出总量最多 1 MiB，同一窗口一次一个任务。独立执行进程使 Windows CreateProcess 的启动等待不会阻塞桌面主进程，父进程另设看门狗，可在启动阶段停止整个进程树。Windows 用 taskkill /PID /T /F 终止活动进程树。终端是 line-oriented pipes，不是系统 shell，不支持 TTY 应用。诊断优先 UTF-8 解码，对中文 Windows 旧版 MinGW 的非 UTF-8 诊断回退 GB18030。

本地执行需要明确工程信任。其权限与用户相同，没有 CPU 配额、内存/磁盘/网络沙箱保证。未来在线判题需接入独立 Judge0 服务，对不可信代码执行资源隔离；本阶段没有将本地 Runner 冒充隔离判题器。

## 桌面安全

`contextIsolation=true`、`nodeIntegration=false`、`sandbox=true`、`webSecurity=true`。preload 仅暴露命名方法，不开放任意 IPC/channel 或 shell。IPC 检查 sender 与主 frame URL；阻止新窗口、导航、webview、权限申请。生产只加载打包 HTML；CSP 禁止外部脚本和网络服务。开发 URL 仅允许未打包模式的固定 loopback 地址。

## 后续接入点

将本地事件模型扩展为带 `request_id/source_code_hash/problem_id/policy_version` 的服务 DTO。在线提交走认证业务 API，由后端调度 Judge0；Agent 只依据当前有效提交证据产生建议，修改代码仍需用户确认。教师端、数据库迁移和模型服务独立开发。本阶段没有数据库，所以没有虚构迁移或表结构落地情况。

参考实现约束核验：Electron 官方 Security 文档（https://www.electronjs.org/docs/latest/tutorial/security）、Monaco 包内 API 定义、xterm 官方 API（https://xtermjs.org/docs/api/terminal/classes/terminal/）、electron-builder NSIS（https://www.electron.build/nsis/）。
