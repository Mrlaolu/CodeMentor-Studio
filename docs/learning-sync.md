# OJ 行为同步、部署与验收

[首页](../README.md) · [接口字段与响应码](api-spec.md) · [指标与训练](learning-behavior.md) · [数据备份](backup.md)

## 登录与行为辅导如何组合

| 场景 | 本地行为样本 | 新记录上传 | 给模型添加新的行为摘要 |
| --- | --- | --- | --- |
| 未登录，行为辅导关闭 | 否 | 否 | 否 |
| 未登录，行为辅导开启 | 是 | 否 | 是 |
| OJ 已登录，行为辅导关闭 | 是 | 是 | 否 |
| OJ 已登录，行为辅导开启 | 是 | 是 | 是 |

普通工程和运行事件仍会记录到本机。AI 提问默认附带代码，是否发送代码及 OJ 题面由对应附件控制。上表仅描述行为统计。未登录时的本地日志不会在登录后补传。

客户端从 OJ 已登录页面读取账号作为 `operatorId`。记录还包含 UTC 采集时间、版本和随机标识。登录期间的统计覆盖 IDE 内的 C/C++ 编辑和本地检查，包括普通文件。退出或检测到会话失效后，未发送的旧记录仍按原账号重试。客户端只能在 OJ 返回可识别的登录失效信息后发现过期。

| 记录 | 内容 |
| --- | --- |
| `edits` | 约每 5 秒合并编辑次数、插入量和删除量。强制结束进程可能丢失尚未落盘的一组计数 |
| `check` | 已进入编译阶段的检查类型及结束判定 |
| `sample` | 提问时的规则状态、14 项指标、最近检查判定及任务序列 ID |
| `outcome` | 成功回复后首次观察到的编辑、检查或同一对话追问 |

同步协议不发送密码、Cookie、源码、文件名、运行日志、样例内容、聊天正文或模型密钥。**OJ 账号可识别个人**，应限制数据库、备份及导出文件的访问范围。

## 存储和排障

| 位置 | 用途与保留范围 |
| --- | --- |
| Electron `userData/events.jsonl` | 本地各账号共用的事件日志，可能含工程内文件名。面板显示最近 200 条，导出全部保留的有效事件。超过约 2 MiB 后下次追加时保留末尾 1,000 行再写入 |
| `userData/learning-outbox.sqlite` | `outbox` 持久队列，收到写入确认才删除。发送前检查字段和账号，不合规记录移至 `outbox_quarantine`，不自动重发 |
| `userData/tutor-sessions` | 独立 AI 历史，可能含代码、题面、对话和曾发送的行为摘要 |
| 服务端 `learning_records` | 按账号、记录类别和记录 ID 去重。当前没有自动到期删除机制 |

“清除”清空本地事件日志并重置观察窗口，保留待传队列、隔离记录、AI 对话及服务端数据。同步状态只显示当前登录账号。看到待传时先查健康检查与代理配置。未获得确认时客户端退避重试，最长间隔 60 秒。隔离数非零时，先备份队列，再检查记录格式和客户端版本，不要直接删除数据库。

## 启动独立接收服务

服务使用 Node.js 24。以下命令在源码根目录执行。独立部署时要将编译后的 `server` 与 `shared` 完整目录一起复制，保持相对位置。请使用独立数据目录，以免重新构建时清理数据库。

```powershell
npx --no-install tsc -p tsconfig.electron.json
$env:CODEMENTOR_LEARNING_DB = 'C:/CodeMentorData/learning.sqlite'
$env:CODEMENTOR_LEARNING_PORT = '8321'
npm run learning:serve
```

不设置变量时使用进程工作目录下的 `learning-data.sqlite` 与 `127.0.0.1:8321`。启动命令以前台方式运行。需要开机恢复时应单独配置进程托管。客户端目标见 [learning-upload.ts](../shared/learning-upload.ts)。Cloudflare Tunnel 的公开主机名为 `learning.mrlaolu.dev`，源服务为 `http://127.0.0.1:8321`。模型域名 `api.mrlaolu.dev` 用于教学 AI。

## 验收与风险

1. 在收集机另开终端执行 `Invoke-RestMethod http://127.0.0.1:8321/healthz`，再检查 `Invoke-RestMethod https://learning.mrlaolu.dev/healthz`。预期服务名为 `codementor-learning`，版本为 1。若仅公网失败，检查隧道、端口与域名路由。
2. 在开发机完成构建后运行 `npm run test:e2e -- tests/e2e/learning-sync.spec.ts`。测试使用回环地址和合成账号，验证断网重启、双账号隔离、重复投递及数据库内容。
3. 部署验收还需在受控测试账号下产生编辑、检查和一次 AI 问答，回复后再编辑。核对客户端待传数、服务端同账号四类记录及配对 ID。避免公开打印账号与原始数据。

**当前接收端没有独立的身份认证。** 能访问接口的人可伪造格式正确的账号与记录。字段校验、去重、Origin 检查和 HTTPS 均不能验证学生身份。正式研究前应增加签名凭证、限流、留存与删除规则，并明确参与者告知流程。不要将当前数据直接用于评分。

## 导出训练数据

在有数据库读取权限、且已设置相同 `CODEMENTOR_LEARNING_DB` 的终端执行。输出目录必须是新目录，重复导出请换名称。服务端仅部署编译产物时，训练脚本在源码仓库运行。

```powershell
node dist-electron/server/learning.js --export ./learning-export
$files = Get-ChildItem -LiteralPath ./learning-export -Filter 'learner-*.json'
node scripts/train-learning.mjs $files.FullName
```

每个有配对样本的账号生成一份编号文件，组内未配对的样本也会保留，便于计算缺失率。导出不写入账号，仍保留样本和任务序列 ID。每次导出的编号只在该批内有效。写入完成后才发布目标目录。训练至少需要两位学习者，且总体包含先追问和先动手两类结果。
