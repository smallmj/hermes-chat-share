// Minimal stand-in for '@hermes/plugin-sdk' — just enough surface for the
// stub smoke test to import plugin.js, call register() and inspect contributions.
const sdkRequests = []
let sdkHistory = { messages: [] }
const sdkFail = new Set()
const sdkResume = new Map()
// When set, only these runtime ids exist on the "backend" (models issue #21's
// remote gateway: a stored id is simply unknown, not merely an empty chat).
const sdkKnown = new Set()
const sdkRoutes = []
const sdkRouted = []
const mkAtom = v => {
  const subs = new Set()
  return { get: () => v, set: x => { v = x; for (const f of subs) f(v) }, subscribe: f => { subs.add(f); return () => subs.delete(f) } }
}
export const atom = mkAtom
export const host = {
  state: {
    // Shape mirrors apps/desktop/src/sdk/index.ts `host.state`: `focusedSessionId`
    // is the FOCUSED chat's RUNTIME id, `focusedStoredSessionId` its durable id,
    // and `activeSessionId` the PRIMARY chat's runtime id (which does NOT move
    // with tile focus). Tests drive these to model tile focus.
    focusedSessionId: mkAtom('rt-A'),
    focusedStoredSessionId: mkAtom('sess-A'),
    activeSessionId: mkAtom('rt-A'),
    // Connection-qualified owner of the focused chat (null = served by the live
    // gateway, which is the common single-profile case).
    focusedSessionOwner: mkAtom(null)
  },

  request: async (method, params) => {
    sdkRequests.push({ method, params: params || {} })
    if (method === 'session.history') {
      if (sdkFail.has('session.history')) throw new Error('session not found')
      if (sdkFail.has('4001:' + (params && params.session_id))) throw new Error('session not found')
      if (sdkKnown.size && !sdkKnown.has(params && params.session_id)) throw new Error('session not found')
      return sdkHistory
    }
    if (method === 'session.resume') {
      const rt = sdkResume.get(params && params.session_id)
      if (!rt) throw new Error('session not found')
      return { session_id: rt }
    }
    if (method === 'session.list') return { sessions: [] }
    // The session snapshot: model / provider / effort / usage / version, the
    // frame `session.info` answers with (and broadcasts as an event).
    if (method === 'session.info') {
      if (sdkFail.has('session.info')) throw new Error('not found')
      return { model: 'm1', provider: 'p1', reasoning_effort_wire: 'high', version: '1.0.0', release_date: '2026.12.08', usage: { cache_hit_pct: 50, avg_tps: 10, total: 100 } }
    }
    if (method === 'session.usage') return {}
    return {}
  },
  // Registry routes across connection sources (credential-free descriptors).
  profileRoutes: async () => sdkRoutes.slice(),
  // Routed JSON-RPC: the (connectionId, profile) descriptor decides the backend.
  requestProfile: async (route, method, params, timeoutMs) => {
    sdkRouted.push({ route, method, params: params || {} })
    return host.request(method, params, timeoutMs)
  },
  navigate: () => {},
  notify: () => {}
}
export const haptic = () => {}
export const useValue = a => (a && a.get ? a.get() : a)
export const ROUTES_AREA = 'routes'
export const SIDEBAR_NAV_AREA = 'sidebarNav'
export const PALETTE_AREA = 'palette'
export const KEYBINDS_AREA = 'keybinds'
export const TITLEBAR_AREAS = { center: 'titleBar.center', left: 'titleBar.left', right: 'titleBar.right' }
// UI components as string tags — the plugin only ever passes them to jsx().
// Keep this list in sync with the plugin's SDK imports (names verified
// against apps/desktop/src/sdk/index.ts).
export const Badge = 'span'
export const Button = 'button'
export const Checkbox = 'button' // Radix Root renders a role=checkbox button
export const Tip = 'span'
export const Dialog = 'div'
export const DialogContent = 'div'
export const DialogDescription = 'p'
export const DialogFooter = 'div'
export const DialogHeader = 'div'
export const DialogTitle = 'h2'
export const EmptyState = 'div'
export const ErrorState = 'div'
// Class string (not a component): core's ghost icon-button for titlebar-sized
// controls. The pane only needs it to be a non-empty string.
export const GHOST_ICON_BTN = 'hermes-ghost-icon-btn'
export const GlyphSpinner = 'span'
export const Input = 'input'
export const MessageTextContent = 'div'
export const Codicon = 'i'
export const SearchField = 'div'
export const SegmentedControl = 'div'
export const Select = 'div'
export const SelectContent = 'div'
export const SelectItem = 'div'
export const SelectTrigger = 'button'
export const SelectValue = 'span'
export const usePluginI18n = () => key => key
// Event tap (mirrors @/contrib/events): plugins subscribe via ctx.onEvent.
const eventListeners = new Map()
export const __emitGatewayEvent = (type, event) => { for (const f of eventListeners.get(type) ?? []) f(event) }
export const __eventListeners = eventListeners
export const __state = {
  sdkRequests, sdkFail, sdkResume, sdkKnown, sdkRoutes, sdkRouted,
  setHistory: h => { sdkHistory = h }
}