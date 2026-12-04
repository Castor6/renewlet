# TASK-20261204-dashboard-upcoming-renewals: 首页改为即将续费优先、首页续订入口与订阅卡片右键菜单

- 记录日期：2026-12-04（记录本次工作时的事实，不是实时状态）
- 模块与关键词：dashboard、subscription-card、subscription-grid、context-menu、续订、renew、upcoming renewals
- 维护者：分支 `feat/dashboard-upcoming-renewals`
- 相关任务 / PR / 提交：无

## 背景与目标

用户自部署 v0.3.39，反馈三个问题：

1. 手动续订的订阅提前几天付了款，想在系统里更新状态，但首页找不到入口。
   - 「续订」功能在 v0.3.35 已经加入：`···` →「续订」，弹窗默认「延续原周期」，确认后下次扣费日推进一期，提醒随之移到下一期。
   - 但首页仪表盘既没有给卡片接 `onRenew`，详情弹窗也没有续订入口，只有订阅列表页和统计页有。
2. 希望在订阅卡片上右键直接打开操作菜单。
3. 首页「近期订阅」用处不大，用户更关心即将续费：
   - 右下角「即将续费/到期」小列表位置太低，首屏只能看到约 2 条（代码上限 5 条）；
   - 小列表会把同一订阅的下一周期（「预计续费」）重复列出。

## 验收标准

- [x] 首页「近期订阅」的位置改为「即将续费/到期」：按续费日排序展示全部订阅，不限数量，每个订阅只出现一次。
- [x] 首页排序与订阅列表页「续费日」排序一致：置顶排最前；已过期（含过了扣费日没续的）、已暂停、已取消排最后。
- [x] 首页卡片 `···` 菜单与订阅列表页一致，包含「复制」「续订」「置顶/取消置顶」。「续订」打开现有续订弹窗。
- [x] 首页详情弹窗提供「续订」。
- [x] 删除右下角旧的即将续费小列表，侧栏只保留「支出分布」。
- [x] 订阅卡片右键可打开与 `···` 相同的菜单（首页和订阅列表页都生效）；手机宽度下不启用。

## 决策与原因

- 2026-12-04 续订复用现有弹窗（默认「延续原周期」），不做一键直接续订。原因：用户确认，弹窗能看到日期变化，也能修改价格。
- 2026-12-04 续订资格保持现状，只对手动续订开放，不改 Go/Worker 服务端。原因：用户的场景是手动续订；自动续订的订阅由后台维护任务推进。
- 2026-12-04 首页主区直接复用 `sortSubscriptions(..., "renewal_asc")`。原因：用户确认首页顺序要与订阅列表页一致，包括置顶在前、已过期在后。考虑过严格按日期排、把已过期放最前，用户都没有选。
- 2026-12-04 主区不限数量，因此改用虚拟化的 `SubscriptionGrid`，避免一次渲染上百张卡片。
- 2026-12-04 首页菜单是否与列表页一致，用户的意见变了几次，最终确认要一致：补上「复制」「置顶」「续订」。列表页的「公开页批量选择」属于整页模式，不在卡片菜单里，首页不加。
- 2026-12-04 右键菜单与 `···` 共用同一份菜单项组件，防止两处漂移。手机宽度下关闭右键菜单，避免长按被劫持。

## 实现结果

- 首页（`apps/web/src/pages/dashboard.tsx`）：
  - 主区标题改为「即将续费/到期」，用 `sortSubscriptions(..., { sortOption: "renewal_asc" })` 排序后交给 `SubscriptionGrid`（两列，虚拟化）；
  - 头部放「查看日历」「查看全部 (N)」，删除底部「查看全部」按钮；
  - 侧栏只剩「支出分布」，`lg` 宽度下 sticky；
  - 接入复制、置顶、续订三类回调，挂载复制弹窗和 `DeferredRenewSubscriptionDialog`；
  - 详情弹窗传入 `onRenewSubscription`。
- `SubscriptionGrid` 新增 `maxColumns?: 2 | 3`，默认 3，订阅列表页行为不变。
- 新增 `apps/web/src/components/ui/context-menu.tsx`：封装 Radix ContextMenu，样式与 `dropdown-menu.tsx` 桌面端一致。
- 新增 `apps/web/src/components/subscription-card-actions.tsx`：
  - 菜单项只写一份，`···` 下拉和右键菜单共用；
  - 菜单项直接组合在 Content 内，因为下拉组件靠直接子元素 `DropdownMenuItem` 计算手机底部弹层高度；
  - 回调以 JSX props 传入，满足 React Compiler 的 `react-hooks/refs` 规则。
- `subscription-card.tsx`：
  - 卡片根元素包进 `ContextMenu`，`useIsMobileOverlay()` 为真时禁用；
  - 右键菜单里的续订、暂停、恢复，焦点仍归还到 `···` 按钮。
- 删除 `upcoming-renewals.tsx` 及其测试。`upcoming-reminders.ts` 的领域函数保留，订阅筛选和日历仍在用。
- `e2e/mobile-subscriptions.spec.ts` 删除了只针对旧小列表的用例；新增 `e2e/dashboard-renewal.spec.ts`，并在 `playwright.config.ts` 的 desktop 项目里登记。
- changeset：`.changeset/dashboard-upcoming-renewals.md`（minor）。

## 验证事实与限制

2026-12-04，基线为 `main` 的 `359c2945` 加本分支工作区改动：

- `apps/web`：
  - `typecheck` 通过；
  - `lint` 通过，含 Tailwind class 和表单布局检查；
  - `test:run` 通过：243 个文件，1700 个用例。
- `check:i18n`、`check:file-lines`、`typecheck:e2e` 通过。
- 全量 Playwright（desktop + mobile）：69 个用例全部通过，含新增的 `dashboard-renewal.spec.ts`。覆盖：
  - 首页与列表页菜单一致；
  - 首页提前续订后扣费日推进一期，焦点回到 `···`；
  - 两个页面右键菜单可用。
- 本地启动 Go 后端和 Vite 前端，用演示数据截图确认：
  - 首页排序为置顶 → 按到期日 → 已过期 / 暂停 / 取消；
  - 右键菜单与 `···` 菜单项一致。
- 环境说明：本机最初缺少 Playwright 的 chromium-headless-shell 和 ffmpeg，用 `playwright install chromium-headless-shell ffmpeg` 补装后才跑通 e2e。
- 未覆盖：没有在真实触屏设备上验证「长按不弹右键菜单」，只有单元测试模拟了手机宽度。
