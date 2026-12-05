# TASK-20261205-form-autocomplete-and-pwa-icon: 关闭表单默认浏览器提示、重构浅色系应用图标与 PWA 支持、同步精简 README

- 记录日期：2026-12-05（记录本次工作时的事实，不是实时状态）
- 模块与关键词：form、autocomplete、Input、Textarea、PWA、site.webmanifest、favicon、brand-mark、Go static MIME、README
- 维护者：分支 `feat/form-autocomplete-and-pwa-icon`
- 相关任务 / PR / 提交：无

## 背景与目标

1. 业务表单（「添加新订阅」「编辑订阅」「续订」等）中，服务名称、价格等输入框会弹出 Chrome 历史输入提示（例如 `Adam Smith`、`key`、`140`、`284.16`），影响录入体验。
   - 原 `SubscriptionFormScaffold` / `RenewSubscriptionScaffold` 的 `<form>` 及 `Input` / `Textarea` / `SubscriptionTagInput` 均未设置 `autoComplete="off"`；新增订阅时服务名称字段 `name="name"` 易与同源 `setup.tsx` 的 `name="name"` 历史键及 Chrome 姓名启发式冲突。
2. 仓库缺少 Web App Manifest 与 180/192/512 PNG 图标，且运行时 `brand-favicon.ts` 会把 `#renewlet-favicon` 覆盖为 `data:image/svg+xml`，导致 Chrome 安装 PWA 后在 macOS Dock 显示默认灰底白字 `R`。用户偏好浅色主题风格，希望先批量生成多版候选图再挑选，选定后统一替换 PWA、favicon 与应用内品牌标。
3. 中英文 README 仍保留 `c62f2679` 已精简的功能描述（Cloudflare Workers、应用内自更新、死链、旧上游镜像地址）以及全套功能截图与旧版 `logo.svg`，需同步精简并展示新图标。

## 验收标准

- [x] 全站 `Input` / `Textarea` 文本类控件默认 `autoComplete="off"`；非文本类型（`file`、`checkbox` 等）不注入；登录、注册、改密、MFA、Passkey、通知手机号等已有显式 `autoComplete` 保持不变。
- [x] `SubscriptionFormScaffold`、`RenewSubscriptionScaffold`、`SubscriptionTagInput` 与 `SearchableSelect` 均带 `autoComplete="off"`；订阅服务名称保留 `id="name"` / `"edit-name"`，将 `name` 改为 `service-name` / `edit-service-name`。
- [x] 选定浅色系应用图标后派生全套满铺 PNG / 多尺寸 ICO 图标，并补齐 `apps/web/public/site.webmanifest` 与 `apps/web/index.html` 的 manifest / apple-touch-icon / favicon / theme-color 声明。
- [x] `ThemeProvider` 切换明暗主题时同步 `meta[name="theme-color"]` 与 `apple-mobile-web-app-status-bar-style`，不再覆盖静态 `#renewlet-favicon`。
- [x] `RenewletBrandMark` 统一使用 `/icon-192.png`，移除废弃的 `renewlet-logo.tsx`、`brand-favicon.ts` 与 `favicon.svg`。
- [x] Go 静态服务显式注册 `.webmanifest` 为 `application/manifest+json`，确保 `distroless` 镜像下 identity / `.br` / `.gz` 均返回正确 `Content-Type`。
- [x] `README.md` 与 `README.zh-CN.md` 改为展示 `./apps/web/public/icon-512.png`，移除已删除功能说明、上游 Demo 小节与全部功能截图，删除无引用的 `docs/screenshots/` 与 `apps/web/public/logo.svg`，并通过 CI README 契约校验。
- [x] 新增 `renewlet` 的 `minor` changeset，以便合入 `main` 后触发 `Version Packages` PR（`0.1.0` → `0.2.0`）。

## 决策与原因

- 2026-12-05 采用设计系统原语默认 `autoComplete="off"` + 显式 opt-in 策略，而非逐个订阅字段补写。原因：审计全仓后确认所有需要自动填充/密码管理器的字段均已显式传 `autoComplete`，在 `Input` / `Textarea` 默认关闭可覆盖搜索框、预算、配置项、通知令牌等全部业务输入并防止后续回归。
- 2026-12-05 图标视觉经两轮 Codex `imagegen` 批量出图确认：首轮按用户偏好排除 `R` 字母方向，生成浅瓷白/薄荷雾满铺底的 A（回环账卡·磨砂白玻璃箭头）、C（翡翠日历脉冲）、D（原符号质感进化）；第二轮基于 A 细化出 A1（深石板蓝灰）、A2（深墨绿）、A3（上翠绿下琥珀金），期间一度先按 A2 派生验证，对比实机预览后用户决定**切回首轮原版 A（磨砂白玻璃箭头）**（取代先前的 A2 选择），认为其通透轻盈感更佳。
- 2026-12-05 派生策略（原版 A）：`icon-maskable-512.png` 保留完整 `1024×1024` 构图（测算含磨砂白箭头的主体最大径向距离 71.7%，稳妥落在 W3C 80% 安全圆内）；`icon-512.png` / `icon-192.png` / `apple-touch-icon.png` 采用 86% 居中微裁；`favicon-32x32.png` / `favicon-16x16.png` / `favicon.ico`（16/32/48/64）采用 76% 微裁以提升小尺寸辨识度。
- 2026-12-05 不新增 Service Worker。原因：现代桌面/移动端浏览器安装 PWA 展示图标仅需合法 Web App Manifest 与 PNG 图标，不引入 SW 可避免静态缓存滞留导致升级白屏（参见 `apps/docker-server/cmd/renewlet/main.go` 注释）。
- 2026-12-05 保留邮件模板 `apps/docker-server/cmd/renewlet/templates/email/notification.gohtml` 的纯 HTML `<table>` 图形，因邮件客户端会拦截 SVG 与外链图片。
- 2026-12-05 Changeset 选择 `minor`（`0.2.0`），README 移除上游 `demo.renewlet.cc` 小节并删除 `docs/screenshots/` 与 `apps/web/public/logo.svg`（均经用户明确确认）。

