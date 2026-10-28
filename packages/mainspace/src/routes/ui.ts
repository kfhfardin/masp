import { Hono } from "hono"

export function uiRoutes(): Hono {
  const r = new Hono()
  r.get("/", (c) => c.html(PAGE))
  return r
}

const PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>MainSpace</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  :root { color-scheme: light dark; font-family: system-ui, sans-serif; }
  body { margin: 0; padding: 1.5rem; }
  h1 { font-size: 1.25rem; margin: 0 0 .25rem; }
  .sub { opacity: .7; font-size: .85rem; margin-bottom: 1rem; }
  table { border-collapse: collapse; width: 100%; font-size: .9rem; }
  th, td { text-align: left; padding: .4rem .6rem; border-bottom: 1px solid rgba(127,127,127,.3); vertical-align: top; }
  th { font-weight: 600; opacity: .8; }
  tr.history { opacity: .55; }
  tr.child td:first-child { padding-left: 1.8rem; }
  .badge { display: inline-block; padding: 0 .4rem; border-radius: .6rem; font-size: .75rem; border: 1px solid rgba(127,127,127,.5); margin-left: .3rem; }
  .online::before { content: "●"; color: #2ea043; margin-right: .3rem; }
  .offline::before { content: "○"; margin-right: .3rem; }
  code { font-size: .8rem; opacity: .8; }
  .empty { padding: 2rem; opacity: .6; }
</style>
</head>
<body>
<h1>MainSpace</h1>
<div class="sub">Every OpenCode session is an Agent the moment it opens. <span id="count"></span></div>
<table>
  <thead><tr><th>Handle</th><th>Title</th><th>Directory</th><th>Model</th><th>Opened</th><th>Last seen</th><th>Presence</th><th>Agent id</th></tr></thead>
  <tbody id="rows"></tbody>
</table>
<div id="empty" class="empty" hidden>No agents yet. Open a thread in OpenCode.</div>
<script>
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
const when = (ms) => ms ? new Date(ms).toLocaleString() : "";
function row(a, isChild) {
  const cls = [a.origin === "backfill" ? "history" : "", isChild ? "child" : ""].join(" ").trim();
  const badges = (a.kind === "subagent" ? '<span class="badge">subagent</span>' : "")
    + (a.origin === "backfill" ? '<span class="badge">history</span>' : "")
    + (isChild === "pending" ? '<span class="badge">parent pending</span>' : "");
  const model = a.model ? esc(a.model.providerID + "/" + a.model.id) : "";
  return '<tr class="' + cls + '"><td>' + esc(a.handle) + badges + '</td><td>' + esc(a.title) + '</td><td><code>' + esc(a.directory)
    + '</code></td><td>' + model + '</td><td>' + when(a.host_created_at) + '</td><td>' + when(a.last_seen)
    + '</td><td class="' + esc(a.presence) + '">' + esc(a.presence) + '</td><td><code>' + esc(a.agent_id) + '</code></td></tr>';
}
async function refresh() {
  try {
    const res = await fetch("/v1/agents?limit=200");
    const { agents } = await res.json();
    const byParent = new Map();
    const ids = new Set(agents.map((a) => a.agent_id));
    for (const a of agents) {
      const key = a.parent_agent_id && ids.has(a.parent_agent_id) ? a.parent_agent_id : null;
      if (!byParent.has(key)) byParent.set(key, []);
      byParent.get(key).push(a);
    }
    let html = "";
    for (const a of byParent.get(null) ?? []) {
      html += row(a, a.parent_agent_id ? "pending" : false);
      for (const child of byParent.get(a.agent_id) ?? []) html += row(child, true);
    }
    document.getElementById("rows").innerHTML = html;
    document.getElementById("empty").hidden = agents.length > 0;
    document.getElementById("count").textContent = agents.length ? agents.length + " agent" + (agents.length === 1 ? "" : "s") : "";
  } catch (e) {
    document.getElementById("count").textContent = "(MainSpace unreachable)";
  }
}
refresh();
setInterval(refresh, 2000);
</script>
</body>
</html>`
