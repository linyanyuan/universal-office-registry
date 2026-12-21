# Universal Office 官方插件市场源 (`universal-office-registry`)

Universal Office 客户端默认拉取本仓库生成的静态索引：

```text
https://raw.githubusercontent.com/linyanyuan/universal-office-registry/main/dist/registry.json
```

## 首次推送到 GitHub 仓库（维护者）

如果你在主项目仓库的 `registry/` 目录看到了本模板，按以下命令即可一次性发布到你的 GitHub 仓库：

```bash
cd registry
git init -b main
git add .
git commit -m "feat: initialize universal-office plugin registry with Pomodoro plugin"
git remote add origin https://github.com/linyanyuan/universal-office-registry.git
git push -u origin main
```

推送完成后，打开 Universal Office 客户端的「插件中心 → 探索市场 → 刷新」，即可直接拉取并一键下载安装「番茄专注钟」真实 `.uop` 插件！

## 社区开发者投稿上架流程

1. 在 Universal Office 客户端「插件中心 → 开发者中心」下载独立模板 `.zip` 或使用 AI 提示词生成器开发插件。
2. 本地执行 `npm run pack` 生成 `<pluginId>-<version>.uop` 并记录 SHA-256 校验值。
3. 将 `.uop` 上传至你的 GitHub Release 获取公开下载链接。
4. Fork 本仓库，在 `plugins/` 目录下新增 `<pluginId>.json`（参考 `plugins/com.uoffice.pomodoro.json`）并提交 PR。
5. GitHub Actions 会自动下载 `.uop` 验证 SHA-256 与格式，审核合并后自动更新 `dist/registry.json` 并面向全部用户生效。
