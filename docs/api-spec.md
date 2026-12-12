# 桌面 IPC 与学习服务接口

[架构](architecture.md) · [部署与验收](learning-sync.md)

## 桌面调用

入口为 `window.desktop`。参数与返回类型以 [DesktopAPI](../shared/types.ts) 和 [OjAPI](../shared/oj.ts) 为准，通道映射见 [preload](../electron/preload.ts)，处理逻辑见 [main](../electron/main.ts)。请求响应式方法返回 `Promise<Result<T>>`。成功读取 `value`，失败显示 `error`。事件订阅返回取消订阅函数。

| 模块 | 方法 | 约束与结果 |
| --- | --- | --- |
| 应用 | `bootstrap`、`settings`、`openMenu`、`quit`、`onCommand` | 版本、偏好、原生菜单和快捷键命令 |
| 工程 | `openWorkspace`、`openOjWorkspace`、`tree` | 打开已授权工程或 OJ 练习目录，返回有界目录树 |
| 文件 | `readFile`、`saveFile`、`createEntry`、`renameEntry`、`copyEntry`、`trashEntry`、`history` | 工程内相对路径。保存需提供预期哈希。删除需确认 |
| 语言服务 | `completion`、`liveDiagnostics`、`completionStatus`、`browseClangd` | 编辑缓冲区、补全、诊断和服务状态 |
| 工具链 | `compiler`、`browseCompiler`、`debuggerInfo`、`browseDebugger` | 自动检测或手动选择 GCC、G++、GDB |
| 运行 | `run`、`stdin`、`stop`、`locateCrash`、`onRun` | 同时一个任务。使用 `run:event` 中的 `done` 判断最终结果 |
| 教学 AI | `tutorConfig`、`tutorAsk`、`tutorCancel`、`onTutor` | 按请求 ID 关联 `tutor:event`，配置读取仅返回是否已有密钥 |
| AI 历史 | `tutorHistory`、`tutorOpen`、`tutorArchive`、`tutorArchiveOpen`、`tutorClear` | 区分当前上下文与可访问的历史索引 |
| 校内 OJ | `oj.account/login/logout`、`oj.problems/contests/contest/problem/image` | 登录后以 OJ 个人页返回的账号为准 |
| 判题 | `oj.prepare/submit/submissions/follow/details` | 准备表单、确认后提交、跟踪判题、查询个人详情 |
| 本地事件 | `events`、`exportEvents`、`clearEvents`、`onLearningRecord` | 列表最近 200 条，导出当前保留的全部有效事件，变更后通知重新读取 |
| 同步状态 | `learningSyncStatus` | 返回队列可用性、登录状态、当前账号待传数、重试状态、可选隔离数 |
| 单向通知 | `setDirty`、`recordEdit` | 未保存标记、工程与文件定位、插入和删除数量，无返回值 |

`run` 的 `action` 为 `build`、`run`、`test` 或 `debug`，`mode` 为 `file` 或 `project`。控制台交互与管道采集分别使用 `console` 和 `capture`。最终事件可含编译诊断、判定、退出码、耗时及 `runtimeFailure`。

## 学习记录 HTTP v1

服务只提供健康检查与批量写入。字段定义和运行时校验见 [learning-upload.ts](../shared/learning-upload.ts)，指标见 [learning.ts](../shared/learning.ts)。

- `GET /healthz` 返回 200 和 `{"service":"codementor-learning","version":1}`。此请求不验证落库。
- `POST /v1/learning/batches` 接受 `Content-Type: application/json`，不接受带 Origin 的网页请求。每批 1 至 30 条，正文最多 64 KiB。以下是合成数据示例。

```json
{
  "version": 1,
  "records": [{
    "operatorId": "demo-A",
    "capturedAt": "2026-12-12T01:00:00.000Z",
    "record": {
      "version": 1,
      "kind": "edits",
      "eventId": "fbd8fdf1-6021-4e7b-ab9b-b7828f218ccd",
      "edits": 2,
      "inserted": 6,
      "deleted": 1
    }
  }]
}
```

账号为去除首尾空白后长度 1 至 80 的字符串，不允许控制字符。时间使用 UTC ISO 字符串，带三位毫秒。每层对象均限制字段，任一记录无效则整批拒绝。`edits` 和 `check` 使用 `eventId`，`sample` 和 `outcome` 使用 `sampleId`。两类 ID 均为小写 UUID v4。

| 返回 | 含义与客户端行为 |
| --- | --- |
| 204 且含 `X-CodeMentor-Learning: 1` | 事务提交成功，删除本批队列项。重复键按首次写入保留 |
| 400 | JSON 或字段校验失败 |
| 404 | 方法或路径未匹配 |
| 413 / 415 | 超过字节限制 / 媒体类型或 Origin 不符合要求 |
| 503 | 处理或写入失败，可稍后重试 |

唯一键是 `(operator_id, kind, record_id)`。仅收到 HTTP 成功状态但没有确认头，客户端也会保留并重试。Origin 过滤无法证明账号归属，服务端当前信任客户端报告的账号。
