# 发布说明

本目录记录尚未发布的应用变化。仅根目录私有包 `renewlet` 参与版本管理（不发布 npm 包）：

- `renewlet`：对应根目录 `package.json` 与 `CHANGELOG.md`。子包（`@renewlet/*`）已忽略，保留上游基线版本号。
- 初始 `0.0.0` 为未发布占位值；首份 `minor` 基线 changeset 会生成 `0.1.0`（上游源码基线为 `v0.3.40`）。

## 日常使用

在仓库根目录运行 `corepack pnpm changeset`：

1. 选择 `renewlet`；
2. 按变化类型选择 `patch`（兼容修复）、`minor`（兼容功能）或 `major`（破坏性变更）；
3. 填写简洁、面向使用者的**中文**更新说明，随功能 PR 一并提交生成的 Markdown 文件。

纯文档、测试及不影响交付行为的内部工具改动无需添加 changeset。

## 版本 PR

PR 合入 `main` 后，`Version Packages` 工作流会在 `changeset-release/main` 分支自动创建或更新同一个 `Version Packages` PR，用于汇总更新说明、递增根 `package.json` 版本号、更新 `CHANGELOG.md` 并删除已消费的 changeset。普通 PR 不要手动修改根 `package.json` 版本号、`CHANGELOG.md` 或删除已有 changeset。
