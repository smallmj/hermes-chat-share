// hermes-chat-share — share Hermes conversations as long PNG images / HTML / Markdown
// (a Hermes Desktop counterpart to dsh-share). Single-file disk plugin.
import {
  host, haptic, useValue, atom,
  ROUTES_AREA, SIDEBAR_NAV_AREA, PALETTE_AREA, KEYBINDS_AREA, TITLEBAR_AREAS,
  Badge, Button, Checkbox, Codicon, Dialog, DialogContent, DialogDescription, DialogFooter,
  DialogHeader, DialogTitle, EmptyState, ErrorState, GlyphSpinner, Input, MessageTextContent,
  SearchField, SegmentedControl, Select, SelectContent, SelectItem, SelectTrigger,
  SelectValue, Tip, usePluginI18n
} from '@hermes/plugin-sdk'
import { jsx, jsxs } from 'react/jsx-runtime'
import { useEffect, useState } from 'react'

const PLUGIN_ID = 'hermes-chat-share'
// Keep in sync with plugin.yaml. Rendered as a tiny badge in the page header
// so "did my update actually load?" is always answerable at a glance.
const PLUGIN_VERSION = '1.2.2'
const ROUTE = '/chat-share'

// ==== CORE START ==== (dependency-free export core; mirrored by the test harness)
function esc (s) {
  return String(s == null ? '' : s)
    // XML-invalid control chars (ANSI escapes \x1b, NUL… from captured logs)
    // would kill the SVG XML parse in the PNG pipeline — drop them, keep \n \t.
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function baseName (p) {
  const t = String(p).trim().replace(/[?#].*$/, '')
  const i = Math.max(t.lastIndexOf('/'), t.lastIndexOf('\\'))
  return i >= 0 ? t.slice(i + 1) : t
}

// Minimal, XHTML-valid Markdown renderer for exports. `images:true` keeps
// <img> tags (HTML export); otherwise images become placeholders (PNG export
// must not taint the canvas).
function mdToXhtml (src, opts) {
  opts = opts || {}
  const keepImg = opts.images === true
  const L = String(src == null ? '' : src).replace(/\r\n/g, '\n').split('\n')
  const out = []
  let i = 0
  const ph = (txt, cls) => '<span class="chsh-ph ' + (cls || '') + '">' + esc(txt) + '</span>'

  while (i < L.length) {
    const line = L[i]

    // fenced code
    const fence = line.match(/^\s*(```|~~~)\s*(\S*)\s*$/)
    if (fence) {
      const closeRe = new RegExp('^\\s*' + fence[1] + '\\s*$')
      const buf = []
      i++
      while (i < L.length && !closeRe.test(L[i])) { buf.push(L[i]); i++ }
      i++
      const lang = fence[2] || ''
      out.push('<pre><code' + (lang ? ' class="lang-' + esc(lang) + '"' : '') + '>' +
        highlightCode(buf.join('\n'), lang) + '</code></pre>')
      continue
    }

    // MEDIA:/directive lines → placeholders
    if (/^\s*MEDIA:\s*\S+/.test(line)) { out.push(ph('📎 ' + baseName(line.replace(/^\s*MEDIA:\s*/, '')), 'chsh-file')); i++; continue }
    if (/^\s*::[\w-]+\{.*\}\s*$/.test(line)) { out.push(ph('⬜ embedded widget omitted')); i++; continue }

    // heading
    const h = line.match(/^(#{1,6})\s+(.*)$/)
    if (h) {
      const lvl = Math.min(4, h[1].length)
      out.push('<h' + lvl + '>' + inline(h[2], keepImg) + '</h' + lvl + '>')
      i++
      continue
    }

    // hr
    if (/^\s*(?:[-*_]\s*){3,}$/.test(line)) { out.push('<hr/>'); i++; continue }

    // table: header row followed by |---|---|
    if (line.includes('|') && i + 1 < L.length && /^\s*\|?[\s:|-]*-[\s:|-]*$/.test(L[i + 1]) && L[i + 1].includes('-')) {
      const rows = []
      while (i < L.length && L[i].includes('|')) { rows.push(L[i]); i++ }
      if (rows.length >= 2) {
        const cells = r => r.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim())
        let t = '<table><thead><tr>'
        for (const c of cells(rows[0])) t += '<th>' + inline(c, keepImg) + '</th>'
        t += '</tr></thead><tbody>'
        for (let r = 2; r < rows.length; r++) {
          t += '<tr>'
          for (const c of cells(rows[r])) t += '<td>' + inline(c, keepImg) + '</td>'
          t += '</tr>'
        }
        t += '</tbody></table>'
        out.push(t)
        continue
      }
    }

    // blockquote
    if (/^\s*>/.test(line)) {
      const buf = []
      while (i < L.length && /^\s*>/.test(L[i])) { buf.push(L[i].replace(/^\s*>\s?/, '')); i++ }
      out.push('<blockquote>' + buf.map(b => '<p>' + inline(b, keepImg) + '</p>').join('') + '</blockquote>')
      continue
    }

    // unordered list
    if (/^\s*[-*+]\s+/.test(line)) {
      const items = []
      while (i < L.length && /^\s*[-*+]\s+/.test(L[i])) { items.push(L[i].replace(/^\s*[-*+]\s+/, '')); i++ }
      out.push('<ul>' + items.map(it => '<li>' + inline(it, keepImg) + '</li>').join('') + '</ul>')
      continue
    }

    // ordered list
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items = []
      while (i < L.length && /^\s*\d+[.)]\s+/.test(L[i])) { items.push(L[i].replace(/^\s*\d+[.)]\s+/, '')); i++ }
      out.push('<ol>' + items.map(it => '<li>' + inline(it, keepImg) + '</li>').join('') + '</ol>')
      continue
    }

    // blank
    if (!line.trim()) { i++; continue }

    // paragraph: until blank / structural line
    const buf = [line]
    i++
    while (i < L.length && L[i].trim() &&
      !/^\s*(```|~~~)/.test(L[i]) && !/^(#{1,6})\s/.test(L[i]) &&
      !/^\s*[-*+]\s/.test(L[i]) && !/^\s*\d+[.)]\s/.test(L[i]) &&
      !/^\s*>/.test(L[i]) && !/^\s*MEDIA:/.test(L[i]) &&
      !/^\s*::[\w-]+\{/.test(L[i]) && !/^\s*(?:[-*_]\s*){3,}$/.test(L[i])) { buf.push(L[i]); i++ }
    out.push('<p>' + buf.map(b => inline(b, keepImg)).join('<br/>') + '</p>')
  }
  return out.join('')
}

// inline markdown → XHTML. Escapes everything, then applies inline rules.
// Code spans use PUA sentinels (\uE000/\uE001) instead of NUL: esc() strips
// real control chars (ANSI escapes from captured logs), and a NUL sentinel
// was stripped with them — every `code` span degraded to its bare index
// digit (EXIT → 0, URLs → 0). PUA chars survive esc() and are XML-valid.
function inline (s, keepImg) {
  const codes = []
  let t = String(s == null ? '' : s).replace(/`([^`]+)`/g, (_, c) => { codes.push(c); return '\uE000' + (codes.length - 1) + '\uE001' })
  t = esc(t)
  if (keepImg) {
    t = t.replace(/!\[([^\]]*)\]\(([^)\s]+)[^)]*\)/g, (_, alt, src) => '<img src="' + src + '" alt="' + alt + '"/>')
  } else {
    t = t.replace(/!\[([^\]]*)\]\(([^)\s]+)[^)]*\)/g, (_, alt) => '<span class="chsh-ph">🖼 ' + (alt || 'image') + '</span>')
  }
  t = t.replace(/\[([^\]]+)\]\(([^)\s]+)[^)]*\)/g, (_, txt, href) => '<a href="' + href + '">' + txt + '</a>')
  t = t.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
  t = t.replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>')
  t = t.replace(/~~([^~]+)~~/g, '<del>$1</del>')
  t = t.replace(/\uE000(\d+)\uE001/g, (_, n) => '<code>' + esc(codes[+n]) + '</code>')
  return t
}

function fmtTs (ts) {
  if (typeof ts !== 'number' || !(ts > 0)) return ''
  const d = new Date(ts * 1000)
  const p = n => String(n).padStart(2, '0')
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes())
}

// Read the app theme once, as concrete values passed into the export CSS.
// Probe targets are the `--dt-*` family the host actually paints per theme
// (ADR-0002): the bare names --card/--border/--accent/--muted-foreground/--muted
// do not exist on the host at all, so the v1.1.8 probe resolved nothing and
// "follow the app theme" always exported the light fallback. Mechanism is
// unchanged — a hidden element whose inline var() the browser resolves through
// the token chain to a computed rgba, then solidified into the artifact.
function snapshotTheme () {
  const probe = css => {
    const d = document.createElement('div')
    d.style.cssText = 'position:fixed;left:-9999px;top:0;width:8px;height:8px;border-style:solid;border-width:1px;' + css
    document.body.appendChild(d)
    const cs = getComputedStyle(d)
    const r = { bg: cs.backgroundColor, fg: cs.color, bd: cs.borderTopColor }
    d.remove()
    return r
  }
  const page = probe('background:var(--dt-background);color:var(--dt-foreground);border-color:var(--dt-border)')
  const cardP = probe('background:var(--dt-card);border-color:var(--dt-border)')
  const accentP = probe('background:var(--dt-accent)')
  const mutedP = probe('color:var(--dt-muted-foreground)')
  const codeP = probe('background:var(--dt-muted)')
  const resolve = (c, fb, base) => {
    const p = parseCssRgba(c)
    if (!p || p.a === 0) return fb
    return solidColor(c, base)
  }
  const bg = resolve(page.bg, '#ffffff', '#ffffff')
  const card = resolve(cardP.bg, bg, bg)
  return {
    bg,
    fg: resolve(page.fg, '#111111', bg),
    card,
    border: resolve(page.bd, 'rgba(128,128,128,0.35)', bg),
    accent: resolve(accentP.bg, bg, bg),
    muted: resolve(mutedP.fg, '#888888', bg),
    codeBg: resolve(codeP.bg, card, card)
  }
}

function exportCss (th, opt) {
  const fs = (opt.scale || 1) * 15
  // Vertical rhythm is scale-driven, never hard pixel: g is one rhythm step
  // (9px at scale 1, 11px at scale 1.2). Picking a bigger 字号 keeps the same
  // proportional air instead of crowding the text at a fixed spacing.
  const g = Math.round(fs * 0.6)
  // MUST join to a STRING before returning. Returning the bare array made
  // every call site string-concat comma-join the rules (Array toString),
  // corrupting the stylesheet — items 1/2 are halves of ONE rule, so the
  // comma landed inside a declaration list and invalidated most of the CSS.
  // This is why exports rendered near-unstyled between v1.1.0 and v1.1.5.
  const css = [
    '.chsh-wrap{box-sizing:border-box;font-family:-apple-system,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei","Noto Sans CJK SC","Source Han Sans SC",sans-serif;',
    'font-size:' + fs + 'px;line-height:1.6;color:' + th.fg + ';background:' + th.bg + ';word-break:break-word;}',
    '.chsh-wrap *{box-sizing:border-box;margin:0;padding:0;}',
    '.chsh-pad{padding:' + Math.round(fs * 1.6) + 'px ' + Math.round(fs * 1.45) + 'px;}',
    '.chsh-title{font-size:' + (fs * 2) + 'px;font-weight:700;line-height:1.2;margin-bottom:' + Math.round(g * 0.7) + 'px;letter-spacing:-0.015em;}',
    '.chsh-meta{font-size:' + (fs * 0.78) + 'px;color:' + th.muted + ';padding-bottom:' + g + 'px;border-bottom:1px solid ' + th.border + ';margin-bottom:' + (g * 2) + 'px;}',
    // Turn header — a real document-style heading, not a muted caption.
    '.chsh-turn{margin:0 0 ' + (g * 2) + 'px;page-break-inside:avoid;}',
    '.chsh-who{font-size:' + (fs * 1.06) + 'px;font-weight:700;color:' + th.fg + ';margin:0 0 ' + Math.round(g * 0.6) + 'px;display:flex;align-items:center;gap:' + Math.round(g * 0.7) + 'px;}',
    // Avatar chip: the vector icon sits in a small round token of its own,
    // tinted by embedded values (never a host variable — ADR-0002).
    '.chsh-av{display:inline-flex;align-items:center;justify-content:center;flex:none;width:1.7em;height:1.7em;border-radius:50%;',
    'border:1px solid ' + th.border + ';background:' + th.card + ';color:' + th.fg + ';}',
    '.chsh-ic{display:block;width:1.05em;height:1.05em;}',
    '.chsh-ts{font-weight:400;font-size:' + (fs * 0.74) + 'px;color:' + th.muted + ';}',
    // User bubble — a light, small-radius block with a narrow indent, so a
    // long PNG reads as a document rather than a stack of wide grey slabs.
    '.chsh-user .chsh-body{background:' + th.card + ';border:1px solid ' + th.border + ';border-radius:8px;',
    'padding:' + Math.round(fs * 0.6) + 'px ' + Math.round(fs * 0.8) + 'px;margin:0 ' + g + 'px;}',
    '.chsh-user .chsh-body>p:last-child{margin-bottom:0;}',
    '.chsh-asst{margin-top:' + g + 'px;}',
    '.chsh-asst .chsh-body>p:first-child{margin-top:0;}',
    '.chsh-body p{margin:0 0 ' + g + 'px;line-height:1.62;}',
    '.chsh-body h1,.chsh-body h2,.chsh-body h3,.chsh-body h4{margin:' + Math.round(g * 1.5) + 'px 0 ' + Math.round(g * 0.8) + 'px;line-height:1.3;font-weight:700;}',
    '.chsh-body h1{font-size:1.45em;}.chsh-body h2{font-size:1.28em;}.chsh-body h3{font-size:1.12em;}.chsh-body h4{font-size:1em;}',
    '.chsh-body h1:first-child,.chsh-body h2:first-child,.chsh-body h3:first-child,.chsh-body h4:first-child{margin-top:0;}',
    '.chsh-body ul,.chsh-body ol{margin:0 0 ' + g + 'px;padding-left:1.4em;}',
    '.chsh-body li{margin:2px 0;}',
    '.chsh-body li>p{margin:0 0 2px;}',
    '.chsh-body blockquote{border-left:3px solid ' + th.accent + ';background:' + th.codeBg + ';padding:6px 12px;',
    'margin:0 0 ' + g + 'px;border-radius:0 6px 6px 0;color:' + th.fg + ';}',
    '.chsh-body blockquote p{margin:0 0 4px;}',
    '.chsh-body blockquote p:last-child{margin-bottom:0;}',
    '.chsh-body hr{border:none;border-top:1px solid ' + th.border + ';margin:' + g + 'px 0;}',
    '.chsh-body a{color:' + th.accent + ';text-decoration:none;}',
    // Inline code keeps its own (deeper) tint plus a hairline, so a `code` span
    // reads as an object and not as a font change.
    '.chsh-body code{background:' + th.codeBg + ';border:1px solid ' + th.border + ';border-radius:5px;padding:2px 5px;font-size:0.9em;',
    'font-family:ui-monospace,"SF Mono","Cascadia Code","JetBrains Mono",Consolas,"Microsoft YaHei","PingFang SC","Noto Sans CJK SC",monospace;}',
    '.chsh-body pre{background:' + th.codeBg + ';border:1px solid ' + th.border + ';border-radius:8px;padding:10px 12px;margin:0 0 ' + g + 'px;',
    'white-space:pre-wrap;font-size:0.86em;line-height:1.5;',
    'font-family:ui-monospace,"SF Mono","Cascadia Code","JetBrains Mono",Consolas,"Microsoft YaHei","PingFang SC","Noto Sans CJK SC",monospace;}',
    '.chsh-body pre code{background:none;border:none;padding:0;font-size:inherit;}',
    '.chsh-body table{border-collapse:collapse;width:100%;margin:0 0 ' + g + 'px;font-size:0.92em;}',
    '.chsh-body th,.chsh-body td{border:1px solid ' + th.border + ';padding:6px 10px;text-align:left;vertical-align:top;}',
    '.chsh-body th{background:' + th.card + ';font-weight:700;}',
    '.chsh-body tbody tr:nth-child(even){background:' + th.card + ';}',
    '.chsh-tools{margin:' + Math.round(g * 0.8) + 'px 0 0;}',
    // Tool chip = vector wrench + name, same pill shape as before; the icon is
    // inline-flex so the glyph stays optically centred with the label.
    '.chsh-tool{display:inline-flex;align-items:center;gap:4px;background:' + th.card + ';border:1px solid ' + th.border + ';border-radius:999px;',
    'padding:2px 9px 2px 7px;margin:2px 6px 2px 0;font-size:' + (fs * 0.74) + 'px;color:' + th.muted + ';}',
    '.chsh-tool .chsh-ic{width:1.1em;height:1.1em;}',
    '.chsh-ph{color:' + th.muted + ';border:1px dashed ' + th.border + ';border-radius:6px;padding:0 6px;font-size:0.85em;}',
    '.chsh-img{max-width:100%;height:auto;border-radius:8px;margin:6px 0;display:block;}',
    // Footer rule: 2px so the artifact's end is legible on a long image.
    '.chsh-foot{margin-top:' + (g * 2) + 'px;padding-top:' + Math.round(g * 0.9) + 'px;border-top:2px solid ' + th.border + ';',
    'font-size:' + (fs * 0.72) + 'px;color:' + th.muted + ';line-height:1.7;}'
  ]
  // Syntax-highlight token colors (only present on fixed palettes; auto theme
  // exports keep plain code, matching the pre-highlight look).
  if (th.tok) {
    css.push(
      '.chsh-body .tok-kw{color:' + th.tok.kw + ';}',
      '.chsh-body .tok-str{color:' + th.tok.str + ';}',
      '.chsh-body .tok-com{color:' + th.tok.com + ';font-style:italic;}',
      '.chsh-body .tok-num{color:' + th.tok.num + ';}',
      '.chsh-body .tok-fn{color:' + th.tok.fn + ';}'
    )
  }
  return css.join('')
}

// Role / tool icons for the export markup, drawn as inline SVG paths.
// Why vectors and not emoji: the artifact is opened where no host is present,
// so the glyph has to travel inside the file — emoji render as colour bitmaps
// that differ per OS and cannot be tinted, and an icon font would need a
// network/webfont dependency (spec #13 story 21 + 25). `viewBox` + `currentColor`
// mean size and colour come from the concrete values exportCss embeds
// (ADR-0002: no host variable may reach the artifact), and every icon is
// 24×24 stroke-drawn so the set reads as one family.
// `xmlns` is mandatory, not decoration: the PNG pipeline nests this markup
// inside an SVG <foreignObject>, which is parsed as XML, where a nested <svg>
// would otherwise inherit the XHTML namespace and paint nothing at all.
const ICON_ATTRS = 'xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" class="chsh-ic"' +
  ' fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"'
const ICON_PATHS = {
  // person: head + shoulders
  user: '<circle cx="12" cy="8" r="4"/><path d="M4.5 20.5c0-3.9 3.4-6.2 7.5-6.2s7.5 2.3 7.5 6.2"/>',
  // bot: antenna + head box + two eyes
  asst: '<path d="M12 7.1V4.9"/><circle cx="12" cy="3.7" r="1.2" fill="currentColor" stroke="none"/>' +
    '<rect x="4" y="7.1" width="16" height="13.2" rx="3.2"/><path d="M9.2 12.3v2.4M14.8 12.3v2.4"/>',
  // wrench: outline, drawn with strokes so it stays legible at chip size
  tool: '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>'
}
// `ICON_PATHS.tool` is deliberately NOT the fallback: callers only ever pass
// user/asst/tool, so an unknown kind is a typo, and borrowing the wrench
// would hide it (#19 review item 1). Unknown → neutral dot: still a valid
// inline SVG, but obviously not a role glyph.
const NEUTRAL_DOT = '<circle cx="12" cy="12" r="4" fill="currentColor" stroke="none"/>'
function chshIcon (kind) {
  return '<svg ' + ICON_ATTRS + '>' + (ICON_PATHS[kind] || NEUTRAL_DOT) + '</svg>'
}

// Turn header: avatar chip + timestamp. One helper, because the PNG pager
// re-emits the same header for every fragment it splits out of a long turn.
// The chip carries exactly the one styled class — role suffixes had no rules
// in exportCss and only invited dead-CSS drift (#19 item 2).
function whoXhtml (role, ts) {
  return '<div class="chsh-who"><span class="chsh-av">' + chshIcon(role) + '</span>' +
    (ts ? '<span class="chsh-ts">' + fmtTs(ts) + '</span>' : '') + '</div>'
}

// Per-part renderers. A turn is exported as up to three visual parts (user
// bubble, assistant replies, tool chips); the PNG pager can place parts on
// different pages and even split one giant reply across pages, while
// turnXhtml (HTML export) keeps composing them exactly as before.
function userXhtml (turn, opt) {
  if (!turn.user || !turn.user.text) return ''
  return '<div class="chsh-user">' + whoXhtml('user', turn.user.ts) +
    '<div class="chsh-body">' + mdToXhtml(turn.user.text, { images: opt.images }) + '</div></div>'
}

function asstXhtml (a, opt) {
  return '<div class="chsh-asst">' + whoXhtml('asst', a.ts) +
    '<div class="chsh-body">' + mdToXhtml(a.text, { images: opt.images }) + '</div></div>'
}

function toolsXhtml (turn) {
  if (!turn.tools.length) return ''
  return '<div class="chsh-tools">' + turn.tools.map(t =>
    '<span class="chsh-tool">' + chshIcon('tool') + esc(t.name) + '</span>').join('') + '</div>'
}

// One turn → XHTML fragment (used by HTML export; the PNG pager uses parts).
function turnXhtml (turn, opt, th) {
  let s = '<div class="chsh-turn" data-turn="' + turn.id + '">'
  s += userXhtml(turn, opt)
  // full === false → keep only the final assistant reply, drop tool chips
  const assts = opt.full === false && turn.asst.length ? [turn.asst[turn.asst.length - 1]] : turn.asst
  for (const a of assts) s += asstXhtml(a, opt)
  if (opt.tools && opt.full !== false) s += toolsXhtml(turn)
  return s + '</div>'
}

// One turn → JSON-safe object. Honors the same share-scope rules as the other
// exports: full === false keeps only the final assistant reply, tools=false
// drops tool calls. Pure so it can be unit-tested from the extracted CORE.
function turnJson (turn, opt) {
  const assts = opt.full === false ? turn.asst.slice(-1) : turn.asst
  return {
    id: turn.id,
    user: turn.user ? { text: turn.user.text, ts: turn.user.ts || null } : null,
    assistant: assts.map(a => ({ text: a.text, ts: a.ts || null })),
    tools: (opt.tools && opt.full !== false)
      ? turn.tools.map(x => ({ name: x.name, context: x.ctx || '' }))
      : []
  }
}

function exportJson (turns, meta, title, opt) {
  const payload = {
    title: title || '',
    exportedAt: new Date().toISOString(),
    meta: opt.meta === false ? null : (buildMetaLine(meta) || null),
    shareFull: opt.full !== false,
    includeTools: !!(opt.tools && opt.full !== false),
    turns: turns.map(x => turnJson(x, opt))
  }
  return JSON.stringify(payload, null, 2)
}

// -- syntax highlighting (dependency-free, conservative) ----------------------
// Tokenizes a small set of common languages into four token classes. Emits
// XHTML spans (.tok-kw/.tok-str/.tok-com/.tok-num) with all content escaped.
// Unknown / missing languages fall back to plain esc() — never worse than the
// pre-highlight behavior. Oversized blocks skip highlighting so the SVG
// foreignObject rasterizer (15s timeout) can't be pushed over the edge.
const HL_MAX_LEN = 10240

const HL_LANGS = {
  js: {
    lineComment: ['//'], blockComment: [['/*', '*/']],
    kw: /\b(?:const|let|var|function|return|if|else|for|while|do|switch|case|break|continue|new|class|extends|super|this|typeof|instanceof|in|of|try|catch|finally|throw|async|await|yield|import|from|export|default|delete|void|null|undefined|true|false|static|get|set|interface|type|enum|implements|readonly|public|private|protected|namespace|declare|as|satisfies|keyof)\b/g,
    num: /\b(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?)\b/g
  },
  py: {
    lineComment: ['#'],
    kw: /\b(?:def|return|if|elif|else|for|while|break|continue|class|import|from|as|with|try|except|finally|raise|lambda|pass|global|nonlocal|assert|yield|del|in|is|not|and|or|None|True|False|async|await|self|match|case)\b/g,
    num: /\b(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?)\b/g
  },
  sh: {
    lineComment: ['#'],
    kw: /\b(?:if|then|else|elif|fi|for|while|do|done|case|esac|function|return|local|export|source|set|unset|shift|exit|echo|cd|read)\b/g,
    num: /\b\d+\b/g
  },
  css: {
    lineComment: [], blockComment: [['/*', '*/']],
    kw: /(?:^|[\s{;])(@[\w-]+)(?=\s|{|:)/g,
    num: /-?\b\d+(?:\.\d+)?(?:px|em|rem|%|vh|vw|s|ms|deg|fr)?\b/g
  }
}
// alias map → canonical language key
const HL_ALIAS = {
  javascript: 'js', jsx: 'js', mjs: 'js', cjs: 'js', node: 'js',
  ts: 'js', typescript: 'js', tsx: 'js',
  python: 'py', py3: 'py', python3: 'py',
  bash: 'sh', shell: 'sh', zsh: 'sh', console: 'sh',
  json: null, // JSON handled separately
  html: null, xml: null, // markup handled separately
  stylesheet: 'css'
}

function hlEscape (s) { return esc(s) }

// Split source into [comment, string, rest] segments preserving order; the
// caller highlights keywords/numbers only inside `rest`.
function hlSegment (code, langKey) {
  const spec = HL_LANGS[langKey]
  const segs = []
  let i = 0
  const n = code.length
  let buf = ''
  const flush = () => { if (buf) { segs.push({ kind: 'rest', text: buf }); buf = '' } }
  while (i < n) {
    let matched = false
    // block comments
    for (const [open, close] of (spec.blockComment || [])) {
      if (code.startsWith(open, i)) {
        flush()
        const end = code.indexOf(close, i + open.length)
        const stop = end === -1 ? n : end + close.length
        segs.push({ kind: 'com', text: code.slice(i, stop) })
        i = stop; matched = true; break
      }
    }
    if (matched) continue
    // line comments
    let lc = null
    for (const tok of (spec.lineComment || [])) if (code.startsWith(tok, i)) { lc = tok; break }
    if (lc) {
      flush()
      let end = code.indexOf('\n', i)
      if (end === -1) end = n
      segs.push({ kind: 'com', text: code.slice(i, end) })
      i = end; continue
    }
    // strings: '…"…"…' with backslash escapes
    const ch = code[i]
    if (ch === '"' || ch === "'" || (ch === '`' && langKey === 'js')) {
      flush()
      let j = i + 1
      while (j < n) {
        if (code[j] === '\\') { j += 2; continue }
        if (code[j] === ch) { j++; break }
        if (ch !== '`' && code[j] === '\n') break // unterminated single-line string
        j++
      }
      segs.push({ kind: 'str', text: code.slice(i, j) })
      i = j; continue
    }
    buf += ch; i++
  }
  flush()
  return segs
}

// Highlight one `rest` segment: keywords first, then numbers — numbers must
// not re-match inside already-emitted spans, so each pass splices the text.
function hlRest (text, spec) {
  let out = [{ hl: null, text }]
  const apply = (re, cls) => {
    const next = []
    for (const part of out) {
      if (part.hl) { next.push(part); continue }
      let last = 0
      const s = part.text
      re.lastIndex = 0
      let m
      while ((m = re.exec(s))) {
        if (m.index > last) next.push({ hl: null, text: s.slice(last, m.index) })
        next.push({ hl: cls, text: m[0] })
        last = m.index + m[0].length
        if (m[0].length === 0) re.lastIndex++
      }
      if (last < s.length) next.push({ hl: null, text: s.slice(last) })
    }
    out = next
  }
  apply(spec.kw, 'tok-kw')
  apply(spec.num, 'tok-num')
  return out
}

function highlightCode (code, lang) {
  const raw = String(code == null ? '' : code)
  const key = String(lang || '').trim().toLowerCase()
  const canonical = Object.prototype.hasOwnProperty.call(HL_ALIAS, key) ? HL_ALIAS[key] : (HL_LANGS[key] ? key : undefined)
  if (raw.length > HL_MAX_LEN) return esc(raw)
  if (key === 'json') {
    // JSON: strings/numbers via a strict pass over the whole text.
    const out = []
    const re = /"(?:[^"\\]|\\.)*"\s*:|"(?:[^"\\]|\\.)*"|-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b|\b(?:true|false|null)\b/g
    let last = 0, m
    while ((m = re.exec(raw))) {
      if (m.index > last) out.push(esc(raw.slice(last, m.index)))
      const t = m[0]
      const cls = t.startsWith('"') ? (t.trimEnd().endsWith(':') ? 'tok-fn' : 'tok-str') : (m[0] === 'true' || m[0] === 'false' || m[0] === 'null' ? 'tok-kw' : 'tok-num')
      out.push('<span class="' + cls + '">' + esc(t) + '</span>')
      last = m.index + t.length
    }
    out.push(esc(raw.slice(last)))
    return out.join('')
  }
  if (key === 'html' || key === 'xml') {
    // Tags and comments only — attributes left plain (no HTML parser here).
    const out = []
    const re = /<!--[\s\S]*?-->|<\/?[\w:-]+(?:\s+[^<>]*?)?\/?>/g
    let last = 0, m
    while ((m = re.exec(raw))) {
      if (m.index > last) out.push(esc(raw.slice(last, m.index)))
      const t = m[0]
      const cls = t.startsWith('<!--') ? 'tok-com' : 'tok-kw'
      out.push('<span class="' + cls + '">' + esc(t) + '</span>')
      last = m.index + t.length
    }
    out.push(esc(raw.slice(last)))
    return out.join('')
  }
  if (!canonical) return esc(raw)
  const spec = HL_LANGS[canonical]
  const segs = hlSegment(raw, canonical)
  const out = []
  for (const seg of segs) {
    if (seg.kind === 'com') out.push('<span class="tok-com">' + esc(seg.text) + '</span>')
    else if (seg.kind === 'str') out.push('<span class="tok-str">' + esc(seg.text) + '</span>')
    else for (const part of hlRest(seg.text, spec)) {
      out.push(part.hl ? '<span class="' + part.hl + '">' + esc(part.text) + '</span>' : esc(part.text))
    }
  }
  return out.join('')
}

// Range selection for the gutter drag. Pure so it can be unit-tested.
// currentSel: null (= all selected) or a Set of turn ids. Returns a new Set
// covering turns[fromId..toId] inclusive; fromId > toId is normalized.
function applyRangeSelection (currentSel, allIds, fromId, toId) {
  const lo = Math.min(fromId, toId)
  const hi = Math.max(fromId, toId)
  return new Set(allIds.filter(id => id >= lo && id <= hi))
}

// -- oversize-turn splitting + minimal PDF writer (pure, CORE-tested) ---------
// A single reply taller than one PNG page (huge log dumps are the classic
// case) must be split across pages, or its page exceeds Chromium's 16384
// device-px GPU-texture cap and renders partially/blank — silently.
//
// splitLongText splits markdown into well-formed chunks: fenced code blocks
// are atomic unless themselves oversized (then the INNER lines are sliced and
// each slice re-wrapped in the same fence), plain groups split on lines, and
// even a single monstrous line is char-cut as a last resort. `fits(chunk)`
// is the caller's measured height predicate.
function mdBlocks (text) {
  const lines = String(text == null ? '' : text).replace(/\r\n/g, '\n').split('\n')
  const blocks = []
  let i = 0
  while (i < lines.length) {
    const fence = lines[i].match(/^\s*(```|~~~)\s*(\S*)\s*$/)
    if (fence) {
      const closeRe = new RegExp('^\\s*' + fence[1] + '\\s*$')
      const inner = []
      i++
      while (i < lines.length && !closeRe.test(lines[i])) { inner.push(lines[i]); i++ }
      if (i < lines.length) i++ // consume closing fence; unterminated → content only
      blocks.push({ fence: fence[1], lang: fence[2] || '', lines: inner })
    } else {
      const buf = [lines[i]]
      i++
      while (i < lines.length && !/^\s*(```|~~~)\s*\S*\s*$/.test(lines[i])) { buf.push(lines[i]); i++ }
      blocks.push({ fence: null, lang: '', lines: buf })
    }
  }
  return blocks
}

