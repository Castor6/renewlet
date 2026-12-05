# Renewlet 版本与发布

`Castor6/renewlet` 从 `zhiyingzzhou/renewlet` 的 `v0.3.40`（提交 `5a7ad56a`）起独立维护。根包 `renewlet` 的 `0.0.0` 是未发布占位值，首份 minor changeset 将生成 `0.1.0`，对应 Git 标签 `castor-v0.1.0`。上游版本、个人发行版本和 PocketBase 迁移序列各自独立。

交付范围为嵌入 Web 静态资源的 Go 服务、Linux 二进制及容器镜像。fork 已移除 Cloudflare Worker、Website Pages、Playwright E2E 和应用内自更新。宿主机按选定仓库的 `stable` 主动拉取更新，线上凭据由主机保管。[部署与恢复](deployment.md)

## 日常 PR 与版本 PR

1. 从 `main` 创建分支。改动用户可见行为、存储或交付方式时，在仓库根目录执行 `corepack pnpm install --frozen-lockfile` 和 `corepack pnpm changeset`，选择唯一的版本包 `renewlet` 并填写中文说明。兼容修复选 patch，新增功能选 minor，破坏兼容性的改动选 major。纯文档、测试等无交付变化的 PR 可省略 changeset。
2. 提交 PR。普通 PR 保留已有 changeset，版本号与根目录 `CHANGELOG.md` 由机器人汇总。客户端、服务端和共享 workspace 包随应用一起交付，Changesets 忽略它们的包版本。
3. `ci.yml` 为 PR 和 `main` 运行检查。基础任务检查发布规则、仓库契约、部署测试、脚本语法和空白；按改动范围运行前端、后端、容器安装及升级冒烟。最后的 `validate` 汇总所需任务结果，供分支保护使用。
4. `main` 上的 CI 成功后，`version-packages.yml` 只处理仍是分支头的提交。有待发布的 changeset 时，机器人创建或更新 `changeset-release/main` 上的 **Version Packages** PR。该 PR 消费 changeset、更新根包版本和日志，CI 重新生成版本差异供核对。
5. 审阅版本、日志与 `validate` 后合并版本 PR。普通功能 PR 合入 `main` 仅积累下一版改动。上游变更也走普通 PR，记录来源提交及对本项目的影响。

## 仓库设置

在 GitHub 仓库的 Settings → Secrets and variables → Actions 配置以下项目。

| 类型 | 名称 | 用途 |
| --- | --- | --- |
| Secret | `CHANGESETS_TOKEN` | 仅授权本仓库，Contents 与 Pull requests 可读写。用于创建版本 PR 并触发该 PR 的 CI。回退到工作流令牌时，按 PR 提示批准工作流。 |
| Variable | `ACR_REGISTRY` | ACR 域名，例如 `registry.example.com`。 |
| Variable | `ACR_IMAGE` | ACR 仓库路径，例如 `namespace/renewlet`。 |
| Secret | `ACR_USERNAME` | 可向指定仓库推送镜像的发布账号。 |
| Secret | `ACR_PASSWORD` | 该账号的发布凭据。 |

GHCR 目标固定为 `ghcr.io/castor6/renewlet`。工作流使用本次运行的 `GITHUB_TOKEN`，发布任务有 `packages: write` 权限。将部署账号配置为仅可拉取。首次升级冒烟默认使用 `ghcr.io/zhiyingzzhou/renewlet:0.3.40`；如需指定等价的上游基线镜像，可配置仓库变量 `INITIAL_UPSTREAM_BASELINE`。

在 Settings → Rules → Rulesets 导入并启用 `.github/rulesets/main.json`，核对目标为 `refs/heads/main`。它要求通过 PR、解决审查讨论、更新至最新基线并取得 GitHub Actions 的 `validate`，仅允许 squash 合并，同时阻止强推与删除。仓库内的 JSON 是配置来源，是否生效以 GitHub 的规则页面为准。

## 构建一次，分别发布

| 阶段 | `release-candidate.yml` 的工作 |
| --- | --- |
| 确认源码 | 核对版本 PR 已在本仓库合入 `main`、分支和发起者可信，固定合并提交的完整 SHA，并从第一父提交重算 Changesets 差异。手动重试也要提供已合并的版本 PR 编号 `release_pr`。 |
| 构建与冒烟 | 构建单一 `linux/amd64` OCI 镜像，使用同一份 UTC `BUILD_TIME`、版本与提交标记容器和发布的 Linux amd64、arm64 二进制。用实际镜像验证全新安装、初始化及旧数据升级。首版使用上游基线，此后按上个正式 Release 的摘要取得基线。 |
| 固定候选 | 将镜像保存为 `image.oci.tar`，归档摘要、二进制、校验和及元数据。artifact 上传后，在合并提交写入 `renewlet/registry-candidate` 持久收据，绑定版本、摘要和确切的 run/artifact。收据写入成功后才允许推送。 |
| ACR / GHCR | 两路 registry matrix 使用 `fail-fast: false`，独立复制同一 OCI 候选，核对摘要并发布 `castor-v<版本>`、`sha-<完整提交>` 和 `stable`。已有固定标签必须匹配，滚动标签禁止倒退。一侧失败时，另一侧可独立完成。 |
| GitHub Release | 至少一侧上传成功并通过结果核对后，在合并提交创建同名标签和 Release。先准备草稿、上传并验证附件，再公开。附件含两个 Linux 二进制、`CHANGELOG.md`、`LICENSE`、`release.json`、`image-digest.txt` 与 `SHA256SUMS`。 |

任一路失败都会在 Actions 留下对应结果。某个仓库的 `stable` 可拉取、GitHub Release 已公开、某台主机已通过升级，是分别验证的三件事。主机状态可用更新器的 `--status` 和本机 journal 核对。

## 重试与跨仓补传

- **候选或发布任务失败**。先看失败阶段、版本 PR 与摘要。在 `main` 上重跑 **Publish Release** 或输入同一版本 PR 编号。已有持久收据时，必须取回并校验原 artifact。候选 artifact 保留 30 天；若已经过期、缺失或身份不符，不能重新构建并覆盖既有版本。
- **正式版本缺少一个渠道**。在 `main` 手动运行 `registry-transfer.yml`（**Copy Published Image**），输入已正式发布的版本数字及目标渠道 `acr` 或 `ghcr`。它核对 Release 标签提交、清单及摘要，从可用仓库读取同摘要镜像，复制版本与提交标签。补传也使用发布并发锁。
- **需要推进 stable**。仅最新正式版本可勾选 `advance_stable`。补历史版本时保留默认关闭。若所有来源都取不到已记录摘要，应恢复可信镜像来源后再补传。
