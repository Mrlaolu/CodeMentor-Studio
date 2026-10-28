# 桌面 IPC 契约 v0.1.2

类型源为 `shared/types.ts`，具体绑定为 `electron/preload.ts` 与 `electron/main.ts`。所有 invoke 返回 `{ok:true,value:T}` 或 `{ok:false,error:string}`，界面统一显示错误。路径是已打开工程内的相对路径，不接受任意绝对路径。

| preload 方法 | IPC | 作用 |
|---|---|---|
| bootstrap | app:bootstrap | 版本与偏好 |
| openWorkspace(recent?) | workspace:open | 原生目录授权/已授权最近工程 |
| createProject(exampleId) | workspace:create | 在选择的父目录新建独立示例工程 |
| tree | workspace:tree | 有界目录树 |
| readFile(path) | file:read | UTF-8 文本、SHA-256 |
| saveFile(path,content,expectedHash) | file:save | 并发校验、快照、原子保存 |
| createEntry(path,directory) | file:create | 排他创建 |
| renameEntry(path,target) | file:rename | 非覆盖重命名 |
| trashEntry(path) | file:trash | 确认后回收站删除 |
| history(path) | file:history | 最近 30 个实际保存版本 |
| settings(value?) | settings | 读取/白名单验证更新偏好 |
| compiler | compiler:detect | GCC/G++ 路径与版本 |
| browseCompiler(kind) | compiler:browse | 原生选择编译器 |
| completion(request) | completion:request | 授权工程内 C/C++ 文件的语义补全 |
| completionStatus | completion:status | clangd 路径与真实服务状态 |
| browseClangd | completion:browse | 原生选择 clangd.exe 并重启服务 |
| run(request) | run:start | 当前文件/整个工程，build/run/test |
| stdin(text,end?) | run:stdin | 逐行输入或 EOF |
| stop | run:stop | 停止活动任务与进程树 |
| events / exportEvents / clearEvents | events:* | 本地事件查询/原生另存/清除 |
| quit | app:quit | 已保存后的正常退出 |

`RunRequest`：`{file, mode:'file'|'project', action:'build'|'run'|'test', stdin, expected?, execution?:'console'|'capture', closeInput?:boolean}`。界面 F5 固定使用 console，忽略样例 stdin 并弹出独立控制台。样例面板按钮使用 capture、closeInput=true，即使空输入也发送 EOF；仅勾选比较时使用 test。输入和预期输出各最多 64 KiB。未指定 execution 的内部运行接口保留 capture 兼容性。

显示偏好：`uiZoom` 为 75—150 整数百分比，主进程应用到 Electron zoomFactor；`uiFontSize` 为 11—18；`fontSize` 为 11—32。`completionEnabled` 为布尔值，`clangdPath` 为空时使用内置模块。更改标准、编译器路径或补全配置会重启 clangd。

`CompletionRequest`：`{file,content,line,column}`，位置从 1 开始，列按 UTF-16 计数；内容最多 2 MiB。返回条目包含 label、insertText、kind、snippet、detail、range 和 sortText。主进程仅代理固定的 LSP 补全流程，不接受任意命令或 LSP 方法。禁用时返回空列表，异常以标准 Result 错误返回，基础代码片段仍可使用。

事件 `run:event`：`phase`（compiling/starting/running）、`console`（consolePid/consoleTitle）、`output`（stdout/stderr/system）、`done`（verdict、exitCode、durationMs、diagnostics）。用时包含编译。`app:command` 将原生菜单命令交给 Renderer。`editor:dirty` 用于关闭窗口时保护未保存修改。

`Diagnostic`：`{file,line,column,severity,message}`。没有源位置的链接器/驱动错误仍显示在结果表，使用空文件名和 0 行/列，在界面显示为“—”；原始信息保存在只读日志，不伪造定位。`test` 的 verdict 只针对用户提供的公开样例，允许 passed/wrong-answer，不能当作在线隐藏测试成绩。

当前无 HTTP API、登录令牌、远程模型调用、Judge0 管理密钥或数据库迁移。后续共享业务 API 按原始方案另外实现。