function binaryMax (lo, hi, ok) {
  let best = lo
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (ok(mid)) { best = mid; lo = mid + 1 } else hi = mid - 1
  }
  return best
}

function splitLongText (text, fits) {
  const t = String(text == null ? '' : text)
  if (!t) return [t]
  if (fits(t)) return [t]
  const chunks = []
  let cur = []
  const flush = () => { if (cur.length) { chunks.push(cur.join('\n')); cur = [] } }
  const wrapFence = inner => (inner.length ? '```' + '\n' : '') + inner.join('\n') + (inner.length ? '\n```' : '')
  for (const b of mdBlocks(t)) {
    const lines = b.fence ? [b.fence + (b.lang ? ' ' + b.lang : ''), ...b.lines, b.fence] : b.lines
    const cand = (cur.length ? cur.join('\n') + '\n' : '') + lines.join('\n')
    if (fits(cand)) { for (const ln of lines) cur.push(ln); continue }
    flush()
    if (fits(lines.join('\n'))) { for (const ln of lines) cur.push(ln); continue }
    // the block alone exceeds a page — split inside it
    if (b.fence) {
      const full = inner => '```\n' + inner.join('\n') + '\n```'
      let i = 0
      while (i < b.lines.length) {
        const take = binaryMax(1, b.lines.length - i, n => fits(full(b.lines.slice(i, i + n))))
        if (take === 1 && !fits(full([b.lines[i]]))) {
          // giant single line inside a fence — char-cut, re-wrapped per slice
          let s = b.lines[i]
          while (s.length) {
            const cut = binaryMax(1, s.length, n => fits(full([s.slice(0, n)])))
            chunks.push(full([s.slice(0, cut)]))
            s = s.slice(cut)
          }
          i++
        } else { chunks.push(full(b.lines.slice(i, i + take))); i += take }
      }
    } else {
      let i = 0
      while (i < b.lines.length) {
        const take = binaryMax(1, b.lines.length - i, n => fits(b.lines.slice(i, i + n).join('\n')))
        if (take === 1 && !fits(b.lines[i])) {
          // single line still too tall — char-cut (one wrapped giant line)
          let s = b.lines[i]
          while (s.length) {
            const cut = binaryMax(1, s.length, n => fits(s.slice(0, n)))
            chunks.push(s.slice(0, cut))
            s = s.slice(cut)
          }
          i++
        } else { chunks.push(b.lines.slice(i, i + take).join('\n')); i += take }
      }
    }
  }
  flush()
  return chunks.length ? chunks : [t]
}

