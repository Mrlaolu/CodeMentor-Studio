# 教学 AI 的 C11 沙盒

普通提问和 `/报错` 始终提供 C11 沙盒。附上单个 C 文件，或让 AI 写一个小程序验证猜想。模型调用工具时才启动虚拟机。模型服务需要支持工具调用。选区讲解和 `/修改` 保持原有流程。

- “请用 GCC 编译这份附件，解释第一条错误。”
- “请原样运行当前附件，输入 12 30，核对输出是不是 42。”
- “用 GDB 调试原附件，输入 42，告诉我崩溃信号、源码行和局部变量。”
- “用 GDB 在第 8 行打断点，检查第一次停下时 n 的值。”

勾选后，模型可以决定是否调用工具。展开回复旁的记录能核对输入、输出及实际使用的代码。显示“使用本轮代码附件”时运行的是已发送的完整源码快照。显示“测试代码”时，请核对模型提供的程序与原文件的差异。没有执行记录时，不能把回答当作实测证据。停止生成会取消正在进行的沙盒检查。

## 执行边界

[Pi Agent](../electron/core/tutor.mts) 只获得一个 `c11_sandbox` 工具。它能传入操作、C 源码、标准输入和一个断点行号。IDE 不向模型开放终端、编译参数、GDB 命令、任意文件路径或 OJ 提交。每轮最多执行两次，工具结果会送到配置的模型服务供它解读，可能增加请求次数和费用。完成的记录随对话保存在本地，后续历史回放使用答复正文，不重放工具。

[宿主调度器](../electron/core/sandbox.ts) 为每次调用启动单独的 Node 模式子进程。子进程只继承必要的启动变量。[v86 工作进程](../electron/core/sandbox-worker.mts) 将源码和输入作为数据追加到内存镜像，启动全新的 32 位 Alpine Linux，未连接网络转发、共享目录、宿主磁盘或剪贴板。Linux 以普通用户运行[固定检查脚本](../scripts/sandbox/check)。结束后销毁整个虚拟机，镜像缺失或启动失败时不调用宿主机编译器。该隔离依赖 v86、WebAssembly 和 Electron 的实现，未做独立安全审计。

| 项目 | 限制 |
|---|---|
| 编译 | GCC 14.2，单文件 `main.c`，`-std=c11 -pedantic-errors -O0 -g -Wall -Wextra -static -fno-pie -no-pie -lm` |
| 调试 | GDB 15.2 批处理，运行至崩溃、退出或首个指定断点。最多返回 8 层调用栈和当前帧局部变量 |
| 内存限制 | 虚拟机总内存为 512 MiB；编译器或学生程序的单个进程最多使用 128 MiB 虚拟地址空间，避免耗尽沙盒资源。宿主进程还要承担模拟器和镜像开销 |
| 数据 | 源码最多 24,000 个 JS 字符，标准输入和串口输出各限 8 KiB |
| 时间 | 虚拟机内 GCC 最多 12 秒，普通程序 4 秒，GDB 35 秒。宿主机含启动总时限为编译或运行 35 秒、调试 65 秒 |

GDB 退出码表示调试命令的状态，程序是否崩溃要看信号和调用栈。模拟器冷启动较慢，运行耗时不能用于推断 OJ 是否超时。Linux x86 的指针宽度、库函数、文件系统和 Windows 本机或校内服务器可能不同。编辑器 F5、Ctrl+F5 和样例测试仍使用本机工具链，拥有当前用户权限。

## 本地构建

使用 Python 3、curl 和 Node.js 24，从仓库根目录执行以下命令。

```powershell
npm ci
npm run setup:sandbox
npm run build
npm run test:sandbox
npm run test:e2e -- tests/e2e/sandbox.spec.ts
```

构建脚本按 [SHA-256 清单](../scripts/sandbox.lock.json) 获取固定版本的固件和 Alpine 软件包，缓存到 `vendor/sandbox-cache`，生成 `vendor/sandbox`。调整来宾检查脚本后重新执行 `npm run setup:sandbox`。开发环境读取该目录，打包版读取 `resources/sandbox`，运行时无需下载或安装 Docker、WSL。上游滚动更新可能移除旧包，应保留可校验的缓存。对外发布前需整理固件、内核与各个软件包的许可和对应源码，见[组件记录](licenses/sandbox-packages.txt)。

上游资料包括 [Pi 隔离部署说明](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/containerization.md)、[Gondolin 平台要求](https://github.com/earendil-works/gondolin/blob/main/docs/install.md) 和 [v86](https://github.com/copy/v86)。
