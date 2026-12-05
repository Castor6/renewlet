# renewlet

## 0.2.0

### Minor Changes

- 77f4d17: 表单输入框默认关闭浏览器自动填充提示（保留登录、注册、改密、MFA、Passkey 等显式声明字段）；新增浅色系全新应用图标与 Web App Manifest（含 `192`/`512`/`maskable`/`apple-touch-icon` 与多尺寸 `favicon.ico`），统一 PWA 安装图标、浏览器标签页图标与应用内品牌标，并在明暗主题切换时同步 `theme-color`；修复 Go 静态服务在精简镜像下 `.webmanifest` 的 `Content-Type` 响应头。

## 0.1.0

### Minor Changes

- 7b5bcc1: 首页「近期订阅」改为「即将续费/到期」，按续费日排序展示全部订阅，同一订阅不再重复显示下一周期；首页卡片菜单与订阅列表保持一致，新增「续订」「复制」「置顶」；订阅卡片支持右键打开操作菜单。
- c62f267: 精简为纯 Docker 自托管运行面（移除 Cloudflare Worker、Website Pages、Playwright E2E 与应用内版本检测/自更新），新增按变更分流的 CI 门禁、不可变 GHCR/ACR 双仓发布流水线及宿主机主动拉取自动部署脚本。
- 359c294: 建立基于 Renewlet 官方 v0.3.40 的个人版本基线，后续定制通过独立版本持续发布。此基线的应用功能与上游一致。
