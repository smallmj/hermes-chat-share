# Hermes Chat Share

**English** · [简体中文](README.zh-CN.md)

![banner](docs/banner.png)

Share Hermes Desktop conversations as **long PNG screenshots, self-contained HTML, or Markdown** — pick exactly the turns you want, like [dsh-share](https://github.com/hellodigua/dsh-share) does for chat web, but built into Hermes Desktop. Single-file desktop plugin: zero dependencies, zero network, no build step.

![Export sample](sample.png)

## Install

> ✅ Officially listed in the **Hermes Agent plugin catalog** (community tier) — merged via [NousResearch/hermes-agent#144552](https://github.com/NousResearch/hermes-agent/pull/144552), updated to v1.2.2 via [#167259](https://github.com/NousResearch/hermes-agent/pull/167259) (v1.2.1 via [#161695](https://github.com/NousResearch/hermes-agent/pull/161695); v1.2.0 via [#157495](https://github.com/NousResearch/hermes-agent/pull/157495); earlier: [#146455](https://github.com/NousResearch/hermes-agent/pull/146455)). Available in the docs at [hermes-agent.nousresearch.com/docs/plugins/hermes-chat-share](https://hermes-agent.nousresearch.com/docs/plugins/hermes-chat-share).

**Option A — Desktop plugin market (recommended)**

Hermes Desktop → **Capabilities → Plugins** → search **“Chat Share”** → **Install**. Version-pinned and integrity-checked by the official catalog.

**Option B — Install from Git**

Hermes Desktop → **Hermes Market → Plugins → Install from Git** (the redesigned shell; **Capabilities → Plugins** in the classic one) → paste:

```
smallmj/hermes-chat-share
```

tick the **Desktop UI** component, done — **Share chat** appears in the sidebar and, in the classic shell, as an icon in every conversation's title bar. Or open the [install deep link](hermes://plugin/install?repo=smallmj/hermes-chat-share).

<details>
<summary>Manual install</summary>

Drop `desktop/plugin.js` from this repo into the plugins folder **on the machine running the Desktop app** (folder name must be `hermes-chat-share`):

- macOS / Linux: `~/.hermes/desktop-plugins/hermes-chat-share/plugin.js`
- Windows: `%LOCALAPPDATA%\hermes\desktop-plugins\hermes-chat-share\plugin.js`

If the page doesn't show up: `⌘K / Ctrl+K` → `Reload desktop plugins`. On/off toggle under Hermes Market → Plugins (Capabilities → Plugins in the classic shell).
</details>

## Features

**Entry points** — three that every shell has (the sidebar row / global rail button, the command palette's `Share conversation`, and `Ctrl/Cmd+Shift+H`), plus an icon on each conversation's title bar in the **classic** shell (it opens that conversation directly). Hermes 1.0.0's redesigned shell draws no plugin title-bar tool on these routes, so the icon is a classic-only extra rather than a fourth universal one. Either way the page follows the conversation you switch to; no refresh button, no stale state.

**Built for long conversations**
- **Turn gutter**: segmented rail on the right — one tick per turn, hover to preview the question, click to jump straight there. **Drag across ticks to select a contiguous range** of turns in one gesture.
- **Search**: matches questions and answers; `Enter` / `Shift+Enter` / ↑ ↓ cycle through hits with a `3/17` counter; each hit auto-expands and gets an accent outline.
- **Per-turn collapsing**: every turn shows just your question and the final answer; *expand (N more replies · M tool calls)* reveals the rest, per turn.
- **Share-scope checkbox**: uncheck “share full conversation” and **all three exports** contain only question + final answer — exactly what the collapsed view shows.

**Honest session info** — model & provider, thinking effort, cache hit rate, output speed (tok/s), token totals and Hermes version appear in the page header and in every export. They come from the gateway's `session.info` snapshot, which the page asks for directly and keeps live through the same frame's event stream — so the line is right as soon as the page opens, not only after the next turn. Fields the gateway doesn't have are omitted, never invented.

**Exports**
- **PNG long image** at 680/880/1080 px wide, three font scales, 2× DPR, colors snapshotted from your live app theme (light *and* dark). Huge single replies are **split across pages automatically**, so a 10,000-line log dump can't silently truncate the image. Tall exports auto-paginate; multi-page downloads are **stitched back into one long PNG**, so the browser's one-download-per-page limit never eats pages.
- **Theme override** — force **light or dark** for the export regardless of your app theme (dark-app users sharing readable light images into group chats), with hand-calibrated fixed palettes. Code blocks are **syntax highlighted** (JS/TS, Python, JSON, Shell, HTML/XML, CSS) in both palettes.
- **Copy image** stays honest: multi-page exports are merged first, so the copied image holds as much as the browser canvas physically allows — rich-text base64 that pastes straight into WPS / Word / Google Docs. When a copy genuinely cannot happen — the merged image exceeds canvas limits, or desktop security policy blocks plugin clipboard writes — a dialog explains the exact reason and lets **you** choose *Download paginated PNGs* or *Cancel*. It never downloads behind your back.
- **Self-contained HTML**, **Markdown**, and **JSON** (machine-readable turns with the same share-scope rules as the visual exports), each a single file.
- **PDF as a direct download** — one click produces a real `.pdf` file (each page an embedded full-bleed image, zero dependencies, no print dialog).
- Keeps real rendering: code blocks, tables, quotes, inline code, tool-call chips (checkbox-controlled), timestamps. External images, `MEDIA:` attachments and `::preview` widgets become labeled placeholders in PNGs (canvas-taint rules) and keep their links in HTML/Markdown.
- **Your export prefs are remembered** (width, font, theme, toggles) and the export **title is editable** inline before you share.
- **Export styling polished for v1.2.0** — avatars and tool icons are vectors, no emoji; user bubbles tightened into light-tinted, small-radius blocks; heading → body → code rhythm runs denser; blockquote bar, inline-code tint and footer rule read crisper. And the “follow app theme” probe is fixed: v1.1.8 always fell back to a hardcoded light palette — exports now really snapshot your live theme.

**Sharing always shares the chat you are actually looking at** (v1.2.1) — the pane reads the *focused* chat's live session id, so a conversation opened in its own tab shares correctly instead of reporting *session not found*, and a chat that cannot be resolved reports it plainly rather than quietly showing a different conversation. Chats served from another connection or profile are read through that route, not the app's active socket. If sharing ever reports a session problem, switch on **diagnostics** in the toolbar: each history request then logs its route, session id and result to the console (never the message text).

**The UI follows the app language** (English / 简体中文 automatically), and dialogs are opaque and theme-correct in both modes.

**The share pane follows the app theme** (v1.2.0) — colors, borders and hover states bind to the host's semantic tokens end to end, so card outlines, dividers, the turn gutter, the focused-turn outline and the sticky toolbar background (some of which silently rendered nothing in v1.1.8) now come up right under any Hermes theme, light or dark. Controls are the host's own primitives: a segmented theme picker, host dropdowns for width and font, a proper search field, and the host dialog for export-failure prompts; tool chips and stepper buttons use vector icons.

## How it works

One `plugin.js` on top of the public [Desktop Plugin SDK](https://hermes-agent.nousresearch.com/docs/developer-guide/desktop-plugin-sdk) surfaces only: route, sidebar nav, titlebar action, palette commands, keybinds, i18n. No monkey-patching, no `eval`, no network, no third-party hosts. On-page rendering reuses the app's own markdown components; PNG export runs a self-contained XHTML pipeline (SVG `foreignObject` → canvas).

## Privacy

Everything runs locally inside your Desktop app. Conversation content never leaves your machine — clipboard and downloads are the only exits, and both need an explicit click. No telemetry, ever.

## Development

```bash
node --check desktop/plugin.js   # syntax
bash dev-tests/extract-core.sh   # extract the CORE block → dev-tests/core.mjs
node dev-tests/meta.test.mjs     # export-core unit suites: meta/css/style/colors/scope/icons/theme/JSON/range/highlight/esc/inline/split/PDF
node dev-tests/guard.test.mjs    # source-level guards: token discipline, emoji icons, native-control bans
./dev-tests/stub-runner.sh       # SDK registration smoke test → STUB_OK
```

Git installs require the `desktop/plugin.js` layout at repo root — see the [plugin SDK docs](https://hermes-agent.nousresearch.com/docs/developer-guide/desktop-plugin-sdk).

## Known edges

- Very old archived sessions may lack live session info — the session-info line silently omits unavailable fields.
- PNGs cannot embed cross-origin raster images (browser canvas rules); HTML/Markdown keep them as links.
- One merged PNG is capped by browser canvas limits (≈65,535 px side / 268 M px total); beyond that, a dialog offers **paginated PNG download** or switching to HTML / Markdown / PDF for the whole content in one file.
- Garbled `�` diamonds in an export usually come from the **conversation data itself** (e.g. logs captured on Windows via `powershell Get-Content` decoding UTF-8 as GBK). The plugin renders the session byte-for-byte; fix the capture encoding at the source.

## License

[MIT](LICENSE) — use it, fork it, ship it. Not affiliated with Nous Research.