// Minimal dependency-free PDF writer: every page embeds one JPEG (DCTDecode)
// full-bleed, so "PDF" is a direct download instead of routing the user
// through the print dialog. Structure-only, ASCII objects + raw JPEG bytes.
function buildPdfFromJpegs (pages) {
  const latin1 = s => { const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i) & 0xff; return u }
  const parts = []
  let off = 0
  const offs = {}
  const push = p => { const u = typeof p === 'string' ? latin1(p) : p; parts.push(u); off += u.length }
  push('%PDF-1.4\n%\u00e2\u00e3\u00cf\u00d3\n')
  const n = pages.length
  const obj = i => 3 + 3 * i // page / +1 image / +2 content stream
  offs[1] = off
  push('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n')
  offs[2] = off
  push('2 0 obj\n<< /Type /Pages /Kids [' + pages.map((_, i) => obj(i) + ' 0 R').join(' ') + '] /Count ' + n + ' >>\nendobj\n')
  pages.forEach((p, i) => {
    const wPt = Math.round(p.wPx * 0.75 * 100) / 100 // 96dpi px → pt, 1:1 crispness
    const hPt = Math.round(p.hPx * 0.75 * 100) / 100
    const pn = obj(i); const imn = pn + 1; const cn = pn + 2
    offs[pn] = off
    push(pn + ' 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + wPt + ' ' + hPt + ']' +
      ' /Resources << /XObject << /Im' + i + ' ' + imn + ' 0 R >> >> /Contents ' + cn + ' 0 R >>\nendobj\n')
    offs[imn] = off
    push(imn + ' 0 obj\n<< /Type /XObject /Subtype /Image /Width ' + p.wPx + ' /Height ' + p.hPx +
      ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ' + p.bytes.length + ' >>\nstream\n')
    push(p.bytes)
    push('\nendstream\nendobj\n')
    const content = 'q ' + wPt + ' 0 0 ' + hPt + ' 0 0 cm /Im' + i + ' Do Q'
    offs[cn] = off
    push(cn + ' 0 obj\n<< /Length ' + content.length + ' >>\nstream\n' + content + '\nendstream\nendobj\n')
  })
  const xrefAt = off
  let x = 'xref\n0 ' + (3 + 3 * n) + '\n0000000000 65535 f \n'
  for (let i = 1; i < 3 + 3 * n; i++) x += String(offs[i]).padStart(10, '0') + ' 00000 n \n'
  x += 'trailer\n<< /Size ' + (3 + 3 * n) + ' /Root 1 0 R >>\nstartxref\n' + xrefAt + '\n%%EOF'
  push(x)
  const out = new Uint8Array(off)
  let at = 0
  for (const u of parts) { out.set(u, at); at += u.length }
  return out
}

function svgWrap (bodyHtml, width, height, css, th) {
  return '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + height + '">' +
    '<foreignObject width="100%" height="100%">' +
    '<div xmlns="http://www.w3.org/1999/xhtml"><style>' + css + '</style>' +
    '<div class="chsh-wrap" style="width:' + width + 'px;background:' + th.bg + ';">' + bodyHtml + '</div>' +
    '</div></foreignObject></svg>'
}

function slugTitle (s) {
  const t = String(s || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim()
  return (t || 'conversation').slice(0, 48)
}

const PAGE_MAX = 7900 // CSS px per PNG page (x2 DPR = 15800, under the 16384 GPU-texture cap)
const PAGE_HEAD = 160 // first-page headroom for the title + meta header
const RASTER_SLACK = 240 // headroom over the measured height; cropped back after raster

// App-stylesheet-proof measurement. A plain offscreen div inherits Hermes'
// global stylesheets (resets, line-height overrides), but the SVG raster
// sees ONLY exportCss — the drift compounds over long pages and used to
// clip the tail of the export. A closed shadow root with `all:initial` on
// the host gives the measurement exactly the style environment the SVG
// rasterizer has. (SLACK + bottom-crop in pageToPng absorbs any residue.)
function makeIsoHolder (width) {
  const host = document.createElement('div')
  host.style.cssText = 'all:initial;display:block;position:fixed;left:-20000px;top:0;visibility:hidden;z-index:-1;width:' + width + 'px;'
  const root = host.attachShadow({ mode: 'closed' })
  const style = document.createElement('style')
  const holder = document.createElement('div')
  holder.className = 'chsh-wrap'
  holder.style.cssText = 'width:' + width + 'px;'
  root.appendChild(style)
  root.appendChild(holder)
  document.body.appendChild(host)
  return { host, style, holder }
}

function fragWithCss (turn, th, opt) {
  return turnXhtml(turn, { images: false, tools: opt.tools, full: opt.full }, th)
}

// Fragment-based pager. Turns are decomposed into parts (user bubble / each
// assistant reply / tool chips); parts are measured offscreen, oversized
// single replies are split into well-formed markdown chunks (splitLongText),
// and everything is packed greedily under PAGE_MAX. A page is an array of
// pre-rendered XHTML fragments. Without the splitting, one reply taller than
// a page used to overflow the 16384 device-px canvas cap and render truncated.
function buildPages (turns, th, opt) {
  const optI = { images: false, tools: opt.tools, full: opt.full }
  const iso = makeIsoHolder(opt.width)
  const { holder } = iso
  iso.style.textContent = exportCss(th, opt)
  try {
    const measure = inner => {
      holder.innerHTML = '<div class="chsh-pad"><div class="chsh-turn">' + inner + '</div></div>'
      return Math.ceil(holder.firstChild.firstChild.getBoundingClientRect().height) + 22
    }
    // 1) atomic fragments
    const raw = []
    for (const turn of turns) {
      if (turn.user && turn.user.text) raw.push({ kind: 'user', turn })
      const assts = opt.full === false && turn.asst.length ? [turn.asst[turn.asst.length - 1]] : turn.asst
      for (const a of assts) raw.push({ kind: 'asst', turn, a })
      if (opt.tools && opt.full !== false && turn.tools.length) raw.push({ kind: 'tools', turn })
    }
    const partXhtml = f => f.kind === 'user' ? userXhtml(f.turn, optI)
      : f.kind === 'asst' ? asstXhtml(f.a, optI) : toolsXhtml(f.turn)
    // 2) split any fragment taller than a page (tool-chip rows are never split)
    const frags = []
    for (const f of raw) {
      const h = measure(partXhtml(f))
      if (h <= PAGE_MAX - 80 || f.kind === 'tools') { frags.push({ html: partXhtml(f), h }); continue }
      const text = f.kind === 'user' ? f.turn.user.text : f.a.text
      const ts = f.kind === 'user' ? f.turn.user.ts : f.a.ts
      const wrap = (s, first) => {
        const open = f.kind === 'user'
          ? '<div class="chsh-user">' + whoXhtml('user', first ? ts : 0) + '<div class="chsh-body">'
          : '<div class="chsh-asst">' + whoXhtml('asst', first ? ts : 0) + '<div class="chsh-body">'
        return open + mdToXhtml(s, { images: false }) + '</div></div>'
      }
      const slices = splitLongText(text, s => measure(wrap(s, true)) <= PAGE_MAX - 120)
      slices.forEach((s, i) => frags.push({ html: wrap(s, i === 0), h: measure(wrap(s, i === 0)) }))
    }
    // 3) greedy pack (first page reserves header headroom)
    const pages = []
    let cur = [], acc = 0
    for (const fr of frags) {
      const budget = (pages.length === 0 ? PAGE_MAX - PAGE_HEAD : PAGE_MAX) - 22
      if (cur.length && acc + fr.h > budget) { pages.push(cur); cur = []; acc = 0 }
      cur.push(fr.html); acc += fr.h
    }
    if (cur.length) pages.push(cur)
    return pages
  } finally {
    iso.host.remove()
  }
}

function loadSvgImage (svg, width) {
  // MUST be a data: URL, not blob:. Chromium taints the canvas when the drawn
  // image is an SVG (with foreignObject) loaded from a blob: URL — toBlob then
  // throws "Tainted canvases may not be exported". Data URLs keep the image
  // origin-clean. Pages are capped at PAGE_MAX CSS px, so the percent-encoded
  // URL stays far below any practical data-URL limit.
  return new Promise((resolve, reject) => {
    const img = new Image()
    const to = setTimeout(() => reject(new Error('svg-render-timeout')), 15000)
    img.onload = () => { clearTimeout(to); resolve(img) }
    img.onerror = () => { clearTimeout(to); reject(new Error('svg-render-failed')) }
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)
  })
}

