# 桌面架构与数据流

[首页](../README.md) · [接口契约](api-spec.md) · [行为指标](learning-behavior.md) · [服务部署](learning-sync.md)

## 模块与边界

```text
React + Monaco
    │  window.desktop
    ▼
Electron preload ── IPC ──► 主进程
                           ├─ Workspace / Store ──► 工程、快照、设置、事件日志
                           ├─ ClangdService ──────► clangd
                           ├─ RunnerHost ─────────► Runner worker ─► GCC/G++、GDB、控制台
                           ├─ OjService ──────────► 校内 OJ
                           ├─ Tutor / TutorSessions ─► Pi、模型服务、本地对话
                           └─ LearningSession ────► TaskActivity / LearningSync
                                                        │ 本地 SQLite 队列
                                                        ▼
                                              HTTP 接收服务 ─► SQLite ─► 离线训练
```

| 修改目标 | 代码入口 | 职责 |
| --- | --- | --- |
| 工作台、编辑与侧栏 | [App](../src/App.tsx)、[Editor](../src/Editor.tsx)、[学习记录面板](../src/LearningPanel.tsx) | 布局、编辑器生命周期、事件列表与同步状态 |
| 桌面能力 | [preload](../electron/preload.ts)、[主进程](../electron/main.ts) | 暴露命名方法、校验调用方、原生对话框、组装服务 |
| 文件与偏好 | [Workspace](../electron/core/workspace.ts)、[Store](../electron/core/store.ts) | 路径约束、版本冲突、快照、设置和事件队列 |
| 编译与运行 | [RunnerHost](../electron/core/runner-host.ts)、[Runner](../electron/core/runner.ts)、[控制台](../native/console-runner.c) | 独立工作进程、诊断、任务终止、交互输入与结果回传 |
| 在线练习 | [OJ 面板](../src/OjPanel.tsx)、[OjService](../electron/core/oj.ts) | 校内网页会话、解析、题库与竞赛映射、提交、判题跟踪 |
| 教学对话 | [TutorPanel](../src/TutorPanel.tsx)、[Tutor](../electron/core/tutor.mts)、[TutorSessions](../electron/core/tutor-sessions.mts) | 附件、证据、流式生成、历史与分支 |
| 统计与同步 | [LearningSession](../electron/core/learning-session.ts)、[TaskActivity](../electron/core/learning.ts)、[LearningSync](../electron/core/learning-sync.ts) | 账号与任务生命周期、指标计算、本地持久队列与重试 |
| 服务端与训练 | [接收服务](../server/learning.ts)、[训练导出](../server/learning-export.ts)、[离线分类器](../scripts/train-learning.mjs) | 事务写入、分账号导出、按学习者留出评估 |

## 从保存到崩溃定位

渲染进程启用上下文隔离和沙箱，关闭 Node 集成。主进程核验 IPC 发送窗口与主框架。工程通过目录选择或最近工程打开，文件操作使用工程内相对路径。Workspace 检查真实路径、符号链接、设备名和目录边界。文件树最多 3,000 项，深度限制 12，单次编译最多 100 个源文件。

保存时比对读取时的 SHA-256 与磁盘版本，通过临时文件替换并保留历史。设置、信任列表串行写入，替换成功后再更新内存。clangd 使用编辑器缓冲区提供补全和实时诊断，编译器读取磁盘文件。

首次执行前需要信任工程。RunnerHost 启动独立进程，编译器通过参数数组调用。样例测试使用管道，输入后发送 EOF，默认时限 10 秒，可设为 1 至 60 秒，输出上限 1 MiB。普通运行与 GDB 调试使用独立控制台。GDB 通过 CDT 适配器取得信号和调用栈。定位崩溃时检查工程内栈帧和源码版本，避免把旧异常标在已修改的代码上。进程隔离便于停止和清理任务，本地程序仍以用户权限执行。

## 从题面到教学回复

OjService 在主进程维护 Cookie。竞赛题位用于访问竞赛，题库 ID 用于命名文件和关联任务。AI 请求按用户选择附带题面、样例、本人判题结果或本地运行证据。API Key 由 [TutorConfigStore](../electron/core/tutor-config.ts) 通过 Electron safeStorage 保存，切换服务地址时不沿用原密钥。

Pi 对话按工程和 OJ 上下文组织。近期历史回放会保留原始提问内容。普通追问可引用仍在上下文中的相同文件快照。编辑旧问题会分支。修改建议必须能定位到唯一的替换位置，用户查看 Monaco 差异并确认后才能应用。

## 从用户操作到样本

1. LearningSession 接收编辑计数、检查阶段、提问和回复事件。任务键来自当前工程文件或 OJ 题库 ID。检测到账号切换或登录失效时，先按原账号保存编辑计数，再清空任务和未完成的检查。迟到的回复不能写入新任务。
2. TaskActivity 在提问前生成指标。成功回复后的首个同任务动作提供监督标签。模型是否收到新的统计摘要由“启用行为辅导”控制。
3. Store 维护本机事件日志。登录期间，LearningSync 另将白名单数据排队，发送前再次验证。接收端用事务和唯一键处理重试。训练导出按账号分组，仅保留含有效配对的组。

本地日志、AI 对话、待传队列和服务端记录有各自的保留范围。详见[数据与同步](learning-sync.md)。教师管理端、独立账号签发服务及线上预测模型尚未实现。
