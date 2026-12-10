# 1.0.0 双壳下不分壳：面板与导出各一条轨道，规则不变

状态：已接受（v1.2.2，2026-12-10，针对 hermes-agent v1.0.0 实测）。

Hermes 1.0.0 把桌面端改版（redesign）设为默认壳，classic 退到「设置 → 外观 → 全新界面」开关后面，且对从没碰过该开关的老用户也生效（`apps/shared/src/portal-shell-flag.ts` 的 `PORTAL_SHELL_RELEASE_ENABLED = true`，`resolvePortalPreferred` 把 `choice === null` 解析成 redesign）。我们仍然决定**不为任何一个壳写分支**：一套面板样式（绑宿主 `--ui-*` 语义令牌，ADR-0001）、一套导出样式（导出时固化成具体色值，ADR-0002），两个壳共用。理由不是省事，而是宿主自己承诺了同面——它的 SDK 文档兼容表把 `routes` / `sidebar.nav` / `titleBar.*` / `palette` / `keybinds` 列为「两壳同面、落点不同」，并明确要求 *a plugin never branches on any of this*。

## 支撑这条决定的实测证据（v0.23.5 → v1.0.0）

- 契约文件**字节未变**：`sdk/plugin-contract.ts`、`contrib/plugin.ts`（整个 `PluginContext`）、`contrib/registry.ts`、`runtime-loader.ts`、`sdk/areas.ts` 的 `git diff --numstat` 全为空；SDK barrel 只**新增 37 个导出、删除 0 个**。
- 两个令牌家族零删除：`--ui-*` 55 → 56（只多 `--ui-status-warning`），`--dt-*` 39 → 39 完全未动。ADR-0001 与 ADR-0002 的前提因此在 1.0.0 仍成立。
- 双壳实机各跑一遍（本机 v1.0.0 构建，`#/chat-share`）：页面根节点在 redesign 占 `1253×811`、轮次列表容器 `1253×623`；在 classic 占 `1114×846` / `1114×615` —— 都**没有**触发宿主 1.0.0 新增的「`flex-1 min-h-0` 根节点塌成内容高」陷阱，因为根节点本来就是 `flex flex-col h-full min-h-0`。

## 明确的非目标

- **不迁 `surface: 'tool-panel'`**。1.0.0 新增的右侧工具面板停靠对分享页是产品形态倒退（880px 阅读面 + 导航槽 + 长图预览塞进 ~22rem）。而且 `openWorkspace` 在条件不满足时会退回与 0.23.x 完全一致的行为，所以拒绝它零成本。若将来要做「快速分享当前对话」，那是**新增一个入口**，不是把这个页面搬过去。
- **不为分壳文案引入 `PluginShellWording`**。本插件 45 条字符串里没有任何一处点名随壳变化的宿主 UI（没有 "Capabilities"/"Settings" 之类），没有可分化对象。（顺带记下约束：`register()` 里用 `ctx.i18n.t` 固化的 label 不会因壳翻转而重投，`usePortalShell` 是 hook 进不了 `register()`；真要分壳文案得先造一条重投机制。）
- **这一轮不采用任何 1.0.0 新导出**（37 个全过了一遍）。`usePortalShell` 与分壳决定冲突；`onBrowserZoomSettled` 实测在 110% UI 缩放下页面几何正常；`AgentOrb`/`PixelIcon` 属分壳观感；`writeClipboardText` 只搬文本，而本插件的痛点是图片剪贴板；其余（`ToolRecordRows`、`useChatItemsCopy`、`CHAT_HEADER_IDENTITY_AREA`、`OVERVIEW_STATUS_LABELS`、`errorPageText`、`openExternalLink`、Overview/头像一族）与长图/HTML/MD/JSON/PDF 导出无关。
- **backlog（不是拒绝）**：`$artifactRegistry` + `openPreview` —— 把导出物登记进 1.0.0 的「产物」页，用户事后能在 App 里找回。这是产品级新功能（生命周期、清理、命名都要定），要自己的规格，不塞进兼容修复。

## 后果

- 「契约没变」不等于「插件行为必然正确」。这轮实测抓到两个 1.0.0 **没有**引入、但一直存在的缺陷：标题栏入口只注册了 `data` 而标题栏槽位只绘制 `render`（宿主文档说 data 可以，代码说不行），以及插件调用的 `session.usage` RPC 在 0.23.5 和 1.0.0 里都不存在——而真正给出模型/用量/版本的是 `session.info`（既是可请求的方法，也是同名事件，同一份帧），改请求它之后 meta 行才第一次真的出现。所以纪律是：**每次宿主大版本，先按双壳实机验证再改**，别拿 diff 干净当验收。
- 面板与导出继续各自演进、互不牵连；要跨端一致的观感仍须两处显式改（ADR-0002 的后果不变）。
- 换壳、换主题、改缩放都不需要插件改动；一旦将来宿主真的出现「某面只在一个壳里存在」的非同面变化，这条 ADR 就该被 superseded，而不是悄悄加 `if (shell === ...)`。