async function pageToPng (parts, th, opt) {
  const headHtml = (opt.title ? '<div class="chsh-title">' + esc(opt.title) + '</div>' : '') +
    (opt.metaLine ? '<div class="chsh-meta">' + esc(opt.metaLine) + '</div>' : '')
  const body = '<div class="chsh-pad">' + headHtml + parts.join('') +
    '<div class="chsh-foot">Hermes · ' + esc(fmtTs(Date.now() / 1000)) +
    (opt.metaLine ? '<br/>' + esc(opt.metaLine) : '') + '</div></div>'
  // one measurement pass in the isolated (app-CSS-proof) holder
  const iso = makeIsoHolder(opt.width)
  iso.style.textContent = exportCss(th, opt)
  let height
  try { iso.holder.innerHTML = body; height = Math.ceil(iso.holder.getBoundingClientRect().height) } finally { iso.host.remove() }
  // Rasterize with SLACK headroom, then crop to the true painted bottom.
  // Residual measure-vs-raster drift (rounding, font fallback differences)
  // used to clip the tail inside the foreignObject on long pages.
  const dpr = 2
  const rasterH = Math.min(height + RASTER_SLACK, 8100) // ×2 DPR stays under the 16384 GPU cap
  const svg = svgWrap(body, opt.width, rasterH, exportCss(th, opt), th)
  const img = await loadSvgImage(svg, opt.width)
  const canvas = document.createElement('canvas')
  canvas.width = opt.width * dpr
  canvas.height = rasterH * dpr
  const ctx = canvas.getContext('2d')
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.fillStyle = th.bg
  ctx.fillRect(0, 0, opt.width, rasterH)
  ctx.drawImage(img, 0, 0, opt.width, rasterH)
  // Taint probe: toBlob on a tainted canvas throws a bare SecurityError;
  // name the actual cause (a non-origin-clean SVG source) instead.
  try { ctx.getImageData(0, 0, 1, 1) } catch (e) { throw new Error('canvas-tainted-svg-source') }
  // bottom-up band scan for the last painted row (bg = solid th.bg)
  const bgc = parseCssRgba(th.bg) || { r: 255, g: 255, b: 255 }
  const isBgRow = (data, w, y) => {
    for (let x = 0; x < w; x += 2) {
      const i = (y * w + x) * 4
      if (data[i + 3] !== 0 && (Math.abs(data[i] - bgc.r) > 8 || Math.abs(data[i + 1] - bgc.g) > 8 || Math.abs(data[i + 2] - bgc.b) > 8)) return false
    }
    return true
  }
  let contentBottom = height // assume measured height when everything is bg
  const BAND = 256 // device px per scan band
  scan: for (let y1 = canvas.height; y1 > 0; y1 -= BAND) {
    const y0 = Math.max(0, y1 - BAND)
    const data = ctx.getImageData(0, y0, canvas.width, y1 - y0).data
    for (let y = y1 - y0 - 1; y >= 0; y--) {
      if (!isBgRow(data, canvas.width, y)) { contentBottom = Math.ceil((y0 + y + 1) / dpr); break scan }
    }
  }
  const finalH = Math.max(1, Math.min(rasterH, contentBottom + 8))
  let out = canvas
  if (finalH < rasterH) {
    out = document.createElement('canvas')
    out.width = canvas.width; out.height = finalH * dpr
    out.getContext('2d').drawImage(canvas, 0, 0)
  }
  const blob = await new Promise(res => out.toBlob(res, 'image/png'))
  if (!blob) throw new Error('png-encode-failed')
  const jpeg = await new Promise(res => out.toBlob(res, 'image/jpeg', 0.92))
  if (!jpeg) throw new Error('jpeg-encode-failed')
  return { blob, jpeg, height: finalH, wDev: opt.width * dpr, hDev: finalH * dpr }
}
// -- session meta (model / thinking level / cache / speed / Hermes version) ---
// Pure helpers: normalizeSessionInfo maps the `session.info` RPC payload,
// buildMetaLine renders one English line for page + exports. Fields the gateway
// omits (archived session, no latency data) are omitted here too — never faked.
function normalizeSessionInfo (info) {
  if (!info || typeof info !== 'object') return null
  const u = info.usage || {}
  return {
    model: String(info.model || u.model || ''), provider: String(info.provider || ''),
    effort: String(info.reasoning_effort_wire || info.reasoning_effort || ''),
    cacheHitPct: Number.isFinite(u.cache_hit_pct) ? u.cache_hit_pct : null,
    avgTps: Number.isFinite(u.avg_tps) ? u.avg_tps : null,
    totalTokens: Number.isFinite(u.total) ? u.total : null,
    version: String(info.version || ''), releaseDate: String(info.release_date || '')
  }
}

function buildMetaLine (m) {
  if (!m) return ''
  const b = []
  if (m.model) b.push(m.provider ? m.model + ' @ ' + m.provider : m.model)
  if (m.effort && m.effort !== 'none') b.push('thinking: ' + m.effort)
  if (m.cacheHitPct != null) b.push('cache hit: ' + m.cacheHitPct + '%')
  if (m.avgTps != null) b.push(m.avgTps + ' tok/s')
  if (m.totalTokens) b.push(m.totalTokens.toLocaleString('en-US') + ' tokens')
  if (m.version) b.push('Hermes ' + m.version)
  return b.join('  ·  ')
}

// Flatten a possibly-translucent CSS color over an opaque base. The macOS app
// theme tokens (--card, --background) can carry alpha for window vibrancy;
// a dialog over page text needs solid paint, so composite first.
function parseCssRgba (s) {
  const str = String(s == null ? '' : s).trim()
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(str)
  if (hex) {
    let h = hex[1]
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2]
    return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16), a: 1 }
  }
  const rgb = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i.exec(str)
  if (rgb) {
    const a = rgb[4] == null ? 1 : (String(rgb[4]).endsWith('%') ? parseFloat(rgb[4]) / 100 : parseFloat(rgb[4]))
    return { r: +rgb[1], g: +rgb[2], b: +rgb[3], a: Number.isFinite(a) ? Math.min(1, Math.max(0, a)) : 1 }
  }
  // getComputedStyle serializes color-mix / chain results in the sRGB space as
  // `color(srgb r g b / a)` with 0..1 floats (Chromium ≥ the app's Electron).
  // Missing this made the auto-theme probe reject real dark-theme values and
  // fall back to the light palette — light bg + real dark blocks in one export.
  const srgb = /^color\(\s*srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+))?\s*\)$/i.exec(str)
  if (srgb) {
    const c255 = v => Math.round(Math.min(255, Math.max(0, parseFloat(v) * 255)))
    const a = srgb[4] == null ? 1 : parseFloat(srgb[4])
    return { r: c255(srgb[1]), g: c255(srgb[2]), b: c255(srgb[3]), a: Number.isFinite(a) ? Math.min(1, Math.max(0, a)) : 1 }
  }
  return null
}

function solidColor (color, over) {
  const c = parseCssRgba(color)
  const o = parseCssRgba(over)
  if (!c) return o ? color : '#ffffff'
  if (c.a >= 1 || !o) return 'rgb(' + Math.round(c.r) + ',' + Math.round(c.g) + ',' + Math.round(c.b) + ')'
  const m = (x, y) => Math.round(x * c.a + y * (1 - c.a))
  return 'rgb(' + m(c.r, o.r) + ',' + m(c.g, o.g) + ',' + m(c.b, o.b) + ')'
}

// Fixed export palettes for theme override. Structure mirrors snapshotTheme();
// hand-calibrated for readability when the app theme itself is unusable (e.g.
// dark app + light share for group chats). Exported code-token colors are
// carried here too so PNG, HTML and PDF stay consistent in both modes.
function fixedThemePalette (mode) {
  const light = {
    bg: '#ffffff', fg: '#1a1a1a', card: '#f6f6f6', border: 'rgba(0,0,0,0.14)',
    accent: '#2563eb', muted: '#6b7280', codeBg: '#eceff3',
    tok: { kw: '#7c3aed', str: '#16a34a', com: '#9ca3af', num: '#ea580c', fn: '#2563eb' }
  }
  const dark = {
    bg: '#1e1f22', fg: '#e6e6e6', card: '#2a2b2f', border: 'rgba(255,255,255,0.16)',
    accent: '#60a5fa', muted: '#9ca3af', codeBg: '#2b2d33',
    tok: { kw: '#c4b5fd', str: '#86efac', com: '#6b7280', num: '#fdba74', fn: '#93c5fd' }
  }
  return mode === 'dark' ? dark : light
}

// Theme resolution for exports: 'auto' snapshots the live app theme (no tok —
// token colors are only provided by fixed palettes), fixed modes return the
// hand-calibrated palette. All export paths must go through this.
function resolveTheme (mode, liveTheme) {
  if (mode === 'light' || mode === 'dark') return fixedThemePalette(mode)
  return liveTheme || fixedThemePalette('light')
}

function isDarkColor (color) {
  const c = parseCssRgba(color)
  if (!c) return false
  return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b < 140
}

// Merge PNG pages into one tall image. Chromium canvas caps: side <= 65535,
// area <= 268,435,456 px2. Returns null when over cap (caller falls back to
// page-by-page downloads) — one download always beats three blocked ones,
// because Electron silently drops every auto-download after the first.
async function stitchPngs (blobs) {
  const urls = []
  try {
    const imgs = []
    for (const b of blobs) {
      const u = URL.createObjectURL(b); urls.push(u)
      const im = await new Promise((res, rej) => {
        const i = new Image()
        i.onload = () => res(i)
        i.onerror = () => rej(new Error('page-decode-failed'))
        i.src = u
      })
      imgs.push(im)
    }
    const W = imgs[0].width
    const H = imgs.reduce((s, i) => s + i.height, 0)
    if (H > 65500 || W * H > 268000000) return null
    const c = document.createElement('canvas')
    c.width = W; c.height = H
    const g = c.getContext('2d')
    let y = 0
    for (const i of imgs) { g.drawImage(i, 0, y); y += i.height }
    return await new Promise(res => c.toBlob(res, 'image/png'))
  } finally { urls.forEach(u => URL.revokeObjectURL(u)) }
}
// ==== CORE END ====

// -- stores ------------------------------------------------------------------
const turnsAtom = atom([])
const stateAtom = atom({ loading: false, error: '', title: '', sid: '', total: 0 })
const metaAtom = atom(null)
const selAtom = atom(null) // null = all selected; Set-arrays of turn ids otherwise
const expAtom = atom(new Set()) // turn ids expanded (showing middle replies + tools) in the picker UI
const qAtom = atom('') // search query
const navAtom = atom({ ids: [], at: -1 }) // search hits (turn ids) + current position
const activeAtom = atom(null) // turn id highlighted by search/gutter jump
const askAtom = atom(null) // { blobs: Blob[], reason: string } — copy failed/impossible, ask the user
const optAtom = atom({ width: 880, scale: 1, tools: true, ts: true, full: true, theme: 'auto', meta: true })
const PrefsKey = 'hermes-chat-share:prefs'
// Opt-in diagnostics (toolbar toggle). Off by default; when on, every
// session.history attempt logs the route, the id and the outcome — exactly the
// evidence issue #21 could not capture. Never logs message bodies.
const DebugKey = 'hermes-chat-share:debug'
const debugAtom = atom(false)

// Preference persistence. Silent no-op when localStorage is unavailable
// (policy-cleared storage must never break the export features).
function loadPrefs () {
  try {
    debugOn = localStorage.getItem(DebugKey) === '1'
    debugAtom.set(debugOn)
  } catch (e) { debugOn = false }
  try {
    const raw = localStorage.getItem(PrefsKey)
    if (!raw) return
    const p = JSON.parse(raw)
    const cur = optAtom.get()
    const next = { ...cur }
    for (const k of ['width', 'scale', 'tools', 'full', 'theme', 'meta']) {
      if (p[k] !== undefined) next[k] = p[k]
    }
    // Guard against a stale/poisoned store: only accept known enum values.
    if (!['auto', 'light', 'dark'].includes(next.theme)) next.theme = 'auto'
    if (![680, 880, 1080].includes(next.width)) next.width = 880
    if (![0.85, 1, 1.2].includes(next.scale)) next.scale = 1
    optAtom.set(next)
  } catch (e) { /* corrupt or blocked storage — keep defaults */ }
}

function setDebug (on) {
  debugOn = Boolean(on)
  debugAtom.set(debugOn)
  try { localStorage.setItem(DebugKey, debugOn ? '1' : '0') } catch (e) { /* storage blocked — session-only */ }
}

function savePrefs () {
  try {
    const { width, scale, tools, full, theme, meta } = optAtom.get()
    localStorage.setItem(PrefsKey, JSON.stringify({ width, scale, tools, full, theme, meta }))
  } catch (e) { /* storage unavailable — settings just don't persist */ }
}

// Resolved theme for the current export, honoring the override. All export
// paths call this instead of snapshotTheme directly.
function exportTheme () {
  const mode = optAtom.get().theme || 'auto'
  return mode === 'auto' ? snapshotTheme(document.documentElement) : fixedThemePalette(mode)
}

const t = (key, ...args) => ctxI18nRef && ctxI18nRef.t(key, ...args)
let ctxI18nRef = null

