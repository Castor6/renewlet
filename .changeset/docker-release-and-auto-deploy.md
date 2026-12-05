---
"renewlet": minor
---

精简为纯 Docker 自托管运行面（移除 Cloudflare Worker、Website Pages、Playwright E2E 与应用内版本检测/自更新），新增按变更分流的 CI 门禁、不可变 GHCR/ACR 双仓发布流水线及宿主机主动拉取自动部署脚本。
