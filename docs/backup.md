# Git 备份与恢复

用户已选择本地 Git 与独立备份，不推送远程服务。源码分支为 `codex/desktop-ide`，当前交付版本标记为 `ide-v0.2.3`；先前版本的标签和备份继续保留。

备份位于源码目录之外：`C:/Users/Mrlaolu/Documents/ChatGPT/毕业设计备份/IDE-v0.2.3-2026-11-25`。实际提交编号、文件大小和 SHA-256 以该目录的 `backup-manifest.json` 与 `SHA256SUMS.txt` 为准。

备份内容：

- `codementor-studio.bundle`：全部 Git 分支与标签，可克隆恢复。
- `source.zip`：对应提交的源码快照，含说明、测试和许可，不含 node_modules。
- `CodeMentor-Studio-0.2.3-Setup.exe`：可直接运行的 Windows 安装程序，内含 clangd、原生控制台运行器和 Pi 库。
- `restore-check/`：从 bundle 实际克隆出来的源码，经过 HEAD、干净状态和 git fsck 校验。
- `backup-manifest.json`、`SHA256SUMS.txt`：恢复和完整性校验记录。

恢复到一个新的目标文件夹：

```powershell
git clone "C:/Users/Mrlaolu/Documents/ChatGPT/毕业设计备份/IDE-v0.2.3-2026-11-25/codementor-studio.bundle" "C:/你的新目录/CodeMentor-Studio"
```

进入恢复目录后执行 `npm ci`、`npm run setup:clangd`、`npm run build`、`npm start`。clangd 下载脚本校验官方固定版本与 SHA-256。安装包本身已含 clangd，可直接离线安装。GCC/G++ 需独立安装或配置，教学 AI 的模型服务与 API Key 在软件里另行配置。

后续修改先提交，再重新备份到一个尚不存在的新目录：

```powershell
npm run backup -- "C:/你的备份目录/新的版本目录"
```

脚本拒绝工作区有未提交修改或将备份放回源码目录；不覆盖已有备份。Git bundle 备份版本历史，编译器、node_modules 和用户个人练习不在源码备份范围内。