function selectedIds () {
  const sel = selAtom.get()
  if (!sel) return turnsAtom.get().map(x => x.id)
  return turnsAtom.get().filter(x => sel.has(x.id)).map(x => x.id)
}

// -- data ---------------------------------------------------------------------
function groupTurns (messages) {
  const turns = []
  let cur = null
  const open = () => { cur = { id: turns.length, user: null, asst: [], tools: [] }; turns.push(cur) }
  for (const m of messages) {
    if (!m || (m.role !== 'user' && m.role !== 'assistant' && m.role !== 'tool')) continue
    if (m.role === 'user') { open(); cur.user = { text: m.text || '', ts: m.timestamp }; continue }
    if (!cur) open()
    if (m.role === 'assistant') { if ((m.text || '').trim()) cur.asst.push({ text: m.text, ts: m.timestamp }) }
    else cur.tools.push({ name: m.name || 'tool', ctx: m.context || '' })
  }
  return turns.filter(x => x.user || x.asst.length)
}

// -- session meta acquisition --------------------------------------------------
// `session.info` reaches us two ways, and they carry the same frame: as a
// REQUEST (`{session_id}` → the session snapshot: model, provider, reasoning
// effort, the usage block, app version) and as a gateway EVENT emitted on
// create/resume/activate/turn-end. We ask once per fetch for the snapshot and
// keep the event subscription as the live top-up, so the line is right on
// arrival and stays right while the chat runs. Nothing is invented: fields the
// gateway omits stay omitted.
const sessionInfoCache = new Map() // session id -> normalized meta
let liveInfoWait = null // session id awaiting a fresh session.info event

function onSessionInfoEvent (event) {
  try {
    const p = (event && (event.payload || event)) || {}
    const key = String(p.stored_session_id || p.session_id || '').trim()
    const info = normalizeSessionInfo(p)
    if (!info) return
    if (key) sessionInfoCache.set(key, info)
    // Update the live view if we're waiting on (or already showing) this session.
    const st = stateAtom.get()
    const focused = host.state.focusedStoredSessionId.get() || host.state.activeSessionId.get() || ''
    const match = (key && (key === focused || key === liveInfoWait)) || (!key && liveInfoWait === focused)
    if (match) {
      metaAtom.set(info)
      liveInfoWait = null
    }
  } catch (e) { /* event tap must never throw into the host dispatch */ }
}

// -- session targeting ---------------------------------------------------------
// Progress + side-effect guards for the share view. `reqSeq` is bumped by every
// new fetch; a superseded request (user reopened the pane, switched chats, hit
// Retry) sees a stale seq and must not paint or reset the view.
let reqSeq = 0
let disposed = false
let historyRpc = null // test seam: swap the transport in the stub harness

// Read a host.state atom without ever throwing: older desktops do not export
// every atom, and a missing one must degrade to "unknown", not to a crash.
function hostAtom (name) {
  try {
    const a = host && host.state && host.state[name]
    return (a && typeof a.get === 'function') ? a.get() : null
  } catch (e) { return null }
}

// Route the focused chat may be served by. host.request dials the LIVE
// gateway (the active profile's socket), so a chat opened from another
// connection/profile — a remote Mac, a second bot — would be read from the
// wrong backend and answer `session not found` no matter which id we pass.
// `focusedSessionOwner` names that chat's (connectionId, profile); the RPC
// needs the full credential-free descriptor, which `host.profileRoutes()`
// returns. Cached per owner identity, rebuilt when the owner changes.
let routeKey = ''
let routeValue = null
let routeProbe = null

function focusedOwner () {
  const o = hostAtom('focusedSessionOwner')
  if (!o || typeof o !== 'object') return null
  const connectionId = String(o.connectionId || '').trim()
  const profile = String(o.profile || '').trim()
  return (connectionId && profile) ? { connectionId, profile } : null
}

// Resolve the descriptor for the CURRENTLY focused owner, or null when the
// chat is served by the live gateway (the plain host.request path).
async function focusedRoute () {
  const owner = focusedOwner()
  if (!owner) return null
  if (typeof host.profileRoutes !== 'function') return null
  const key = owner.connectionId + '::' + owner.profile
  if (key !== routeKey) { routeKey = key; routeValue = null; routeProbe = null }
  if (routeValue) return routeValue
  if (!routeProbe) {
    routeProbe = host.profileRoutes()
      .then(routes => {
        // Identity is the (connectionId, profile) pair; a duplicate name in
        // another registry source must not be mistaken for this one.
        const hit = (routes || []).find(r => r &&
          String(r.connectionId || '').trim() === owner.connectionId &&
          String(r.profile || '').trim() === owner.profile)
        routeValue = hit || null
        // A MISS is not cached. `focusedSessionOwner` reports a hint, and a
        // registry that is still booting (or a source that just reconnected)
        // must be allowed to answer on the next fetch — otherwise this chat
        // stays unrouted for as long as the owner does not change.
        if (!routeValue) routeProbe = null
        return routeValue
      })
      .catch(() => { routeProbe = null; return null })
  }
  return routeProbe
}

let debugOn = false

// One-line diagnostic for a session.history attempt. Silent unless the user
// turned diagnostics on; the id is enough to reproduce, and a chat title or
// message body is never logged.
function traceRoute (routeTag, id, outcome) {
  if (!debugOn) return
  try { console.info('[chat-share] history route=' + routeTag + ' id=' + id + ' -> ' + outcome) } catch (e) { /* logging must never break the view */ }
}

// One transport for this view. `route` pins every call to the focused chat's
// backend; without one, host.request is the live gateway.
function makeTransport (route) {
  if (historyRpc) return historyRpc
  if (route && typeof host.requestProfile === 'function') {
    return (method, params, ms) => host.requestProfile(route, method, params, ms)
  }
  return (method, params, ms) => host.request(method, params, ms)
}

// The candidate list for one fetch, in order. Invariants:
//   * the chat the user is looking at is the FIRST target — never a chat that
//     merely happens to be resident;
//   * a stored id is only offered while the view is still on that same focused
//     chat (it is a resume hint, not a second conversation);
//   * a draft (focused chat has no id at all) falls back to the primary chat,
//     which is the one chat host.state always names for a draft.
function sessionCandidates (sid) {
  const stored = String(hostAtom('focusedStoredSessionId') || '').trim()
  const focusId = String(hostAtom('focusedSessionId') || '').trim()
  const active = String(hostAtom('activeSessionId') || '').trim()
  const target = String(sid || '').trim()
  const out = []
  const push = v => { const s = String(v || '').trim(); if (s && !out.includes(s)) out.push(s) }
  if (!target) {
    // Draft share: nothing focused but a primary exists.
    push(active)
    return out
  }
  // The focused chat's real runtime id outranks whatever id the caller passed:
  // a request to the `activeSessionId` atom can arrive carrying a stored id.
  push(focusId)
  push(target)
  // A stored id is only a resume hint for the chat that IS focused right now —
  // never a second conversation to fall back on.
  if (stored) push(stored)
  return out
}

// The gateway's session.history takes a runtime id; a stored id answers
// `4001 session not found`. `session.resume` is the documented bridge from a
// durable id to a runtime id — a hint is retried through it exactly once,
// never a blind retry against another chat. Returns `{ messages }` or null.
async function resumeByStoredId (storedId, request) {
  try {
    const r = await request('session.resume', { session_id: storedId }, 60000)
    const runtime = String((r && r.session_id) || '').trim()
    if (!runtime) return null
    // History must be read for the RESOLVED runtime id — a success for the
    // stored id itself would be a success for a chat the gateway said it does
    // not have.
    const h = await request('session.history', { session_id: runtime }, 60000)
    if (!h || !Array.isArray(h.messages)) return null
    return { res: h, used: runtime }
  } catch (e) { return null }
}

async function fetchTurnsFor (sid) {
  const req = ++reqSeq
  const st = stateAtom.get()
  // Looking at chat X means X's view now, whatever was still in flight.
  if (st.loading) stateAtom.set({ ...st, loading: false })
  const cands = sessionCandidates(sid)
  if (!cands.length) {
    stateAtom.set({ loading: false, error: 'no-focused-session', title: '', sid: '', total: 0 })
    return
  }
  stateAtom.set({ ...stateAtom.get(), loading: true, error: '' })
  const fresh = () => req === reqSeq && !disposed
  try {
    // Pin the whole view to the focused chat's backend before reading it, so
    // history/usage/title all describe the same session.
    const route = await focusedRoute()
    if (!fresh()) return
    const request = makeTransport(route)
    const routeTag = route ? route.connectionId + '/' + route.profile : 'live'
    let res = null, lastErr = null, used = null
    const tried = []
    // One bounded attempt per distinct candidate. An id already known to be
    // this chat's stored id is skipped (a guaranteed 4001); everything else
    // gets exactly one round-trip and its outcome decides. There is no blind
    // ladder over other chats — a failed target fails the view.
    for (const cand of cands) {
      if (!cand || tried.includes(cand)) continue
      tried.push(cand)
      try {
        res = await request('session.history', { session_id: cand }, 60000)
        used = cand
        traceRoute(routeTag, cand, 'ok')
        break
      } catch (e) {
        lastErr = e
        traceRoute(routeTag, cand, 'error: ' + String((e && e.message) || e))
        // A stored id that the gateway does not accept is the ONE retry worth
        // a second round-trip: `session.resume` by the durable id yields the
        // runtime id, which history then accepts (issue #21, hint path).
        const viaHint = fresh() ? await resumeByStoredId(cand, request) : null
        if (viaHint) { res = viaHint.res; used = viaHint.used; break }
      }
    }
    if (!fresh()) return
    if (!res) throw lastErr || new Error('session.history unavailable')
    const messages = (res && res.messages) || []
    turnsAtom.set(groupTurns(messages))
    // Meta comes from `session.info`, which is both a request and an event over
    // the same snapshot frame. (`session.usage`, which this used to ask for,
    // has never existed as an RPC — that call silently threw every time, which
    // is why the line stayed empty.) Event cache first, then one snapshot
    // request; a field the snapshot omits keeps the event's value, and a field
    // neither has stays absent rather than being invented.
    // The id that actually answered — not the last one we tried.
    const realSid = used || String(sid || '')
    let meta = sessionInfoCache.get(realSid) || sessionInfoCache.get(sid) || null
    const cached = meta
    try {
      const snapshot = await request('session.info', { session_id: realSid }, 30000)
      const parsed = normalizeSessionInfo(snapshot)
      if (parsed) {
        const pick = (a, b) => (a != null && a !== '') ? a : ((b != null && b !== '') ? b : null)
        const num = (a, b) => (a != null ? a : b)
        meta = {
          model: pick(parsed.model, cached && cached.model),
          provider: pick(parsed.provider, cached && cached.provider),
          effort: pick(parsed.effort, cached && cached.effort),
          cacheHitPct: num(parsed.cacheHitPct, cached && cached.cacheHitPct),
          avgTps: num(parsed.avgTps, cached && cached.avgTps),
          totalTokens: num(parsed.totalTokens, cached && cached.totalTokens),
          version: pick(parsed.version, cached && cached.version),
          releaseDate: pick(parsed.releaseDate, cached && cached.releaseDate)
        }
        if (!meta.model && !meta.version && meta.cacheHitPct == null && meta.avgTps == null && !meta.totalTokens) meta = null
        if (meta) sessionInfoCache.set(realSid, meta)
      }
    } catch (e) { /* a history mount or an archived row may refuse — the event path still fills it */ }
    if (!fresh()) return
    metaAtom.set(meta)
    let title = ''
    try {
      const list = await request('session.list', { limit: 200 }, 30000)
      const rows = (list && (list.sessions || list.rows || list.list)) || []
      const hit = rows.find(row => row && (row.session_id === realSid || row.id === realSid || row.resolved_id === realSid))
      if (hit) title = hit.title || hit.name || ''
    } catch (e) { /* title is cosmetic */ }
    // Keep the live top-up armed for this chat: the gateway re-emits session.info
    // on activity, and the subscription in register() repaints metaAtom when it
    // lands (the snapshot request above is what covers a chat that is quiet).
    liveInfoWait = meta ? null : realSid
    if (!fresh()) return
    selAtom.set(null)
    expAtom.set(new Set()); qAtom.set(''); navAtom.set({ ids: [], at: -1 }); activeAtom.set(null); rowEls.clear()
    stateAtom.set({ loading: false, error: '', sid: realSid, title, total: messages.length })
  } catch (err) {
    if (!fresh()) return
    stateAtom.set({ ...stateAtom.get(), loading: false, error: String((err && err.message) || err), sid: String(sid || '') })
    turnsAtom.set([])
  }
}

// Click-time entry (titlebar tool / Retry button): resolve the target from the
// live host atoms now, so "share this chat" means the chat that was focused
// when the user clicked.
function fetchTurns () {
  const sid = hostAtom('focusedSessionId') || hostAtom('focusedStoredSessionId') || hostAtom('activeSessionId')
  return fetchTurnsFor(sid)
}

// -- export pipeline -----------------------------------------------------------
async function renderImages () {
  const ids = new Set(selectedIds())
  const turns = turnsAtom.get().filter(x => ids.has(x.id))
  if (!turns.length) throw new Error('nothing-selected')
  const th = exportTheme()
  const opt = optAtom.get()
  // The first PNG page carries the title + session meta header (~50px). The
  // chunking pass does not know about it; PAGE_MAX leaves >3500px of headroom
  // under Chrome's 16384 device-px cap, so the extra line cannot overflow it.
  const ml = opt.meta === false ? '' : buildMetaLine(metaAtom.get())
  const pages = buildPages(turns, th, opt)
  const out = []
  for (let k = 0; k < pages.length; k++) {
    // metaLine rides on EVERY page's footer (and page 1's header too) — a
    // per-page stamp survives cropping/sharing of a single page.
    out.push(await pageToPng(pages[k], th, { ...opt, title: k === 0 ? stateAtom.get().title : '', metaLine: ml }))
  }
  return out
}

function fileBase () {
  const st = stateAtom.get()
  const turns = turnsAtom.get()
  const firstUser = turns.find(x => x.user && x.user.text)
  return 'hermes-' + slugTitle(st.title || (firstUser && firstUser.text) || fmtTs(Date.now() / 1000)).replace(/\s+/g, '-')
}

function download (blob, name) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = name
  document.body.appendChild(a)
  a.click()
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove() }, 4000)
}

