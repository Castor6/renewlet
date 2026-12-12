# TASK-20261212-macos-renewals: Mac 桌面即将续费小组件

- 记录日期：2026-12-12
- 维护者：分支 `feat/macos-upcoming-renewals-widget`
- 相关任务：[首页即将续费](TASK-20261204-dashboard-upcoming-renewals.md)

## 背景与目标

用户希望在自己的 Mac 上开发和使用桌面小组件，不涉及 iPhone、上架或付费开发者账号。讨论后选择独立桌面应用，用本机已安装的 Command Line Tools 构建。

## 验收标准

- [x] 在未安装完整 Xcode 的 Mac 上构建并启动应用。
- [x] 展示只读接口中的近期续费，支持隐私模式及手动和定时刷新。
- [x] 桌面可拖动、调整大小，菜单栏可配置连接和管理卡片。

## 决策与原因

- 2026-12-12 使用 SwiftUI 和 AppKit 桌面窗口，可自由调整尺寸和刷新频率。退出应用即移除卡片，无法从系统小组件库添加。
- 复用 [Public API](../public-api.md) 的 due 接口，令牌由本机钥匙串保存。默认查看 30 天，按续费日升序，过滤非续费事件及无效状态。

## 实现结果

- 新增 [macOS 应用和使用说明](../../apps/macos/README.md)。卡片支持滚动、拖动、缩放、外观及透明度设置、金额隐藏。菜单栏提供刷新、显隐、重置和退出，登录启动需用户自行启用。
- 连接只允许 HTTPS 或本机回环 HTTP，请求禁止跟随重定向。切换站点需要重新输入令牌。临时断网保留内存中的列表，鉴权被拒绝时清空。订阅图标采用本地首字，避免向外部图片服务发出请求。
- 不修改 Web 和服务端接口。Docker 构建上下文排除桌面项目。用根目录 changeset CLI 生成 [minor 说明](../../.changeset/some-bats-share.md)，移除生成器多余的空行以满足仓库发布检查。

## 验证事实与限制

2026-12-12，基线为 `main` 的 `353f9e36` 加本分支改动，macOS 26.6.1，Swift 6.2.3，未安装完整 Xcode。

- `./apps/macos/test.sh` 通过 7 项 Swift Testing 用例。独立工具链缺少 XCTest，且 SwiftPM 未自动找到 Testing.framework，测试脚本为该环境显式设置框架搜索路径并禁用缺失的跨模块覆盖。
- `./apps/macos/build.sh` 构建并通过本地签名验证。实机启动，使用本机模拟 HTTP 服务、虚构令牌和七条订阅验证输入、校验保存、按日期显示、滚动、隐私模式、深色外观和清除连接。测试完成后移除模拟配置，正式构建安装到个人应用程序目录，启动成功。
- `corepack pnpm check:release`、`corepack pnpm check:file-lines`、脚本语法及 plist 检查通过。
- 未接入真实账号，未注销系统验证登录启动，未长时间等待定时刷新。自动化工具无法向桌面层窗口发送拖动手势，使用实际 NSPanel 对象验证拖动区域、窗口层级、移动、缩放、尺寸下限和位置恢复逻辑。
