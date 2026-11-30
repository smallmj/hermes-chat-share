#!/usr/bin/env bash
# Regression test for issue #21 — "share conversation reports session not found".
#
# The bug: the share pane read history by trying the stored id first, then fell
# back to the PRIMARY chat's activeSessionId — so a chat opened in its own tile
# (whose stored id the gateway answers with 4001) failed outright, and a failing
# tile silently read a DIFFERENT conversation instead. Contract asserted here:
#   1. session.history is called with the FOCUSED chat's RUNTIME id;
#   2. the primary chat is never read as a substitute for a focused tile;
#   3. no history call is made when no chat is focused, and the pane says so;
#   4. an unmapped id still resolves via the stored-id hint;
#   5. a genuinely missing chat fails loudly — it never reads another chat.
set -euo pipefail
cd "$(dirname "$0")/.."
sed -e "s|'@hermes/plugin-sdk'|'./stub-sdk.mjs'|" \
    -e "s|'react/jsx-runtime'|'./stub-react.mjs'|" \
    -e "s|from 'react'\$|from './stub-react.mjs'|" \
    desktop/plugin.js > dev-tests/.plugin-copy.mjs
node --input-type=module -e '
const [m, sdk] = await Promise.all([import("./dev-tests/.plugin-copy.mjs"), import("./dev-tests/stub-sdk.mjs")])
const st = sdk.host.state
const reqs = sdk.__state.sdkRequests
const failures = []
const eq = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) failures.push(name + ": expected " + JSON.stringify(want) + ", got " + JSON.stringify(got))
}
const reset = () => { reqs.length = 0; sdk.__state.sdkFail.clear() }
const historyCalls = () => reqs.filter(r => r.method === "session.history").map(r => r.params.session_id)

const api = m.__test
if (!api) { console.error("plugin did not expose __test hooks"); process.exit(1) }

// --- 1. A chat focused in its own tile: runtime id used, stored id tried first
//        only when it is the SAME chat (which the loop skips), never the primary.
st.focusedSessionId.set("rt-tile")
st.focusedStoredSessionId.set("sess-tile")
st.activeSessionId.set("rt-main")
reset()
await api.fetchTurnsFor("sess-tile")           // <- what the old click path passed
eq("tile target", historyCalls(), ["rt-tile"])
eq("tile target state sid", api.state().sid, "rt-tile")
eq("tile target error", api.state().error, "")

// --- 2. Focus returns to the primary chat: the target follows focus, and the
//        tile that was focused a moment ago is NOT read instead.
st.focusedSessionId.set("rt-main")
st.focusedStoredSessionId.set("sess-main")
st.activeSessionId.set("rt-main")
reset()
await api.fetchTurnsFor("rt-main")             // <- the old activeSessionId fallback
eq("no cross-chat read", historyCalls(), ["rt-main"])

// --- 2b. A stale stored id from another chat is never read as a substitute:
//        handing the pane the stored id of the tile while the primary chat is
//        must target the focused chat, never the tile.
st.focusedSessionId.set("rt-main")
st.focusedStoredSessionId.set("sess-main")
reset()
await api.fetchTurnsFor("sess-tile")           // <- stored id of the tile
eq("stale stored id ignored", historyCalls(), ["rt-main"])

// --- 3. Nothing focused (fresh draft, no primary runtime id): no RPC at all.
st.focusedSessionId.set(null)
st.focusedStoredSessionId.set(null)
st.activeSessionId.set(null)
reset()
await api.fetchTurns()
eq("draft: no history call", historyCalls(), [])
eq("draft: need-session copy", api.state().error, "no-focused-session")
eq("draft: no turns painted", api.turns().length, 0)

// --- 4. Focused chat whose runtime id the host has not published yet: the
//        stored hint is tried (it is this chat), and a success paints it.
st.focusedSessionId.set(null)
st.focusedStoredSessionId.set("sess-late")
st.activeSessionId.set(null)
sdk.__state.setHistory({ messages: [{ role: "user", text: "hello", timestamp: 1 }, { role: "assistant", text: "hi", timestamp: 2 }] })
sdk.__state.sdkResume.set("sess-late", "rt-late")   // stored -> runtime bridge
reset()
sdk.__state.sdkFail.add("4001:sess-late")   // this backend only knows runtime ids
await api.fetchTurnsFor("sess-late")
eq("late: stored hint tried, then resumed", historyCalls(), ["sess-late", "rt-late"])
eq("late: one turn painted", api.turns().length, 1)
eq("late: state follows the resolved RUNTIME id", api.state().sid, "rt-late")

// --- 5. A missing chat fails loudly; nothing else is read in its place.
st.focusedSessionId.set("rt-gone")
st.focusedStoredSessionId.set("sess-gone")
st.activeSessionId.set("rt-main")
reset()
sdk.__state.sdkKnown.add("rt-live")       // only this chart exists; rt-gone/sess-gone do not
await api.fetchTurnsFor("rt-gone")
eq("missing: tried the focused chat and its own hint only", historyCalls(), ["rt-gone", "sess-gone"])
eq("missing: error surfaced", api.state().error, "session not found")
eq("missing: nothing painted", api.turns().length, 0)