// Fallback paths for copy-image. Hermes Electron denies the async clipboard
// write (clipboard-sanitized-write is granted only to Skills Hub origins,
// electron/main.ts installMediaPermissions), so navigator.clipboard.write
// always throws NotAllowedError here. The selection-copy path below is a
// best-effort: the pasteboard gets text/html carrying the image as base64
// (renders in rich targets) but no native bitmap flavor — right-click
// "Copy image" on the preview is the guaranteed bitmap route.
function blobToDataURL (blob) {
  return new Promise((res, rej) => { const f = new FileReader(); f.onload = () => res(f.result); f.onerror = () => rej(new Error('blob-read-failed')); f.readAsDataURL(blob) })
}

async function copyBlobToClipboard (blob) {
  const stages = []
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
    return { via: 'api', stages }
  } catch { stages.push('api:denied-by-policy') }
  // Selection copy. Chromium's selection archiver does NOT embed blob:/file:
  // image bytes into the pasteboard (targets get a broken-image placeholder);
  // a data: URL makes the HTML payload itself carry the base64 image so rich
  // paste targets (WPS, Word, WeChat) can render it.
  let src
  try { src = await blobToDataURL(blob) } catch { src = URL.createObjectURL(blob) }
  const box = document.createElement('div')
  box.contentEditable = 'true'
  box.style.cssText = 'position:fixed;left:-99999px;top:0;user-select:text;-webkit-user-select:text'
  const img = document.createElement('img')
  img.src = src
  await new Promise(r => { img.onload = r; img.onerror = r })
  box.appendChild(img)
  document.body.appendChild(box)
  const sel = window.getSelection()
  const range = document.createRange()
  range.selectNodeContents(box)
  sel.removeAllRanges(); sel.addRange(range)
  let ok = false
  try { ok = document.execCommand('copy') } catch (e) { stages.push('exec:throw(' + e.message + ')') }
  sel.removeAllRanges(); box.remove()
  if (src.startsWith('blob:') || src.startsWith('http')) URL.revokeObjectURL(src)
  if (ok) stages.push('exec:true')
  else stages.push('exec:false')
  return { via: ok ? 'selection' : null, stages }
}

// One download path for the AskModal "download image" action. Merges pages
// when the canvas caps allow; page-by-page is the last resort (Electron
// silently drops every auto-download after the first).
async function saveImages (blobs) {
  const base = fileBase()
  if (blobs.length === 1) { download(blobs[0], base + '.png'); return 1 }
  let stitched = null
  try { stitched = await stitchPngs(blobs) } catch (e) { /* decode failed — fall through */ }
  if (stitched) { download(stitched, base + '.png'); return 1 }
  for (let k = 0; k < blobs.length; k++) {
    download(blobs[k], base + '-' + String(k + 1).padStart(2, '0') + '.png')
    await new Promise(r => setTimeout(r, 600))
  }
  return blobs.length
}

// Multi-page exports: merge into ONE image whenever the canvas caps allow —
// only when even the merged image cannot exist do we involve the user.
async function mergedOrPages (imgs) {
  if (imgs.length === 1) return { merged: imgs[0].blob }
  try {
    const stitched = await stitchPngs(imgs.map(i => i.blob))
    if (stitched) return { merged: stitched }
  } catch (e) { /* decode failed */ }
  return { pages: imgs.map(i => i.blob) }
}

async function doCopyPng () {
  try {
    const imgs = await renderImages()
    const r2 = await mergedOrPages(imgs)
    if (r2.pages) {
      // Even the merged long image exceeds browser canvas limits. Don't
      // silently pick a fallback — explain and let the user decide.
      askAtom.set({ blobs: r2.pages, reason: t('reasonTooTall') })
      return
    }
    const r = await copyBlobToClipboard(r2.merged)
    if (!r.via) {
      askAtom.set({ blobs: [r2.merged], reason: t('reasonBlocked') + ' [' + r.stages.join(' → ') + ']' })
      return
    }
    haptic('success')
    host.notify({ kind: 'success', message: t('copied') })
  } catch (err) { fail(err) }
}

function AskModal () {
  const t = usePluginI18n(PLUGIN_ID)
  const ask = useValue(askAtom)
  if (!ask) return null
  const close = () => askAtom.set(null)
  const grab = async () => {
    try {
      const n = await saveImages(ask.blobs)
      host.notify({ kind: 'success', message: n > 1 ? t('savedN', n) : t('saved') })
    } catch (err) { fail(err) }
    close()
  }
  // Host Dialog group (spec #13): overlay, portal, focus trap, Esc-to-close
  // and the X all come from the host's own dialog skin. The pane must not
  // hand-roll scrim/card colors off a snapshot — that palette went stale on
  // theme change and flattened real theme tokens into light-mode fallbacks.
  return jsx(Dialog, {
    open: true,
    onOpenChange: open => { if (!open) close() },
    children: jsxs(DialogContent, {
      fitContent: true,
      children: [
        jsx(DialogHeader, { children: jsx(DialogTitle, { children: t('askTitle') }) }),
        jsx(DialogDescription, { children: ask.reason }),
        jsxs(DialogFooter, { children: [
          jsx(Button, { size: 'sm', variant: 'outline', onClick: close, children: t('btnCancel') }),
          jsx(Button, { size: 'sm', onClick: () => void grab(), children: t('btnDownload') })
        ] })
      ]
    })
  })
}

async function doDownloadPng () {
  try {
    const imgs = await renderImages()
    const r2 = await mergedOrPages(imgs)
    if (r2.pages) {
      // Over canvas caps even after merging — never silently dump paginated
      // files; the modal's download action paginates, cancel suggests formats.
      askAtom.set({ blobs: r2.pages, reason: t('reasonTooTall') })
      return
    }
    download(r2.merged, fileBase() + '.png')
    haptic('success')
    host.notify({ kind: 'success', message: t('saved') })
  } catch (err) { fail(err) }
}

function exportHtml (opts) {
  const ids = new Set(selectedIds())
  const turns = turnsAtom.get().filter(x => ids.has(x.id))
  const th = exportTheme()
  const opt = { ...optAtom.get(), images: true }
  const ml = opt.meta === false ? '' : buildMetaLine(metaAtom.get())
  const body = '<div class="chsh-wrap"><div class="chsh-pad">' +
    '<div class="chsh-title">' + esc(stateAtom.get().title || t('shareTitle')) + '</div>' +
    '<div class="chsh-meta">' + esc(fmtTs(Date.now() / 1000)) + ' · ' + turns.length + ' ' + t('turnsN') + (ml ? ' · ' + esc(ml) : '') + '</div>' +
    turns.map(x => turnXhtml(x, { images: true, tools: opt.tools, full: opt.full }, th)).join('') +
    '<div class="chsh-foot">Hermes · ' + esc(fmtTs(Date.now() / 1000)) +
    (ml ? '<br/>' + esc(ml) : '') + '</div></div></div>'
  const html = '<!DOCTYPE html><html><head><meta charset="utf-8"/><title>' + esc(stateAtom.get().title || 'Hermes') +
    '</title><style>body{margin:0;background:' + th.bg + ';}' + exportCss(th, { ...opt, images: true }) +
    '.chsh-wrap img{max-width:100%;}.chsh-wrap .chsh-body{min-width:0;}</style></head><body>' + body + '</body></html>'
  return new Blob([html], { type: 'text/html;charset=utf-8' })
}

function exportMd () {
  const ids = new Set(selectedIds())
  const turns = turnsAtom.get().filter(x => ids.has(x.id))
  const opt = optAtom.get()
  let s = '# ' + (stateAtom.get().title || t('shareTitle')) + '\n\n_' + fmtTs(Date.now() / 1000) + '_\n\n'
  const ml = opt.meta === false ? '' : buildMetaLine(metaAtom.get())
  if (ml) s += '> ' + ml + '\n\n'
  for (const turn of turns) {
    if (turn.user && turn.user.text) s += '## 👤 ' + (turn.user.ts ? fmtTs(turn.user.ts) + ' · ' : '') + 'User\n\n' + turn.user.text + '\n\n'
    const assts = opt.full === false ? turn.asst.slice(-1) : turn.asst
    for (const a of assts) s += '### 🤖 ' + (a.ts ? fmtTs(a.ts) + ' · ' : '') + 'Assistant\n\n' + a.text + '\n\n'
    if (opt.tools && opt.full !== false && turn.tools.length) s += turn.tools.map(x => '- 🔧 `' + x.name + '`' + (x.ctx ? ' — ' + x.ctx : '')).join('\n') + '\n\n'
    s += '---\n\n'
  }
  // Footer: Hermes + export time, session info beneath (same as PNG/HTML).
  s += '_Hermes · ' + fmtTs(Date.now() / 1000) + '_' + (ml ? '  \n_' + ml + '_' : '') + '\n'
  return new Blob([s], { type: 'text/markdown;charset=utf-8' })
}

function doDownloadHtml () { try { download(exportHtml(), fileBase() + '.html'); host.notify({ kind: 'success', message: t('saved') }) } catch (err) { fail(err) } }

// PDF export — direct download, zero dependencies. The already-paginated PNG
// pages are re-encoded as JPEG and embedded into a hand-built PDF (DCTDecode,
// one full-bleed image per page) via buildPdfFromJpegs. No print dialog.
async function doDownloadPdf () {
  try {
    const imgs = await renderImages()
    const pages = []
    for (const im of imgs) {
      const buf = await im.jpeg.arrayBuffer()
      pages.push({ bytes: new Uint8Array(buf), wPx: im.wDev, hPx: im.hDev })
    }
    const pdf = buildPdfFromJpegs(pages)
    download(new Blob([pdf], { type: 'application/pdf' }), fileBase() + '.pdf')
    haptic('success')
    host.notify({ kind: 'success', message: t('saved') })
  } catch (err) { fail(err) }
}
function doDownloadMd () { try { download(exportMd(), fileBase() + '.md'); host.notify({ kind: 'success', message: t('saved') }) } catch (err) { fail(err) } }
function doDownloadJson () {
  try {
    const ids = new Set(selectedIds())
    const turns = turnsAtom.get().filter(x => ids.has(x.id))
    const opt = optAtom.get()
    const s = exportJson(turns, metaAtom.get(), stateAtom.get().title, opt)
    download(new Blob([s], { type: 'application/json;charset=utf-8' }), fileBase() + '.json')
    host.notify({ kind: 'success', message: t('saved') })
  } catch (err) { fail(err) }
}

function fail (err) {
  const msg = String((err && err.message) || err)
  host.notify({ kind: 'error', message: t('exportFailed') + ': ' + msg })
}

// -- UI ------------------------------------------------------------------------
// -- turn navigation -----------------------------------------------------------
const rowEls = new Map() // turn id -> row DOM element

function jumpToTurn (id, expand) {
  if (expand) { const s = new Set(expAtom.get()); s.add(id); expAtom.set(s) }
  activeAtom.set(id)
  const el = rowEls.get(id)
  if (el) el.scrollIntoView({ block: 'start', behavior: 'smooth' })
}

// Hermes-chat-style segmented gutter: one tick per turn, click to jump.
// Drag across ticks to select a contiguous range (pointer capture keeps the
// gesture alive outside the 10px rail; touch-action:none stops scroll steal).
const dragAtom = atom(null) // { fromId, toId } while a gutter drag is active

function Gutter ({ turns }) {
  const activeId = useValue(activeAtom)
  const drag = useValue(dragAtom)
  const sel = useValue(selAtom)
  const [hoverId, setHoverId] = useState(null) // hover feedback for ticks (see below)
  if (turns.length < 2) return null
  const gap = turns.length > 40 ? 1 : 2
  const dragStart = (id, e) => {
    e.preventDefault()
    try { e.currentTarget.setPointerCapture(e.pointerId) } catch (err) { /* capture is best-effort */ }
    dragAtom.set({ fromId: id, toId: id, moved: false })
  }
  const dragMove = (id) => {
    const d = dragAtom.get()
    if (!d) return
    if (id !== d.toId) dragAtom.set({ ...d, toId: id, moved: true })
    else if (!d.moved) dragAtom.set({ ...d, toId: id })
  }
  const dragEnd = (id) => {
    const d = dragAtom.get()
    dragAtom.set(null)
    if (!d) return
    if (!d.moved || d.fromId === d.toId) { jumpToTurn(id); return } // click, not drag
    const allIds = turns.map(x => x.id)
    selAtom.set(applyRangeSelection(sel, allIds, d.fromId, d.toId))
  }
  const inDrag = id => drag && id >= Math.min(drag.fromId, drag.toId) && id <= Math.max(drag.fromId, drag.toId)
  return jsx('div', {
    // The rail geometry goes inline: an arbitrary-value class like a px width
    // is never compiled for a runtime plugin (ADR-0001), and the old one was
    // part of why the gutter rendered invisible.
    className: 'absolute top-3 bottom-3 right-0 flex flex-col z-30',
    style: { width: '10px', gap: gap + 'px' },
    children: turns.map(x => {
      const snippet = (((x.user && x.user.text) || (x.asst[0] && x.asst[0].text) || '') + '').replace(/\s+/g, ' ').slice(0, 48)
      const highlighted = inDrag(x.id)
      const isActive = x.id === activeId
      // Hover bumps a resting tick to the strongest stroke tier; the active
      // turn and the drag band paint with the accent token. State-driven (not
      // a hover: class) because inline paints always outrank hover classes.
      const hover = x.id === hoverId
      const paint = highlighted || isActive ? 'var(--ui-accent)' : (hover ? 'var(--ui-stroke-primary)' : 'var(--ui-stroke-secondary)')
      return jsx('div', {
        role: 'button',
        title: (x.id + 1) + '. ' + snippet,
        onPointerDown: e => dragStart(x.id, e),
        onPointerMove: () => dragMove(x.id),
        onPointerUp: () => dragEnd(x.id),
        onPointerEnter: () => setHoverId(x.id),
        onPointerLeave: () => setHoverId(cur => (cur === x.id ? null : cur)),
        className: 'flex-1 rounded-full',
        style: {
          minHeight: '2px',
          background: paint,
          opacity: highlighted ? 0.55 : 1,
          transition: 'background-color 120ms',
          cursor: 'pointer',
          touchAction: 'none'
        }
      }, 'g' + x.id)
    })
  })
}