## 实现结果

- 表单自动填充默认关闭：
  - `apps/web/src/components/ui/input.tsx`、`apps/web/src/components/ui/textarea.tsx`
  - `apps/web/src/components/subscription-tag-input.tsx`、`apps/web/src/components/ui/searchable-select.tsx`
  - `apps/web/src/components/subscription-form-scaffold.tsx`、`apps/web/src/components/renew-subscription-scaffold.tsx`
  - `apps/web/src/components/subscription-form-fields.tsx`（`name` 改为 `${idPrefix}service-name`，`id` 保持不变）
  - 测试：`apps/web/src/components/ui/input.test.tsx`、`apps/web/src/components/subscription-form-fields-layout.test.tsx`
- PWA 图标、Manifest、主题元标签与品牌标统一：
  - 新增 `apps/web/public/site.webmanifest`、`icon-512.png`、`icon-192.png`、`icon-maskable-512.png`、`apple-touch-icon.png`、`favicon-32x32.png`、`favicon-16x16.png`，重建多尺寸 `favicon.ico`
  - 更新 `apps/web/index.html`、`apps/web/src/lib/theme-provider.tsx`、`apps/web/src/lib/theme-variant.ts`、`apps/web/src/components/brand/renewlet-brand-mark.tsx`、`apps/web/src/styles/theme-tokens.css`
  - 删除 `apps/web/src/lib/brand-favicon.ts`、`apps/web/src/components/icons/renewlet-logo.tsx`、`apps/web/public/favicon.svg`
  - 测试：`apps/web/src/components/brand/renewlet-brand-mark.test.tsx`、`apps/web/src/lib/theme-provider.test.tsx`
- Go 静态服务 `.webmanifest` MIME 修复：
  - `apps/docker-server/cmd/renewlet/static_content_encoding.go`（`init()` 注册 `.webmanifest` → `application/manifest+json`）
  - 测试：`apps/docker-server/cmd/renewlet/static_content_encoding_test.go`（`TestStaticWebManifestContentType`）
- README 与资源清理：
  - 更新 `README.md`、`README.zh-CN.md`（展示 `./apps/web/public/icon-512.png`，保留代理变量与 `RENEWLET_CUSTOM_HEAD_HTML` 契约段落，同步为 `ghcr.io/castor6/renewlet:stable` 与 `docs/deployment.md` / `docs/release.md`）
  - 删除 `apps/web/public/logo.svg` 与 `docs/screenshots/`
- Changeset：`.changeset/form-autocomplete-and-pwa-icon.md`（`minor`）。

## 验证事实与限制

2026-12-05，基线为 `main` 的 `94cabf27` 加本分支工作区改动（使用 fnm Node `v24.22.2` 与 Go `1.26.1`）：

- `@renewlet/client`：
  - `lint` 通过（`eslint --max-warnings 0`、Tailwind canonical class、表单字段布局检查）；
  - `typecheck:all` 通过；
  - `build` 与 `build:docker-sidecars` 通过（切回原版 A 磨砂白玻璃箭头图标后已重跑，含 CSP 检查、客户端包体预算检查，生成 `dist/site.webmanifest.br` 224B / `.gz` 267B 与全部 7 个 PNG/ICO 产物）；
  - `test:run` 通过：242 个文件，1675 个用例，全部通过。
- `@renewlet/server`：
  - `go test ./...` 通过（含 `TestStaticWebManifestContentType` 的 identity / brotli / gzip 子用例）。
- 仓库契约与发布校验：
  - `node scripts/check-file-lines.mjs` 通过；
  - `node scripts/check-deploy-config.mjs` 通过（因本机无 Docker Compose v2 跳过 compose config 检查；中英文 README 代理与 `RENEWLET_CUSTOM_HEAD_HTML` 契约均通过）；
  - `node --test scripts/*.test.mjs` 通过：24/24 用例；
  - `node scripts/release-check.mjs` 通过；
  - 校验 `dist/site.webmanifest` JSON 合法性及所有 manifest / `index.html` 图标路径均存在且无废弃 SVG 残留。
- 环境说明：`corepack pnpm check:deploy` 内层调用 bare `pnpm test:scripts` 时因本机 PATH 中 global pnpm 为 `v12.4.1`（仓库锁 `11.20.0`）报 `ERR_PNPM_BAD_PM_VERSION`，改为直接执行 `node --test scripts/*.test.mjs` 验证通过。
- 未覆盖：尚未在真实 Chrome 桌面/移动浏览器中执行手动「安装为应用」和点击输入框确认历史下拉已消失；若 macOS 此前安装过旧版 PWA（显示灰色 `R`），需先卸载旧 Chrome App 再重新安装以刷新 `~/Applications/Chrome Apps.localized/` 缓存图标。