// --- 6. Retry after failure reaches the gateway again (no stuck loading guard).
sdk.__state.sdkKnown.clear()
reset()
await api.fetchTurns()
eq("retry: refetched", historyCalls(), ["rt-gone"])
eq("retry: cleared", api.state().error, "")

// --- 7. The cross-chat guard survives a failing backend: even when the
//        primary chat is alive and readable, a failing focused chat is reported
//        as missing rather than replaced by the primary.
st.focusedSessionId.set("rt-gone2")
st.focusedStoredSessionId.set("sess-gone2")
st.activeSessionId.set("rt-live")
sdk.__state.sdkKnown.clear(); sdk.__state.sdkKnown.add("rt-live")
reset()
await api.fetchTurns()
eq("cross-chat guard: primary not substituted", historyCalls(), ["rt-gone2", "sess-gone2"])
eq("cross-chat guard: error kept", api.state().error, "session not found")

// --- 8. Multi-connection: the focused chat belongs to another connection /
//        profile, so its reads must go through that route, not the live socket.
st.focusedSessionId.set("rt-remote")
st.focusedStoredSessionId.set("sess-remote")
st.activeSessionId.set("rt-live")
st.focusedSessionOwner.set({ connectionId: "conn-mac", profile: "default" })
sdk.__state.sdkRoutes.push(
  { connectionId: "conn-mac", profile: "default", mode: "remote", targetProfile: "default" },
  { connectionId: "conn-mac", profile: "other", mode: "remote", targetProfile: "other" }
)
sdk.__state.sdkKnown.clear(); sdk.__state.sdkKnown.add("rt-remote")
reset(); sdk.__state.sdkRouted.length = 0
await api.fetchTurns()
// One routed call per RPC (history, usage, list) — every one on the owner route.
eq("routed: every call carried the focused owner route",
  sdk.__state.sdkRouted.every(r => r.route.connectionId === "conn-mac" && r.route.profile === "default"), true)
eq("routed: a descriptor was resolved, not a bare profile name",
  sdk.__state.sdkRouted.every(r => r.route.targetProfile === "default"), true)
eq("routed: the routed calls are the targeted ones",
  sdk.__state.sdkRouted.filter(r => r.method === "session.history").map(r => r.params.session_id), ["rt-remote"])

// --- 8b. An owner with no matching route descriptor must NOT silently fall
//         back to the live socket (that is how the wrong backend gets read).
st.focusedSessionOwner.set({ connectionId: "conn-gone", profile: "default" })
reset()
await api.fetchTurns()
eq("unknown route: still only the focused chat", historyCalls(), ["rt-remote"])

// --- 8c. A miss must NOT be cached: a registry that comes up later has to be
//         consulted again, or the chat stays unrouted until the owner changes.
st.focusedSessionOwner.set({ connectionId: "conn-late", profile: "default" })
sdk.__state.sdkRoutes.length = 0          // registry not ready yet
reset()
await api.fetchTurns()
eq("late route: still reads the focused chat", historyCalls(), ["rt-remote"])
sdk.__state.sdkRoutes.push({ connectionId: "conn-late", profile: "default", mode: "remote", targetProfile: "default" })
sdk.__state.sdkKnown.clear(); sdk.__state.sdkKnown.add("rt-remote")
reset(); sdk.__state.sdkRouted.length = 0
await api.fetchTurns()
eq("late route: resolved on the next fetch",
  sdk.__state.sdkRouted.length > 0 && sdk.__state.sdkRouted.every(r => r.route.connectionId === "conn-late" && r.route.targetProfile === "default"),
  true)

// --- 9. Diagnostics toggle: off by default, and on it logs route + id only.
st.focusedSessionOwner.set(null)
st.focusedSessionId.set("rt-live")
st.focusedStoredSessionId.set("sess-live")
sdk.__state.sdkKnown.clear()
const logged = []
const realInfo = console.info
console.info = (...a) => { logged.push(a.join(" ")) }
try {
  api.setDebug(false)
  reset(); await api.fetchTurns()
  eq("debug off: nothing logged", logged.length, 0)
  api.setDebug(true)
  reset(); await api.fetchTurns()
  const line = logged.join("")
  eq("debug on: one line per attempt", logged.length >= 1, true)
  eq("debug on: names the route and id", line.includes("route=live") && line.includes("id=rt-live") && line.includes("ok"), true)
  // The transcript in this scenario contains "hello"/"hi"; the log must not.
  eq("debug on: no message body", line.includes("hello") || line.includes(" content"), false)
} finally { console.info = realInfo; api.setDebug(false) }

if (failures.length) { for (const f of failures) console.error("FAIL " + f); process.exit(1) }
console.log("ISSUE21_OK")

'
rm -f dev-tests/.plugin-copy.mjs