function TurnRow ({ turn, checked, onToggle, expanded, onExpand, active }) {
  const t = usePluginI18n(PLUGIN_ID)
  const opt = useValue(optAtom)
  const mid = Math.max(0, turn.asst.length - 1)
  const showAsst = expanded ? turn.asst : (turn.asst.length ? [turn.asst[turn.asst.length - 1]] : [])
  const showTools = expanded && opt.tools && turn.tools.length
  const collapsible = mid > 0 || turn.tools.length > 0
  return jsxs('div', {
    ref: el => { if (el) rowEls.set(turn.id, el); else rowEls.delete(turn.id) },
    className: 'flex gap-3 py-3',
    style: {
      borderBottom: '1px solid var(--ui-stroke-tertiary)',
      // Focused turn (search jump / gutter click) gets a visible accent ring.
      ...(active ? { boxShadow: 'inset 0 0 0 2px var(--ui-accent)', borderRadius: 'var(--radius-lg)' } : null)
    },
    children: [
      // Host Checkbox (Radix): the pane never paints a native checkbox — the
      // UA box takes no theme accent and its only focus cue is the UA outline;
      // Checkbox ships compiled focus-visible ring/border classes (story 14, #19).
      jsx(Checkbox, {
        checked, onCheckedChange: () => onToggle(turn.id),
        'aria-label': t('toggleTurn', turn.id + 1),
        className: 'mt-2 shrink-0'
      }),
      jsxs('div', { className: 'min-w-0 flex-1 flex flex-col gap-2', children: [
        turn.user && turn.user.text ? jsxs('div', {
          className: 'px-3 py-2',
          style: { border: '1px solid var(--ui-stroke-secondary)', background: 'var(--ui-bg-card)', borderRadius: 'var(--radius-xl)' },
          children: [
            jsxs('div', { className: 'text-xs mb-1 flex gap-2', style: { color: 'var(--ui-text-tertiary)' }, children: [
              jsx('span', { className: 'font-medium', children: t('labelUser') }),
              turn.user.ts ? jsx('span', { children: fmtTs(turn.user.ts) }) : null
            ] }),
            jsx(MessageTextContent, { text: turn.user.text })
          ]
        }) : null,
        showAsst.map((a, k) => jsxs('div', { className: 'min-w-0', children: [
          jsxs('div', { className: 'text-xs mb-1 mt-2 flex gap-2', style: { color: 'var(--ui-text-tertiary)' }, children: [
            jsx('span', { className: 'font-medium', children: t('labelAssistant') }),
            a.ts ? jsx('span', { children: fmtTs(a.ts) }) : null
          ] }),
          jsx('div', { className: 'min-w-0 overflow-hidden', children: jsx(MessageTextContent, { text: a.text }) })
        ] }, k)),
        showTools ? jsx('div', { className: 'flex flex-wrap gap-1 pt-1', children: turn.tools.map((x, k) =>
          jsxs(Badge, { variant: 'outline', size: 'xs', children: [jsx(Codicon, { name: 'tools', size: '0.75rem' }), x.name] }, k)) }) : null,
        collapsible ? jsx(Button, { size: 'xs', variant: 'text', onClick: () => onExpand(turn.id), children: expanded ? t('collapse') : t('expand', mid, turn.tools.length) }) : null
      ] })
    ]
  })
}

// One local builder for the toolbar's option selects (width / font). These
// two Select structures were copy-pasted; #19 review item 3 asked for one.
// Only the label, trigger width and the item set differ.
function OptionSelect ({ label, value, triggerWidth, items, onValue }) {
  return jsxs('span', { className: 'flex items-center gap-1.5', children: [
    jsx('span', { className: 'text-xs whitespace-nowrap', style: { color: 'var(--ui-text-tertiary)' }, children: label }),
    jsxs(Select, {
      value, onValueChange: onValue,
      children: [
        jsx(SelectTrigger, { size: 'xs', style: { width: triggerWidth, flex: 'none' }, children: jsx(SelectValue, {}) }),
        jsx(SelectContent, { children: items.map(it => jsx(SelectItem, { value: it.value, children: it.label }, it.value)) })
      ]
    })
  ] })
}

function Toolbar () {
  const t = usePluginI18n(PLUGIN_ID)
  const opt = useValue(optAtom)
  const st = useValue(stateAtom)
  const ml = buildMetaLine(useValue(metaAtom))
  const turns = useValue(turnsAtom)
  const sel = useValue(selAtom)
  const selected = sel ? turns.filter(x => sel.has(x.id)) : turns
  const setOpt = patch => optAtom.set({ ...optAtom.get(), ...patch })
  const setSel = ids => selAtom.set(ids == null ? null : new Set(ids))
  const q = useValue(qAtom)
  const dbgOn = useValue(debugAtom)
  const nav = useValue(navAtom)
  const setQ = v => {
    qAtom.set(v)
    const s = String(v).trim().toLowerCase()
    const ids = !s ? [] : turns.filter(x => (((x.user && x.user.text) || '') + '\n' + x.asst.map(a => a.text).join('\n')).toLowerCase().includes(s)).map(x => x.id)
    navAtom.set({ ids, at: -1 })
    if (!ids.length) activeAtom.set(null)
  }
  const step = d => {
    const cur = navAtom.get()
    if (!cur.ids.length) return
    const at = (cur.at + d + cur.ids.length) % cur.ids.length
    navAtom.set({ ...cur, at })
    jumpToTurn(cur.ids[at], true)
  }
  return jsxs('div', {
    // Sticky toolbar needs an OPAQUE paint (inline --ui-bg-chrome, never a
    // class — plugin classes are not compiled): scrolling turns must not show
    // through the header.
    className: 'sticky top-0 z-10 flex flex-col gap-1.5 px-4 py-2',
    style: { background: 'var(--ui-bg-chrome)', borderBottom: '1px solid var(--ui-stroke-tertiary)' },
    children: [
      // One visual system: groups separated by hairline dividers (Divider),
      // everything left-aligned except the export row's trailing actions.
      // flex-wrap keeps narrow windows flowing instead of clipping.
      // Row 1: selection group | search group.
      jsxs('div', { className: 'flex items-center gap-x-2.5 gap-y-1 flex-wrap min-w-0', children: [
        jsx('span', { className: 'text-sm whitespace-nowrap', style: { color: 'var(--ui-text-secondary)' }, children: t('selCount', selected.length, turns.length) }),
        jsx(Button, { size: 'xs', variant: 'text', onClick: () => setSel(null), children: t('selectAll') }),
        jsx(Button, { size: 'xs', variant: 'text', onClick: () => setSel([]), children: t('clearSel') }),
        jsx(Button, { size: 'xs', variant: 'text', onClick: () => setSel(turns.filter(x => !sel || !sel.has(x.id)).map(x => x.id)), children: t('invertSel') }),
        jsx(Divider, {}),
        jsx('span', { className: 'shrink-0', style: { width: 'min(240px, 40vw)' }, children: jsx(SearchField, {
          variant: 'box', placeholder: t('searchPh'), value: q,
          containerClassName: 'w-full',
          onChange: setQ,
          onKeyDown: e => { if (e.key === 'Enter') { e.preventDefault(); step(e.shiftKey ? -1 : 1) } }
        }) }),
        jsx('span', { className: 'text-xs shrink-0 text-center whitespace-nowrap', style: { width: 46, color: 'var(--ui-text-tertiary)' }, children: q.trim() ? (nav.at + 1) + '/' + nav.ids.length : '' }),
        jsx(Button, { size: 'icon-xs', variant: 'ghost', 'aria-label': t('searchPrev'), onClick: () => step(-1), children: jsx(Codicon, { name: 'arrow-up', size: '0.875rem' }) }),
        jsx(Button, { size: 'icon-xs', variant: 'ghost', 'aria-label': t('searchNext'), onClick: () => step(1), children: jsx(Codicon, { name: 'arrow-down', size: '0.875rem' }) })
      ] }),
      // Row 2: layout options | content toggles.
      jsxs('div', { className: 'flex items-center gap-x-2.5 gap-y-1 flex-wrap', children: [
        jsx(OptionSelect, {
          label: t('widthL'), value: String(opt.width), triggerWidth: 104,
          items: [680, 880, 1080].map(w => ({ value: String(w), label: t('widthN', w) })),
          onValue: v => setOpt({ width: Number(v) })
        }),
        jsx(OptionSelect, {
          label: t('fontL'), value: String(opt.scale), triggerWidth: 112,
          items: [0.85, 1, 1.2].map(s => ({ value: String(s), label: t('fontN', Math.round(15 * s)) })),
          onValue: v => setOpt({ scale: Number(v) })
        }),
        jsxs('span', { className: 'flex items-center gap-1.5', children: [
          jsx('span', { className: 'text-xs whitespace-nowrap', style: { color: 'var(--ui-text-tertiary)' }, children: t('themeL') }),
          // Theme tri-state as a host segmented control — WYSIWYG track, and
          // `sizing:content` keeps the longest zh option ("跟随应用") on one line.
          jsx(SegmentedControl, {
            value: opt.theme || 'auto', onChange: v => setOpt({ theme: v }), sizing: 'content',
            options: ['auto', 'light', 'dark'].map(m => ({ id: m, label: t('themeM', m) }))
          })
        ] }),
        jsx(Divider, {}),
        // One pattern for all three content toggles (story 14, #19): the host
        // Checkbox is the control (compiled focus-visible ring, keyboard space),
        // the wrapper span keeps click-anywhere-on-label behavior — the
        // checkbox stops its click from bubbling so a toggle never fires twice.
        jsxs('span', {
          className: 'flex items-center gap-1.5 text-xs cursor-pointer select-none whitespace-nowrap',
          onClick: () => setOpt({ meta: opt.meta === false }),
          children: [
            jsx(Checkbox, {
              checked: opt.meta !== false,
              onCheckedChange: () => setOpt({ meta: opt.meta === false }),
              'aria-label': t('toggleMeta'),
              onClick: e => e.stopPropagation()
            }),
            t('toggleMeta')
          ]
        }, 'meta'),
        jsxs('span', {
          className: 'flex items-center gap-1.5 text-xs cursor-pointer select-none whitespace-nowrap',
          onClick: () => setOpt({ tools: !opt.tools }),
          children: [
            jsx(Checkbox, {
              checked: !!opt.tools,
              onCheckedChange: () => setOpt({ tools: !opt.tools }),
              'aria-label': t('toggleTools'),
              onClick: e => e.stopPropagation()
            }),
            t('toggleTools')
          ]
        }, 'tools'),
        jsxs('span', {
          className: 'flex items-center gap-1.5 text-xs cursor-pointer select-none whitespace-nowrap',
          onClick: () => setOpt({ full: !opt.full }),
          children: [
            jsx(Checkbox, {
              checked: opt.full !== false,
              onCheckedChange: () => setOpt({ full: !opt.full }),
              'aria-label': t('fullLabel'),
              onClick: e => e.stopPropagation()
            }),
            t('fullLabel')
          ]
        }, 'full'),
        jsxs('span', {
          className: 'flex items-center gap-1.5 text-xs cursor-pointer select-none whitespace-nowrap',
          onClick: () => setDebug(!dbgOn),
          title: t('toggleDebugTip'),
          children: [
            jsx(Checkbox, {
              checked: dbgOn,
              onCheckedChange: () => setDebug(!dbgOn),
              'aria-label': t('toggleDebug'),
              onClick: e => e.stopPropagation()
            }),
            t('toggleDebug')
          ]
        }, 'debug')
      ] }),
      // Row 3: export actions — one coordinated block, hierarchy per spec
      // #13: Copy image = primary, Download long image = secondary, the
      // document formats recede to ghost/outline. Same size on every button.
      jsxs('div', { className: 'flex items-center gap-2 flex-wrap', children: [
        jsx(Button, { size: 'sm', variant: 'ghost', onClick: () => void doDownloadMd(), children: 'Markdown' }),
        jsx(Button, { size: 'sm', variant: 'ghost', onClick: () => void doDownloadJson(), children: 'JSON' }),
        jsx(Button, { size: 'sm', variant: 'ghost', onClick: () => void doDownloadHtml(), children: 'HTML' }),
        jsx(Button, { size: 'sm', variant: 'outline', onClick: () => void doDownloadPdf(), children: t('btnPdf') }),
        jsx(Divider, {}),
        jsx(Button, { size: 'sm', variant: 'secondary', onClick: () => void doDownloadPng(), children: t('btnPng') }),
        jsx(Button, { size: 'sm', onClick: () => void doCopyPng(), children: t('btnCopyPng') })
      ] }),
      (opt.meta !== false && ml) ? jsx('div', { className: 'text-xs', style: { color: 'var(--ui-text-tertiary)' }, children: ml }, 'meta') : null
    ]
  })
}

// Hairline vertical divider between toolbar groups.
function Divider () {
  return jsx('span', { className: 'self-stretch w-px shrink-0', style: { background: 'var(--ui-stroke-tertiary)', margin: '2px 0' }, 'aria-hidden': 'true' })
}

// Editable conversation title for exports. Editing only affects the current
// export's title text — it never writes back to the session itself.
function TitleHeader ({ t, st }) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const commit = () => {
    const v = draft.trim()
    if (v) stateAtom.set({ ...stateAtom.get(), title: v })
    setEditing(false)
  }
  return jsxs('div', { className: 'flex items-center gap-2 px-4 pt-3 pb-1', children: [
    editing
      ? jsx(Input, {
          autoFocus: true,
          // Host Input: controlVariants chrome + compiled focus behavior
          // (`.desktop-input-chrome` lights its border on :focus — the host's
          // field focus story, story 14). No hand-painted border here.
          size: 'sm',
          className: 'font-medium text-sm min-w-0 flex-1',
          value: draft,
          onChange: e => setDraft(e.target.value),
          onBlur: commit,
          onKeyDown: e => {
            if (e.key === 'Enter') { e.preventDefault(); commit() }
            if (e.key === 'Escape') setEditing(false)
          }
        })
      : jsx('div', {
          className: 'font-medium text-sm min-w-0 truncate whitespace-nowrap cursor-text',
          title: t('editTitleTip'),
          onClick: () => { setDraft(st.title || ''); setEditing(true) },
          children: st.title || t('shareTitle')
        }),
    // Session-id fragment dropped (spec story 17): the title is the header's
    // only visual anchor; session meta rides the toolbar line when toggled on.
    jsx('span', { className: 'flex-1' }),
    st.loading ? jsx('span', { style: { color: 'var(--ui-text-tertiary)' }, children: jsx(GlyphSpinner, {}) }) : null,
    // Build sentinel (spec story 16): kept, but demoted from inline text to a
    // quiet outline badge with a hover Tip. If this doesn't read
    // PLUGIN_VERSION after an update, the host kept the old ESM module cached
    // — fully quit and relaunch the desktop app.
    jsx(Tip, { label: t('verTip'), children: jsx(Badge, { variant: 'outline', size: 'xs', children: 'v' + PLUGIN_VERSION }) })
  ] })
}

