# TASK-20261206-subscription-dialog-focus-and-dark-icon: 取消订阅弹窗自动聚焦并将全套应用图标升级为深炭黑底大主体

- 记录日期：2026-12-06（记录本次工作时的事实，不是实时状态）
- 模块与关键词：SubscriptionDialog、onOpenAutoFocus、useDeferredDialogInitialFocus、PWA、icon、favicon、brand-mark、theme-tokens
- 维护者：分支 `fix/subscription-dialog-focus-and-dark-icon`
- 相关任务 / PR / 提交：[TASK-20261205-form-autocomplete-and-pwa-icon.md](./TASK-20261205-form-autocomplete-and-pwa-icon.md)（`77f4d177`，取代其中浅瓷白/薄荷雾图标底色选择）

## 背景与目标

1. 打开「编辑订阅」弹窗时，首个「服务名称」输入框（`#edit-name`）会被自动聚焦激活（来源有两处：`SubscriptionDialogContent` 的 `useDeferredDialogInitialFocus`，以及模块缓存后 Radix `DialogContent` 的默认 `onOpenAutoFocus`）。经需求对齐，用户确认将**订阅弹窗全部 4 个场景**（新建、复制、编辑、恢复已暂停）统一取消打开时的字段自动聚焦。
2. 实机 macOS Dock 对比中，[TASK-20261205-form-autocomplete-and-pwa-icon.md](./TASK-20261205-form-autocomplete-and-pwa-icon.md) 采用的浅瓷白/薄荷雾底色与白色后卡、磨砂白玻璃箭头对比度过低，导致肉眼几乎只看到中间绿色前卡（Dock 实测绿卡仅占约 `51.3% × 30.8%`）；同时 `icon-maskable-512.png` 前景核心仅占约 `61.3% × 56.4%`（`icon-512.png` / `icon-192.png` 约 `71.5% × 65.6%`），明显小于相邻 App 图标。需改为中性深炭黑背景并放大主体，全站统一替换。

## 验收标准

- [x] `SubscriptionDialog` 在新建、复制、编辑、恢复暂停 4 个场景打开时，初始焦点均停留在静态标题 `DialogTitle`（`tabIndex={-1}`、`outline-none`），在冷模块加载、数据加载切换及二次重开时均不自动聚焦「服务名称」或「状态」控件；按 `Tab` 可直接进入首个表单控件。
- [x] 提交表单校验失败时，仍自动聚焦首个 `[aria-invalid="true"]:not([disabled])` 字段。
- [x] 基于原 `icon-512.png` 构图（后白卡 + 前翡翠绿卡 + 右上琥珀橙圆点 + 双磨砂白玻璃回环箭头），通过 Codex `imagegen` 重绘中性深炭黑满铺底 1024×1024 图标，并在兼顾 W3C 80% 安全圆前提下放大主体派生全套 7 个 PNG / ICO 资源。
- [x] 同步 `apps/web/src/styles/theme-tokens.css` 的 `--brand-mark` / `--brand-mark-foreground` 占位色 token；全站品牌标（`/icon-192.png`）与中英文 README（`./apps/web/public/icon-512.png`）自动生效；`site.webmanifest` 与 `index.html` 的 `theme_color` / `background_color` 保持跟随页面明暗主题。
- [x] 新增 `renewlet` 的 `patch` changeset（`.changeset/subscription-dialog-focus-and-dark-icon.md`）。

## 决策与原因

- 2026-12-06 订阅弹窗初始焦点改为落到静态 `DialogTitle`（而非单纯 `preventDefault()` 丢失焦点域），沿用仓库既有弹窗规范（`subscription-detail-dialog.tsx`、`oidc-card.tsx`、`add-to-calendar-dialog.tsx`），保证键盘焦点留在模态框内、屏幕阅读器正确播报、弹窗从顶部开始显示且不自动唤起移动端软键盘。范围经用户确认为新建、复制、编辑、恢复暂停全部 4 个场景（取代此前恢复暂停自动聚焦 `#edit-status` 与其余场景聚焦首个 `<input>` 的策略）。
- 2026-12-06 图标背景由 2026-12-05 的浅瓷白/薄荷雾改用**中性深炭黑**（取代 `TASK-20261205` 中的浅色底决定）。原因：浅底与白色后卡、半透明磨砂白玻璃箭头缺乏对比度；采用基于原图重绘而非直接抠图换底，避免浅色半透明玻璃边缘与外投影在深底产生灰白脏边。
- 2026-12-06 经 Codex `imagegen`（`run_id: 20261206T094854Z_0f961cb2`）同批生成两版中性深炭黑候选：`icon-charcoal-matte.png`（哑光炭黑，`#13161d`–`#2f323b` 顶部柔光）与 `icon-charcoal-deep.png`（深石墨黑，`#0a0d12`–`#12151c` 中心柔光）。实测对照用户 Dock 截图中的 Obsidian（`#1a1a1c`–`#212222`）与 Zed（`#11110f`–`#2d2d2b`），选用 `icon-charcoal-matte.png` 派生全套图标（`deep` 候选保留于本次会话临时目录备选）。
- 2026-12-06 多尺寸派生裁切策略（源图 `1024×1024`，图徽严格居中于 `(511.5, 511.5)`，宽 `720px` / 高 `656px`，最大外接直径 `804.6px`）：
  - `icon-maskable-512.png`：保留完整 `1024×1024`（精确 2:1 缩放到 `512×512`），主体宽 `70.3%` × 高 `64.1%`（较旧版 `61.3% × 56.4%` 面积约增 +32%），最大径向直径 `78.6%` 严格落在 W3C 80% 安全圆内。
  - `icon-512.png`、`icon-192.png`、`apple-touch-icon.png`：`870×870`（`85.0%`）居中微裁，主体宽约 `82.8%` × 高 `75.4%`。
  - `favicon-32x32.png`、`favicon-16x16.png`、`favicon.ico`（16/32/48/64）：`816×816`（`79.7%`）居中微裁（16/32 施加轻微 `UnsharpMask(radius=0.6, percent=35, threshold=2)`），主体宽约 `88.2%` × 高 `80.4%`。
