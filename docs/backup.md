# 交付备份与恢复

[首页](../README.md) · [构建与打包](development.md) · [学习数据](learning-sync.md)

## 源码和安装包

[备份脚本](../scripts/backup.mjs)以当前 Git HEAD 和 [package.json](../package.json) 中的版本为准。它只备份本地内容，不执行远程推送。先检查 `git status --short`，确认应交付的改动已经提交，并将研究数据、密钥和个人文件留在仓库之外。工作区有未提交或未跟踪文件时脚本会停止。

在干净的 Windows 工作区执行以下命令。备份目标必须是仓库外尚不存在的目录。没有指定路径时，默认使用上级目录下按版本与日期命名的文件夹。

```powershell
npm run package
node scripts/verify-package.mjs
npm run backup -- ../CodeMentor-backup-01
```

| 产物 | 如何验证 |
| --- | --- |
| `codementor-studio.bundle` | 包含本地 Git 引用。脚本执行 bundle 校验并克隆到 `restore-check` |
| `source.zip` | 当前提交的源码快照，适合只读查看 |
| `CodeMentor-Studio-<版本>-Setup.exe` | 从打包输出目录复制。打包和校验应使用同一份源码 |
| `backup-manifest.json`、`SHA256SUMS.txt` | 记录提交、分支、大小、SHA-256 和恢复检查结果。清单含本地路径，公开前复核 |

## 从独立备份恢复

在备份目录执行。先核对三份交付文件的 SHA-256，再将仓库克隆到新位置，确认 HEAD 与清单一致。

```powershell
$manifest = Get-Content -LiteralPath ./backup-manifest.json -Raw | ConvertFrom-Json
foreach ($file in $manifest.files) {
    if ((Get-FileHash -LiteralPath $file.name -Algorithm SHA256).Hash -ne $file.sha256) {
        throw "校验失败 $($file.name)"
    }
}
git clone ./codementor-studio.bundle ../CodeMentor-restored
git -C ../CodeMentor-restored fsck --full
if ((git -C ../CodeMentor-restored rev-parse HEAD) -ne $manifest.commit) { throw '恢复版本不一致' }
```

恢复后在新仓库按[开发指南](development.md)安装依赖和构建。仅使用桌面程序可直接运行已校验的安装包，另行配置 GCC、G++、GDB 和模型服务。

## 个人资料和数据库需要单独备份

- 用户工程位于自己选择的文件夹。先保存并关闭 IDE，再单独备份工程及 Electron 的 `userData`。通过 `--user-data-dir` 指定过配置目录时以该目录为准。
- `settings.json` 含信任记录。迁移后需核对信任路径。代码历史、AI 对话、学习日志和队列可能含个人信息。模型密钥依赖 Windows 加密环境，换机时准备重新配置。
- 服务端数据库以 `CODEMENTOR_LEARNING_DB` 指向的文件为准。运行中请用 SQLite 一致性备份工具。离线复制前停止写入进程并关闭连接，保留同一时点的数据库和仍存在的 WAL 等关联文件。恢复到独立路径后，先检查完整性与记录数，再切换服务。
- 训练导出省略账号、编辑和检查记录，无法恢复完整数据库。个人数据备份与公开源码分开保存。
