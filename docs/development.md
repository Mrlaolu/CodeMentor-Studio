# 开发、验证与打包

[返回项目首页](../README.md) · [架构](architecture.md) · [接口](api-spec.md) · [交付备份](backup.md)

## 环境与首次启动

使用 Windows 10/11 x64、Node.js 24 和 npm。将 MinGW-w64 的 `gcc.exe`、`g++.exe`、`gdb.exe` 加入 PATH。构建原生控制台需要 GCC，设置中的编译器选择只影响 IDE 内的编译。以下 PowerShell 命令均在仓库根目录执行。

```powershell
npm ci
npm run setup:clangd
npm run setup:sandbox
npm run build
npm start
```

沙盒构建脚本需要 Python 3 和 curl，详见[镜像构建和测试](c11-sandbox.md)。首次下载脚本会校验固定版本 clangd 的 SHA-256。开发时可运行 `npm run dev`，Vite 监听 `127.0.0.1:5173`，主进程改动需要重启。若 Electron 被当作 Node 进程启动，检查当前终端是否设置了 `ELECTRON_RUN_AS_NODE`。

## 选择检查范围

| 改动 | 命令 | 关注点 |
| --- | --- | --- |
| 类型、IPC、跨端数据 | `npm run typecheck` | React、主进程、共享类型与测试 |
| 工作区、模型编排、学习数据 | `npx --no-install tsx --test tests/core.test.ts tests/learning.test.ts` | 临时目录、模拟模型、回环 HTTP、SQLite、训练脚本 |
| 运行器、补全与核心模块 | `npm test` | 先构建控制台和 Electron TS，再运行核心、GCC、GDB、clangd 与学习测试 |
| 桌面交互 | `npm run build` 后 `npm run test:e2e` | Playwright 驱动 Electron，默认使用刚编译的源码构建 |
| 完整回归 | `npm run check` | 顺序执行类型检查、基础测试、生产构建、桌面端到端测试 |

测试需要可交互的 Windows 桌面。构建和测试共用 `native/bin`、`dist-electron`，请顺序执行。E2E 结果写入 `artifacts/e2e-results.json`，失败时保留截图和跟踪文件。若设置过 `CODEMENTOR_TEST_EXECUTABLE`，先检查其是否指向旧安装包。

学情链路用独立临时配置目录、本地 OJ 和模型替身、真实 HTTP 接收服务与临时 SQLite 验证。重点检查断网、重启、切换账号、重复投递和敏感字段。测试不需要真实学号或远程模型密钥。服务部署后的验收另见[同步指南](learning-sync.md)。

## Windows 发布

```powershell
npm run package
node scripts/verify-package.mjs
npm run test:package
```

版本及输出目录见 [package.json](../package.json)。v0.3.9 的安装程序是 `release/v0.3.9/CodeMentor-Studio-0.3.9-Setup.exe`，免安装程序是 `release/v0.3.9/win-unpacked/CodeMentor Studio.exe`。修改依赖后运行 `npm run licenses` 并复核声明。打包脚本不会部署采集服务。

## 历史证据

[早期桌面测试](test-report.md) · [v0.1.1](test-report-v0.1.1.md) · [v0.1.2](test-report-v0.1.2.md) · [阶段成果](project-progress.md)

历史报告中的测试数量、安装路径和截图仅对应报告所列版本。当前回归请记录实际运行的代码版本、执行命令和结果。