- 2026-12-06 保留 `site.webmanifest` 与 `index.html` 的浅色默认 `theme_color` / `background_color`（由 `ThemeProvider` 随明暗主题动态同步），避免浅色模式下 PWA 标题栏/启动屏变黑。

## 实现结果

- 订阅弹窗初始焦点：
  - `apps/web/src/components/subscription-dialog.tsx`：为 `DialogTitle` 增加 `ref={titleRef}`、`tabIndex={-1}` 与 `outline-none`，在 `DialogContent` 的 `onOpenAutoFocus` 中 `preventDefault()` 并聚焦 `titleRef.current`。
  - `apps/web/src/components/subscription-dialog-content.tsx`：移除 `useDeferredDialogInitialFocus` 调用与导入；保留提交校验失败时的 `focusValidation` 首错聚焦逻辑。
  - `apps/web/src/components/subscription-dialog-loader.test.tsx`：移除 mock `<input>` 的 `autoFocus`，断言冷加载中、模块就绪后及二次重开时焦点均停在标题，且 `Tab` 键可直达「服务名称」。
  - `apps/web/src/components/subscription-dialog-lifecycle.test.tsx`：更新恢复暂停用例初始焦点断言（打开聚焦标题、提交校验失败后聚焦 `#edit-status`），并新增用例覆盖新建、复制与编辑（含 `loading: true -> false`）的标题初始聚焦行为。
- 深炭黑应用图标与主题 token：
  - 更新 `apps/web/public/icon-512.png`、`icon-192.png`、`icon-maskable-512.png`、`apple-touch-icon.png`、`favicon-32x32.png`、`favicon-16x16.png`、`favicon.ico`。
  - 更新 `apps/web/src/styles/theme-tokens.css`：`--brand-mark: 218 14% 11%`、`--brand-mark-foreground: 0 0% 98%`。
- Changeset：`.changeset/subscription-dialog-focus-and-dark-icon.md`（`renewlet: patch`）。

## 验证事实与限制

2026-12-06，基线为 `main` 的 `225d3b99` 加分支 `fix/subscription-dialog-focus-and-dark-icon` 工作区改动（Node `v24.22.2`，`corepack pnpm` `11.20.0`）：

- `@renewlet/client`：
  - `lint` 通过（`eslint . --max-warnings 0`、Tailwind canonical class、表单字段布局检查）。
  - `typecheck:all` 通过。
  - `build` 与 `build:docker-sidecars` 通过（含 CSP 与客户端包体预算检查）。
  - `test:run` 通过：242 个文件，1676 个用例，全部通过。
- 仓库与发布校验：
  - `corepack pnpm exec changeset status` 通过（`renewlet: patch`）。
  - `node scripts/check-file-lines.mjs` 通过。
  - `node scripts/release-check.mjs` 通过。
  - `node scripts/check-deploy-config.mjs` 通过（本机无 Docker Compose v2，跳过 compose config 检查）。
  - `node --test scripts/*.test.mjs` 通过：24/24 用例。
- 图标资源校验：
  - 通过 `file` 与 Pillow 校验全部 7 个输出文件尺寸与格式（`favicon.ico` 含 16/32/48/64 四个尺寸），完成 W3C 80% 安全圆叠图、Dock 实景合成对比及明暗 UI 底色 `16px`–`120px` 巡检。
- 未覆盖：尚未在真实桌面/移动浏览器中手动点击打开弹窗或重新安装 macOS Chrome PWA；若此前已安装浅色版 PWA，需卸载旧 Chrome App 后重新安装以刷新 `~/Applications/Chrome Apps.localized/` 图标缓存。
