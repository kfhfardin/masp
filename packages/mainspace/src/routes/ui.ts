import { Hono } from "hono"

export function uiRoutes(): Hono {
  const r = new Hono()
  r.get("/", (c) => c.html(PAGE))
  return r
}

// A single static page, no build step. Reads only /v1/agents, /v1/events and /healthz. Every field is escaped
// before it reaches the DOM: titles and directories are user-controlled strings.
const PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>MainSpace</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  :root { color-scheme: light dark; font-family: system-ui, sans-serif; --line: rgba(127,127,127,.3); --muted: rgba(127,127,127,.85); }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 1.25rem 1.5rem; }
  header { display: flex; align-items: baseline; gap: 1rem; flex-wrap: wrap; margin-bottom: .75rem; }
  h1 { font-size: 1.25rem; margin: 0; }
  .ver { color: var(--muted); font-size: .85rem; }
  .conn { font-size: .8rem; padding: .1rem .5rem; border-radius: .6rem; border: 1px solid var(--line); }
  .conn.ok::before { content: "●"; color: #2ea043; margin-right: .3rem; }
  .conn.bad::before { content: "●"; color: #d1242f; margin-right: .3rem; }
  .cards { display: flex; gap: .6rem; flex-wrap: wrap; margin: .5rem 0 1rem; }
  .card { border: 1px solid var(--line); border-radius: .5rem; padding: .4rem .8rem; min-width: 6.5rem; cursor: pointer; }
  .card.active { outline: 2px solid rgba(110,86,207,.7); }
  .card b { display: block; font-size: 1.3rem; }
  .card span { font-size: .75rem; color: var(--muted); }
  .controls { display: flex; gap: .5rem; flex-wrap: wrap; align-items: center; margin-bottom: .75rem; }
  .controls input[type=search] { flex: 1 1 14rem; padding: .35rem .5rem; }
  .controls select, .controls button { padding: .35rem .5rem; }
  .controls label { font-size: .85rem; color: var(--muted); }
  .layout { display: grid; grid-template-columns: minmax(0, 1fr); gap: 1rem; }
  @media (min-width: 1100px) { .layout.open { grid-template-columns: minmax(0, 1fr) 30rem; } }
  table { border-collapse: collapse; width: 100%; font-size: .9rem; }
  th, td { text-align: left; padding: .4rem .6rem; border-bottom: 1px solid var(--line); vertical-align: top; white-space: nowrap; }
  td.wrap { white-space: normal; min-width: 16rem; }
  td.id code { display: inline-block; max-width: 11rem; overflow: hidden; text-overflow: ellipsis; vertical-align: bottom; }
  th { font-weight: 600; color: var(--muted); font-size: .8rem; }
  tbody tr { cursor: pointer; }
  tbody tr:hover { background: rgba(127,127,127,.08); }
  tr.selected { background: rgba(110,86,207,.15); }
  tr.history { opacity: .6; }
  tr.child td:first-child { padding-left: 1.8rem; }
  .badge { display: inline-block; padding: 0 .4rem; border-radius: .6rem; font-size: .72rem; border: 1px solid var(--line); margin-left: .3rem; }
  .online::before { content: "●"; color: #2ea043; margin-right: .3rem; }
  .offline::before { content: "○"; margin-right: .3rem; }
  code { font-size: .8rem; color: var(--muted); }
  .empty { padding: 2rem; color: var(--muted); }
  aside { border: 1px solid var(--line); border-radius: .5rem; padding: .75rem 1rem; align-self: start; position: sticky; top: 1rem; max-height: calc(100vh - 2rem); overflow: auto; }
  aside h2 { font-size: 1rem; margin: 0 0 .5rem; display: flex; justify-content: space-between; align-items: center; }
  aside h3 { font-size: .85rem; margin: 1rem 0 .4rem; color: var(--muted); text-transform: uppercase; letter-spacing: .04em; }
  dl { display: grid; grid-template-columns: 9rem 1fr; gap: .2rem .6rem; margin: 0; font-size: .85rem; }
  dt { color: var(--muted); }
  dd { margin: 0; word-break: break-all; }
  .ev { border-left: 2px solid var(--line); padding: .2rem 0 .2rem .6rem; margin-bottom: .5rem; font-size: .82rem; }
  .ev b { font-family: ui-monospace, monospace; }
  .ev pre { margin: .2rem 0 0; font-size: .75rem; white-space: pre-wrap; word-break: break-all; color: var(--muted); }
  .close { background: none; border: 1px solid var(--line); border-radius: .4rem; cursor: pointer; padding: .1rem .5rem; }
  footer { margin-top: 1.5rem; font-size: .8rem; color: var(--muted); }
  footer a { color: inherit; }
</style>
</head>
<body>
<header>
  <h1>MainSpace</h1>
  <span class="ver" id="version"></span>
  <span class="conn" id="conn">connecting</span>
  <span class="ver" id="updated"></span>
</header>
<div class="cards" id="cards"></div>
<div class="controls">
  <input type="search" id="q" placeholder="Search handle, title, directory, id">
  <select id="kind"><option value="">any kind</option><option value="thread">thread</option><option value="subagent">subagent</option></select>
  <select id="origin"><option value="">any origin</option><option value="live">live</option><option value="backfill">history</option></select>
  <select id="presence"><option value="">any presence</option><option value="online">online</option><option value="offline">offline</option></select>
  <label><input type="checkbox" id="auto" checked> auto-refresh</label>
  <button id="refresh">Refresh</button>
</div>
<div class="layout" id="layout">
  <div>
    <table>
      <thead><tr><th>Handle</th><th>Title</th><th>Directory</th><th>Model</th><th>Opened</th><th>Last seen</th><th>Presence</th><th>Agent id</th></tr></thead>
      <tbody id="rows"></tbody>
    </table>
    <div id="empty" class="empty" hidden>No agents yet. Open a thread in OpenCode.</div>
  </div>
  <aside id="detail" hidden></aside>
</div>
<footer>Read-only in Box 1. API: <a href="/v1/agents">/v1/agents</a> · <a href="/v1/events">/v1/events</a> · <a href="/healthz">/healthz</a></footer>
<script>
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
const when = (ms) => ms ? new Date(ms).toLocaleString() : "";
const $ = (id) => document.getElementById(id);
let agents = [];
let selected = null;
let cardFilter = null;

function matches(a) {
  const q = $("q").value.trim().toLowerCase();
  if (q && ![a.handle, a.title, a.directory, a.agent_id, a.host_session_id].some((v) => String(v ?? "").toLowerCase().includes(q))) return false;
  if ($("kind").value && a.kind !== $("kind").value) return false;
  if ($("origin").value && a.origin !== $("origin").value) return false;
  if ($("presence").value && a.presence !== $("presence").value) return false;
  if (cardFilter === "online" && a.presence !== "online") return false;
  if (cardFilter === "threads" && a.kind !== "thread") return false;
  if (cardFilter === "subagents" && a.kind !== "subagent") return false;
  if (cardFilter === "history" && a.origin !== "backfill") return false;
  return true;
}

function row(a, isChild) {
  const cls = [a.origin === "backfill" ? "history" : "", isChild === true ? "child" : "", a.agent_id === selected ? "selected" : ""].join(" ").trim();
  const badges = (a.kind === "subagent" ? '<span class="badge">subagent</span>' : "")
    + (a.origin === "backfill" ? '<span class="badge">history</span>' : "")
    + (isChild === "pending" ? '<span class="badge">parent pending</span>' : "")
    + (isChild === "hidden" ? '<span class="badge">parent filtered out</span>' : "");
  const model = a.model ? esc(a.model.providerID + "/" + a.model.id) : "";
  return '<tr class="' + cls + '" data-id="' + esc(a.agent_id) + '"><td>' + esc(a.handle) + badges + '</td><td class="wrap">' + esc(a.title)
    + '</td><td><code>' + esc(a.directory) + '</code></td><td>' + model + '</td><td>' + when(a.host_created_at) + '</td><td>' + when(a.last_seen)
    + '</td><td class="' + esc(a.presence) + '">' + esc(a.presence) + '</td><td class="id"><code title="' + esc(a.agent_id) + '">' + esc(a.agent_id) + '</code></td></tr>';
}

function renderCards() {
  const c = { all: agents.length, online: 0, threads: 0, subagents: 0, history: 0 };
  for (const a of agents) { if (a.presence === "online") c.online++; if (a.kind === "thread") c.threads++; else c.subagents++; if (a.origin === "backfill") c.history++; }
  const card = (key, label) => '<div class="card' + (cardFilter === key ? " active" : "") + '" data-card="' + key + '"><b>' + c[key] + '</b><span>' + label + '</span></div>';
  $("cards").innerHTML = card("all", "agents") + card("online", "online") + card("threads", "threads") + card("subagents", "subagents") + card("history", "history");
}

function renderTable() {
  const visible = agents.filter(matches);
  const ids = new Set(visible.map((a) => a.agent_id));
  const byParent = new Map();
  for (const a of visible) {
    const key = a.parent_agent_id && ids.has(a.parent_agent_id) ? a.parent_agent_id : null;
    if (!byParent.has(key)) byParent.set(key, []);
    byParent.get(key).push(a);
  }
  let html = "";
  for (const a of byParent.get(null) ?? []) {
    html += row(a, a.parent_agent_id ? "hidden" : a.host_parent_session_id ? "pending" : false);
    for (const child of byParent.get(a.agent_id) ?? []) html += row(child, true);
  }
  $("rows").innerHTML = html;
  $("empty").hidden = agents.length > 0;
  $("empty").textContent = agents.length === 0 ? "No agents yet. Open a thread in OpenCode." : "";
  if (agents.length > 0 && visible.length === 0) { $("empty").hidden = false; $("empty").textContent = "No agents match the current filter."; }
}

async function renderDetail() {
  const a = agents.find((x) => x.agent_id === selected);
  const panel = $("detail");
  if (!a) { panel.hidden = true; $("layout").classList.remove("open"); return; }
  panel.hidden = false; $("layout").classList.add("open");
  const parent = a.parent_agent_id ? agents.find((x) => x.agent_id === a.parent_agent_id) : null;
  const children = agents.filter((x) => x.parent_agent_id === a.agent_id);
  const fields = [
    ["agent id", a.agent_id], ["kind", a.kind], ["presence", a.presence], ["origin", a.origin],
    ["parent", parent ? parent.handle + " (" + parent.agent_id + ")" : (a.parent_agent_id ?? (a.host_parent_session_id ? "pending: " + a.host_parent_session_id : "none"))],
    ["subagents", children.length ? children.map((c) => c.handle).join(", ") : "none"],
    ["title", a.title], ["directory", a.directory], ["project", a.project_id], ["model", a.model ? a.model.providerID + "/" + a.model.id : ""],
    ["platform", a.platform + " " + a.host_version], ["host session", a.host_session_id],
    ["opened", when(a.host_created_at)], ["host updated", when(a.host_updated_at)], ["registered", when(a.created_at)],
    ["last seen", when(a.last_seen)], ["first online", when(a.first_online_at)], ["principal", a.principal_id],
  ];
  let events = [];
  try { events = (await (await fetch("/v1/events?subject_id=" + encodeURIComponent(a.agent_id) + "&limit=200")).json()).events; } catch {}
  panel.innerHTML = '<h2><span>' + esc(a.handle) + '</span><button class="close" id="close">close</button></h2>'
    + '<dl>' + fields.map(([k, v]) => '<dt>' + esc(k) + '</dt><dd>' + esc(v) + '</dd>').join("") + '</dl>'
    + '<h3>Ledger (' + events.length + ')</h3>'
    + (events.length ? events.map((e) => '<div class="ev"><b>#' + e.seq + ' ' + esc(e.type) + '</b> by <code>' + esc(e.actor) + '</code> · ' + when(e.created_at)
        + '<pre>' + esc(JSON.stringify(e.payload)) + '</pre></div>').join("") : '<div class="empty">No events.</div>');
  $("close").onclick = () => { selected = null; renderTable(); renderDetail(); };
}

async function refresh() {
  try {
    const [h, list] = await Promise.all([fetch("/healthz").then((r) => r.json()), fetch("/v1/agents?limit=200").then((r) => r.json())]);
    $("version").textContent = "v" + h.version;
    $("conn").textContent = "connected"; $("conn").className = "conn ok";
    agents = list.agents;
    $("updated").textContent = "updated " + new Date().toLocaleTimeString();
    renderCards(); renderTable(); if (selected) renderDetail();
  } catch (e) {
    $("conn").textContent = "MainSpace unreachable"; $("conn").className = "conn bad";
  }
}

$("rows").addEventListener("click", (ev) => {
  const tr = ev.target.closest("tr[data-id]"); if (!tr) return;
  selected = selected === tr.dataset.id ? null : tr.dataset.id;
  renderTable(); renderDetail();
});
$("cards").addEventListener("click", (ev) => {
  const card = ev.target.closest("[data-card]"); if (!card) return;
  cardFilter = cardFilter === card.dataset.card || card.dataset.card === "all" ? null : card.dataset.card;
  renderCards(); renderTable();
});
for (const id of ["q", "kind", "origin", "presence"]) $(id).addEventListener("input", renderTable);
$("refresh").onclick = refresh;
refresh();
setInterval(() => { if ($("auto").checked) refresh(); }, 2000);
</script>
</body>
</html>`