function SharePage () {
  const t = usePluginI18n(PLUGIN_ID)
  const st = useValue(stateAtom)
  const turns = useValue(turnsAtom)
  const sel = useValue(selAtom)
  const exp = useValue(expAtom)
  const activeId = useValue(activeAtom)
  const drag = useValue(dragAtom)
  const opt = useValue(optAtom)
  // Follow whatever conversation the user is looking at: switching sessions in
  // the sidebar re-fetches automatically — no manual Refresh round-trip.
  // Track the RUNTIME id (`focusedSessionId`): it is the id session.history
  // accepts (issue #21), and it moves with tile focus where the primary-only
  // `activeSessionId` stays put. Stored ids only change on navigation, so a
  // tile-to-tile move that keeps the stored id would never re-fetch.
  // Prefer the runtime id, but keep the stored id as a secondary key so a chat
  // that later resolves to the same stored session is not re-fetched (and its
  // selection/picks are not reset) on every focus hop.
  const focus = useValue(host.state.focusedSessionId ?? host.state.focusedStoredSessionId)
  const stored = useValue(host.state.focusedStoredSessionId)
  const active = useValue(host.state.activeSessionId)
  const sid = focus || stored || active || ''

  // Restore remembered export prefs once, then persist every change (debounced
  // write; storage failures are silently ignored by design).
  useEffect(() => { loadPrefs() }, [])
  useEffect(() => {
    const iv = setTimeout(savePrefs, 400)
    return () => clearTimeout(iv)
  }, [opt])

  // Re-arm the guard on mount: `disposed` is module scope, so a pane that
  // unmounted once must not leave the next mount permanently unwritable.
  useEffect(() => { disposed = false; return () => { disposed = true; reqSeq++ } }, [])

  useEffect(() => {
    // Same chat still on screen: switching tabs or re-resolving the same stored
    // session must not wipe the picks and rescan the transcript.
    const cur = stateAtom.get()
    if (sid && cur.sid === sid && !cur.error) return
    if (sid) void fetchTurnsFor(sid)
  }, [sid, stored])

  const toggle = id => {
    const cur = selAtom.get()
    const all = turnsAtom.get().map(x => x.id)
    const set = new Set(cur == null ? all : Array.from(cur))
    if (set.has(id)) set.delete(id); else set.add(id)
    selAtom.set(set)
  }
  const toggleExpand = id => {
    const set = new Set(expAtom.get())
    if (set.has(id)) set.delete(id); else set.add(id)
    expAtom.set(set)
  }

  // Range-selection feedback strip (shown while dragging or after a drag).
  const range = drag && drag.moved && drag.fromId !== drag.toId
    ? { lo: Math.min(drag.fromId, drag.toId), hi: Math.max(drag.fromId, drag.toId) }
    : null

  return jsxs('div', { className: 'flex flex-col h-full min-h-0', children: [
    jsx(TitleHeader, { t, st }),
    jsx(Toolbar, {}),
    jsx(AskModal, {}),
    range ? jsxs('div', {
      className: 'flex items-center gap-2 px-4 py-1 text-xs',
      style: { background: 'var(--ui-row-active-background)', borderBottom: '1px solid var(--ui-stroke-tertiary)' },
      children: [
        jsx('span', { children: t('rangeTip', (range.lo + 1) + '~' + (range.hi + 1)) }),
        jsx(Button, { size: 'xs', variant: 'text', onClick: () => selAtom.set(new Set(turns.map(x => x.id))), children: t('selectAll') }),
        jsx(Button, { size: 'xs', variant: 'text', onClick: () => selAtom.set(null), children: t('rangeClear') })
      ]
    }, 'rangeclear') : null,
    // Empty/error states sit centered on the page body (spec story 13) — the
    // host components already center their copy; the wrapper centers the block.
    st.error ? jsx('div', { className: 'flex-1 min-h-0 flex items-center justify-center p-6', children: jsxs(ErrorState, {
      title: t('loadFail'),
      description: st.error === 'no-focused-session' ? t('needSession') : st.error,
      children: jsx(Button, { size: 'sm', onClick: () => void fetchTurns(), children: t('retry') })
    }) }, 'error') : !turns.length && !st.loading ? jsx('div', { className: 'flex-1 min-h-0 flex items-center justify-center p-6', children: jsxs('div', { className: 'flex flex-col items-center gap-3', children: [
      jsx(EmptyState, { title: t('empty') }),
      jsx(Button, { size: 'sm', onClick: () => void fetchTurns(), children: t('retry') })
    ] }) }, 'empty') : jsx('div', { className: 'flex-1 min-h-0 relative', children: [
      jsx('div', { className: 'h-full overflow-y-auto px-4', style: { paddingRight: '20px' }, children: jsx('div', { className: 'mx-auto w-full', style: { maxWidth: '880px' }, children:
        turns.map(turn => jsx(TurnRow, {
          turn, checked: sel == null ? true : sel.has(turn.id), onToggle: toggle,
          expanded: exp.has(turn.id), onExpand: toggleExpand, active: turn.id === activeId
        }, turn.id)) }) }),
      jsx(Gutter, { turns })
    ] })
  ] })
}

// One click path shared by the titlebar icon and the Retry button: navigate,
// then resolve the focused chat. Fetching at click time is what makes the
// titlebar entry point mean "the chat I am looking at", since titlebar mounts
// outlive a single route.
function openShare () {
  host.navigate(ROUTE)
  void fetchTurns()
}

// -- registration ---------------------------------------------------------------
const STRINGS = {
  en: {
    navLabel: 'Share chat',
    shareTitle: 'Share conversation',
    retry: 'Retry',
    loadFail: 'Could not load this conversation',
    needSession: 'Open a chat conversation first, then come back to share it.',
    empty: 'No turns in this session yet',
    labelUser: 'You', labelAssistant: 'Assistant',
    selectAll: 'All', clearSel: 'None', invertSel: 'Invert',
    toggleTurn: n => 'select turn ' + n,
    selCount: (n, m) => n + ' / ' + m + ' turns',
    widthN: w => 'width ' + w + 'px',
    fontN: px => 'font ' + px + 'px',
    toggleTools: 'tool calls',
    btnPng: 'Download PNG', btnCopyPng: 'Copy image',
    copied: 'Long image copied to clipboard',
    askTitle: 'Cannot finish this export',
    reasonTooTall: 'This conversation is too tall for a single image even after merging (browser canvas limits). You can download it as paginated PNGs — or cancel and use HTML / Markdown / PDF for the full content in one file.',
    reasonBlocked: 'The desktop app blocks plugin clipboard writes (security policy).',
    btnCancel: 'Cancel', btnDownload: 'Download paginated PNGs',
    saved: 'Saved', savedN: n => n + ' files downloaded (too tall to merge into one PNG)', exportFailed: 'Export failed',
    turnsN: 'turns',
    searchPh: 'search turns…',
    searchPrev: 'Previous match', searchNext: 'Next match',
    widthL: 'Width', fontL: 'Font',
    expand: (a, b) => 'expand (' + a + ' more repl' + (a === 1 ? 'y' : 'ies') + (b ? ' · ' + b + ' tool calls' : '') + ')',
    collapse: 'collapse',
    fullLabel: 'share full conversation',
    themeL: 'Theme', themeM: m => m === 'auto' ? 'follow app' : (m === 'light' ? 'light' : 'dark'),
    toggleMeta: 'session info',
    toggleDebug: 'diagnostics',
    toggleDebugTip: 'Log each history request (route, session id, result) to the console when sharing reports a session problem. Never logs message text.',
    btnPdf: 'PDF',
    rangeTip: n => 'selected turns ' + n,
    rangeClear: 'clear',
    editTitleTip: 'Click to edit the export title',
    verTip: 'Plugin build version — if this is stale after an update, fully quit and relaunch the desktop app'
  },
  'zh': {
    navLabel: '分享对话',
    shareTitle: '分享对话',
    retry: '重试',
    loadFail: '无法读取这个会话',
    needSession: '先打开一个对话，再来这里分享。',
    empty: '这个会话还没有内容',
    labelUser: '我', labelAssistant: '助手',
    selectAll: '全选', clearSel: '清空', invertSel: '反选',
    toggleTurn: n => '勾选第 ' + n + ' 轮',
    selCount: (n, m) => n + ' / ' + m + ' 轮',
    widthN: w => '宽 ' + w + 'px',
    fontN: px => '字号 ' + px + 'px',
    toggleTools: '工具调用',
    btnPng: '下载长图', btnCopyPng: '复制图片',
    copied: '长截图已复制到剪贴板',
    askTitle: '无法完成这次导出',
    reasonTooTall: '这个对话即使拼接后也超出了浏览器画布上限，无法生成单张长图。可以下载为分页 PNG；或取消后改用 HTML / Markdown / PDF，把完整内容放进单个文件。',
    reasonBlocked: '桌面端权限策略阻止了插件写入剪贴板。',
    btnCancel: '取消', btnDownload: '下载分页 PNG',
    saved: '已保存', savedN: n => '已下载 ' + n + ' 个文件（长图过高，无法合并为一张）', exportFailed: '导出失败',
    turnsN: '轮',
    searchPh: '搜索对话内容…',
    searchPrev: '上一处', searchNext: '下一处',
    widthL: '宽度', fontL: '字号',
    expand: (a, b) => '展开（' + a + ' 条中间回复' + (b ? ' · ' + b + ' 个工具调用' : '') + '）',
    collapse: '收起',
    fullLabel: '分享完整对话',
    themeL: '主题', themeM: m => m === 'auto' ? '跟随应用' : (m === 'light' ? '浅色' : '深色'),
    toggleMeta: '会话信息',
    toggleDebug: '诊断日志',
    toggleDebugTip: '分享时若提示找不到会话，打开此开关会把每次历史请求（路由、会话 ID、结果）打到控制台，便于核对。不会记录消息内容。',
    btnPdf: 'PDF',
    rangeTip: n => '已选第 ' + n + ' 轮',
    rangeClear: '清除',
    editTitleTip: '点击编辑导出标题',
    verTip: '插件构建版本 — 更新后如果这里仍是旧号，请完全退出并重启桌面 App'
  }
}

// Test seam (dev-tests/issue21.test.sh): the session-targeting contract is
// asserted on the transport, so the fetch entry and the atoms it paints need
// to be reachable from a headless harness. Not part of the plugin ABI.
export const __test = {
  fetchTurns,
  fetchTurnsFor,
  state: () => stateAtom.get(),
  turns: () => turnsAtom.get(),
  sessionCandidates,
  setDebug,
  resetGuards: () => { reqSeq = 0; disposed = false }
}

export default {
  id: PLUGIN_ID,
  name: 'Chat Share',
  description: 'Share conversations as long PNG screenshots, HTML, or Markdown — with per-turn selection.',
  register (ctx) {
    ctxI18nRef = ctx.i18n
    ctx.i18n.register(STRINGS)
    // session.info is event-only — subscribe through the plugin event tap so
    // the meta line has a live data source (see onSessionInfoEvent).
    if (ctx.onEvent) ctx.onEvent('session.info', onSessionInfoEvent)
    const contribute = () => ctx.registerMany([
      { id: 'page', area: ROUTES_AREA, data: { path: ROUTE }, render: () => jsx(SharePage, {}) },
      { id: 'nav', area: SIDEBAR_NAV_AREA, data: { path: ROUTE, label: ctx.i18n.t('navLabel'), codicon: 'share' } },
      {
        // A title-bar TOOL, not a titlebar SLOT. `TITLEBAR_AREAS.left|.center|.right`
        // are render slots: the band draws only contributions that carry a
        // render function, so a data-only record there is counted for band
        // posture yet paints nothing (that is how this icon used to be invisible).
        // The shape below — a `TitlebarTool` as `data` — belongs to
        // `titleBar.tools.<side>`, the area the host's own page chrome and its
        // contract-probe fixture register into (`contrib/panes.tsx`
        // `useTitlebarToolContributions`); the band draws it as one of its own
        // native buttons — verified in the classic shell. Hermes 1.0.0's
        // redesigned shell draws no plugin title-bar tool on these routes, which
        // is why the README calls this entry point classic-only.
        // The area id is written out because `TITLEBAR_AREAS` does not cover it.
        id: 'titlebar', area: 'titleBar.tools.right',
        data: {
          id: 'chat-share.open', label: ctx.i18n.t('navLabel'),
          icon: jsx(Codicon, { name: 'share' }),
          onSelect: openShare
        }
      },
      {
        id: 'open', area: PALETTE_AREA,
        data: { id: 'chat-share.open', label: ctx.i18n.t('shareTitle'), keywords: ['share', 'export', 'png', 'screenshot', '分享', '截图', '长图'], run: () => host.navigate(ROUTE) }
      },
      {
        id: 'copy', area: PALETTE_AREA,
        data: { id: 'chat-share.copy', label: ctx.i18n.t('btnCopyPng'), keywords: ['clipboard', 'image', '剪贴板'], run: () => void doCopyPng() }
      },
      {
        id: 'png', area: PALETTE_AREA,
        data: { id: 'chat-share.png', label: ctx.i18n.t('btnPng'), keywords: ['download', 'long image', '长截图'], run: () => void doDownloadPng() }
      },
      {
        id: 'open-kb', area: KEYBINDS_AREA,
        data: { id: 'chat-share.open', label: ctx.i18n.t('shareTitle'), category: 'Chat Share', defaults: ['mod+shift+h'], run: () => host.navigate(ROUTE) }
      }
    ])
    let dispose = contribute()
    ctx.i18n.onLocaleChange(() => { dispose(); dispose = contribute() })
  }
}
