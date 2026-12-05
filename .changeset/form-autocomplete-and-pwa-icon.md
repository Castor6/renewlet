---
"renewlet": minor
---

表单输入框默认关闭浏览器自动填充提示（保留登录、注册、改密、MFA、Passkey 等显式声明字段）；新增浅色系全新应用图标与 Web App Manifest（含 `192`/`512`/`maskable`/`apple-touch-icon` 与多尺寸 `favicon.ico`），统一 PWA 安装图标、浏览器标签页图标与应用内品牌标，并在明暗主题切换时同步 `theme-color`；修复 Go 静态服务在精简镜像下 `.webmanifest` 的 `Content-Type` 响应头。
