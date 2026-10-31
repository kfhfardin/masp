import { Hono } from "hono"

export function uiRoutes(): Hono {
  const r = new Hono()
  r.get("/", (c) => c.html(PAGE))
  return r
}

// Static dashboard; every user-controlled field is escaped before it reaches the DOM.
const PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>MainSpace</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  :root { color-scheme: dark; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; --bg: #000; --fg: #f4f4f5; --line: rgba(255,255,255,.12); --muted: #a1a1aa; --accent: #8b7cf6; --accent-soft: rgba(139,124,246,.18); --bg-side: #0b0b0e; --bg-card: #111115; --hover: rgba(255,255,255,.06); --ok: #3fb950; --bad: #f85149; }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--fg); display: grid; grid-template-columns: 15rem minmax(0, 1fr); min-height: 100vh; }
  @media (max-width: 900px) {
    body { grid-template-columns: minmax(0, 1fr); }
    nav { flex-direction: row; flex-wrap: wrap; border-right: 0; border-bottom: 1px solid var(--line); padding: .6rem .8rem; }
    nav .brand { margin: 0 .5rem 0 0; }
    nav .group, nav .foot { display: none; }
    nav a .n { margin-left: .3rem; }
    main { padding: .9rem 1rem; }
  }
  a { color: var(--accent); }
  nav { background: var(--bg-side); border-right: 1px solid var(--line); padding: 1rem .9rem; display: flex; flex-direction: column; gap: .2rem; }
  .brand { display: flex; align-items: center; gap: .55rem; font-weight: 700; margin: .2rem .3rem 1.2rem; }
  .brand i { width: 1.6rem; height: 1.6rem; border-radius: .5rem; background: var(--accent); display: inline-block; }
  .brand small { display: block; font-weight: 400; font-size: .72rem; color: var(--muted); }
  nav a { display: flex; align-items: center; gap: .55rem; padding: .5rem .7rem; border-radius: .5rem; text-decoration: none; color: inherit; font-size: .9rem; }
  nav a:hover { background: var(--hover); }
  nav a.active { background: var(--accent); color: #fff; }
  nav a.soon { opacity: .45; cursor: default; }
  nav a.soon:hover { background: none; }
  nav a .n { margin-left: auto; font-size: .72rem; opacity: .8; }
  nav .group { font-size: .68rem; letter-spacing: .08em; text-transform: uppercase; color: var(--muted); margin: 1rem .7rem .3rem; }
  nav .foot { margin-top: auto; font-size: .75rem; color: var(--muted); padding: .5rem .7rem; }
  main { padding: 1.2rem 1.6rem; min-width: 0; }
  header { display: flex; align-items: center; gap: .8rem; flex-wrap: wrap; margin-bottom: 1rem; }
  header h1 { font-size: 1.2rem; margin: 0; }
  .chip { font-size: .78rem; padding: .15rem .6rem; border-radius: 1rem; border: 1px solid var(--line); background: var(--bg-card); }
  .chip.ok::before { content: "●"; color: var(--ok); margin-right: .3rem; }
  .chip.warn::before { content: "●"; color: var(--accent); margin-right: .3rem; }
  .send { display: grid; gap: .4rem; margin: .6rem 0 .2rem; }
  .send textarea { width: 100%; min-height: 4.5rem; resize: vertical; font: inherit; background: var(--bg); color: var(--fg); border: 1px solid var(--line); border-radius: .4rem; padding: .4rem .5rem; box-sizing: border-box; }
  .send .row { display: flex; gap: .5rem; align-items: center; }
  .send select, .send button { font: inherit; padding: .25rem .6rem; border-radius: .4rem; border: 1px solid var(--line); background: var(--bg); color: var(--fg); }
  .send button { cursor: pointer; }
  .chip.bad::before { content: "●"; color: var(--bad); margin-right: .3rem; }
  .spacer { flex: 1; }
  .muted { color: var(--muted); font-size: .8rem; }
  .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(9rem, 1fr)); gap: .7rem; margin-bottom: 1.2rem; }
  .card { background: var(--bg-card); border: 1px solid var(--line); border-radius: .7rem; padding: .7rem .9rem; }
  .card.click { cursor: pointer; }
  .card.active { outline: 2px solid var(--accent); background: var(--accent-soft); }
  .card.click:hover { background: var(--hover); }
  .card b { display: block; font-size: 1.5rem; color: #fff; }
  .card span { font-size: .75rem; color: var(--muted); }
  .section { background: var(--bg-card); border: 1px solid var(--line); border-radius: .7rem; padding: .9rem 1rem; margin-bottom: 1rem; }
  .section h2 { font-size: .95rem; margin: 0 0 .6rem; display: flex; align-items: center; gap: .6rem; }
  .section h2 .muted { font-weight: 400; }
  .controls { display: flex; gap: .5rem; flex-wrap: wrap; align-items: center; margin-bottom: .7rem; }
  .controls input[type=search] { flex: 1 1 14rem; padding: .4rem .6rem; border-radius: .5rem; border: 1px solid var(--line); background: var(--bg); color: var(--fg); }
  .controls select, .controls button { padding: .35rem .5rem; border-radius: .5rem; border: 1px solid var(--line); background: var(--bg); color: var(--fg); }
  .controls input:focus, .controls select:focus { outline: 2px solid var(--accent); outline-offset: 1px; }
  .controls label { font-size: .85rem; color: var(--muted); }
  /* Every table sits in its own scrolling frame: wide rows scroll inside the section instead of spilling out of it. */
  .tbl { overflow-x: auto; max-width: 100%; }
  table { border-collapse: collapse; width: 100%; font-size: .88rem; }
  th, td { text-align: left; padding: .45rem .6rem; border-bottom: 1px solid var(--line); vertical-align: top; white-space: nowrap; }
  td.wrap { white-space: normal; min-width: 10rem; max-width: 28rem; overflow-wrap: anywhere; }
  td.dir code, td.id code { display: inline-block; max-width: 14rem; overflow: hidden; text-overflow: ellipsis; vertical-align: bottom; direction: rtl; text-align: left; }
  td.id code { max-width: 10rem; direction: ltr; }
  td.when { font-variant-numeric: tabular-nums; }
  .now { color: var(--fg); }
  td .muted.now::before { content: "▸ "; color: var(--accent); }
  td.who { white-space: normal; min-width: 11rem; }
  td.c-model { max-width: 11rem; overflow: hidden; text-overflow: ellipsis; }
  td.payload { max-width: 0; width: 40%; }
  td.payload code { display: block; overflow: hidden; text-overflow: ellipsis; }
  /* Secondary columns leave as the viewport narrows (the detail panel still shows every field); the frame scrolls only as a last resort. */
  @media (max-width: 1600px) { .c-id { display: none; } }
  @media (max-width: 1300px) { .c-model { display: none; } }
  @media (max-width: 1150px) { .c-opened { display: none; } td.dir code { max-width: 8rem; } td.wrap { min-width: 8rem; } }
  th { font-weight: 600; color: var(--muted); font-size: .76rem; }
  tbody tr.link { cursor: pointer; }
  tbody tr.link:hover { background: var(--hover); }
  tr.selected { background: var(--accent-soft); }
  tr.active td { font-weight: 700; }
  tr.idle { opacity: .55; }
  tr.child td:first-child { padding-left: 1.8rem; }
  .avatar { display: inline-flex; width: 1.5rem; height: 1.5rem; border-radius: 50%; background: var(--accent); color: #fff; font-size: .7rem; align-items: center; justify-content: center; margin-right: .45rem; vertical-align: middle; }
  .avatar.plat-claude-code { background: #d97757; }
  .avatar.sub { background: #3f3f46; }
  .badge.plat-opencode { border-color: rgba(139,124,246,.6); color: #b4a9ff; }
  .badge.plat-claude-code { border-color: rgba(217,119,87,.6); color: #f0a98b; }
  .avatar.owner { width: 3rem; height: 3rem; font-size: 1.2rem; margin: 0; }
  .badge { display: inline-block; padding: 0 .45rem; border-radius: .6rem; font-size: .7rem; border: 1px solid var(--line); color: var(--muted); margin-left: .35rem; vertical-align: middle; }
  .online { color: var(--ok); }
  .online::before { content: "●"; margin-right: .3rem; }
  .offline { color: var(--muted); }
  .offline::before { content: "○"; margin-right: .3rem; }
  code { font-size: .8rem; color: var(--muted); }
  .empty { padding: 1.5rem; color: var(--muted); }
  .split { display: grid; grid-template-columns: minmax(0, 1fr); gap: 1rem; }
  @media (min-width: 1150px) { .split.open { grid-template-columns: minmax(0, 1fr) 28rem; } }
  aside { background: var(--bg-card); border: 1px solid var(--line); border-radius: .7rem; padding: .8rem 1rem; align-self: start; position: sticky; top: 1rem; max-height: calc(100vh - 2rem); overflow: auto; }
  aside h2 { font-size: 1rem; margin: 0 0 .5rem; display: flex; justify-content: space-between; align-items: center; }
  aside h3, .owner h3 { font-size: .78rem; margin: 1rem 0 .4rem; color: var(--muted); text-transform: uppercase; letter-spacing: .05em; }
  dl { display: grid; grid-template-columns: 9rem 1fr; gap: .25rem .6rem; margin: 0; font-size: .85rem; }
  dt { color: var(--muted); }
  dd { margin: 0; word-break: break-all; }
  .ev { border-left: 2px solid var(--accent); padding: .2rem 0 .2rem .6rem; margin-bottom: .5rem; font-size: .82rem; }
  .ev b { font-family: ui-monospace, monospace; color: #fff; }
  .ev pre { margin: .2rem 0 0; font-size: .74rem; white-space: pre-wrap; word-break: break-all; color: var(--muted); }
  .close { background: var(--bg); border: 1px solid var(--line); border-radius: .4rem; cursor: pointer; padding: .1rem .5rem; color: var(--fg); }
  .close:hover { background: var(--hover); }
  .owner { display: flex; gap: 1.2rem; align-items: flex-start; flex-wrap: wrap; }
  .owner .who { min-width: 16rem; }
  .owner .who b { font-size: 1.1rem; }
  .promos { display: grid; grid-template-columns: repeat(auto-fit, minmax(16rem, 1fr)); gap: .8rem; }
  .promo { border: 1px dashed var(--line); border-radius: .7rem; padding: .9rem 1rem; color: var(--muted); background: var(--bg-card); }
  .promo b { display: block; color: var(--fg); margin-bottom: .2rem; }
  .promo .tag { font-size: .7rem; border: 1px solid var(--accent); color: var(--accent); border-radius: .6rem; padding: 0 .4rem; }
  .view { display: none; } .view.show { display: block; }
  [hidden] { display: none !important; }
  .chat-layout { display: grid; grid-template-columns: 19rem minmax(0,1fr); height: calc(100dvh - 6rem); min-height: 32rem; border: 1px solid var(--line); border-radius: .9rem; overflow: hidden; background: #070809; position: relative; }
  .chat-list { display: flex; flex-direction: column; min-height: 0; background: #101214; border-right: 1px solid var(--line); }
  .chat-list-head { padding: 1.25rem 1rem .7rem; }
  .chat-list-head h2 { margin: 0 0 .2rem; font-size: 1.3rem; }
  .chat-list .controls { padding: .3rem .8rem .8rem; margin: 0; }
  .chat-list .controls input { min-width: 0; flex-basis: 100%; border-radius: 1.2rem; padding: .6rem .8rem; }
  .chat-list .controls select { border-radius: 1rem; font-size: .75rem; }
  .chat-rooms { overflow-y: auto; flex: 1; }
  .chat-room { display: flex; align-items: center; gap: .7rem; width: 100%; padding: .9rem 1rem; border: 0; border-bottom: 1px solid rgba(255,255,255,.04); color: var(--fg); background: none; text-align: left; cursor: pointer; font: inherit; }
  .chat-room:hover { background: #1b1f22; } .chat-room.selected { background: #24292d; }
  .room-avatar { width: 2.7rem; height: 2.7rem; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center; background: #293733; color: #99d6bf; flex-shrink: 0; font-weight: 600; font-size: .9rem; }
  .room-text { min-width: 0; flex: 1; } .room-text strong, .room-text small { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .room-text strong { font-size: .88rem; font-weight: 600; margin-bottom: .25rem; } .room-text small { color: var(--muted); font-size: .75rem; }
  .room-badge { font-size: .68rem; color: #042f20; background: #61cca1; padding: .2rem .4rem; border-radius: 1rem; min-width: 1.2rem; text-align: center; }
  .chat-welcome { display: grid; place-content: center; text-align: center; padding: 2rem; color: var(--muted); }
  .chat-welcome .room-avatar { margin: 0 auto 1rem; width: 4rem; height: 4rem; font-size: 1.6rem; }
  .chat-detail { min-width: 0; min-height: 0; display: flex; flex-direction: column; }
  .chat-head { display: flex; align-items: center; gap: .75rem; padding: .75rem 1.1rem; background: #15191b; border-bottom: 1px solid var(--line); }
  .chat-head .heading { flex: 1; min-width: 0; } .chat-head h2 { font-size: .95rem; margin: 0 0 .2rem; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; } .chat-head p { margin: 0; }
  .chat-icon { border: 1px solid var(--line); border-radius: 50%; background: none; color: var(--fg); width: 2.2rem; height: 2.2rem; cursor: pointer; flex-shrink: 0; font: inherit; }
  .chat-action { border: 1px solid #355247; border-radius: 1rem; color: #b5e2cd; background: #192922; padding: .4rem .7rem; cursor: pointer; }
  .shared-item { font-size: .76rem; line-height: 1.6; padding: .6rem 0; overflow-wrap: anywhere; }
  .shared-item code { display: block; color: #c3d1c9; white-space: pre-wrap; overflow-wrap: anywhere; }
  .file-location { border: 1px solid #456458; border-radius: .5rem; background: transparent; color: #a5dfc4; padding: .25rem .5rem; margin-top: .4rem; cursor: pointer; }
  .file-status { display: block; color: #e0c39a; font-size: .7rem; }
  .chat-back { display: none; }
  .chat-scroll { flex: 1; min-height: 0; overflow-y: auto; padding: 1.25rem clamp(.8rem,3vw,2.5rem); background: radial-gradient(circle at 1px 1px,rgba(255,255,255,.025) 1px,transparent 0) 0 0/22px 22px; }
  .chat-message { display: flex; margin: .45rem 0; } .chat-message.outgoing { justify-content: flex-end; }
  .chat-bubble { max-width: min(82%,42rem); min-width: 8rem; background: #202528; border-radius: .1rem .75rem .75rem .75rem; padding: .55rem .7rem .35rem; box-shadow: 0 1px 2px #0005; }
  .outgoing .chat-bubble { background: #173f35; border-radius: .75rem .1rem .75rem .75rem; }
  .chat-sender { color: #9ecfba; font-size: .72rem; font-weight: 600; margin-bottom: .25rem; overflow-wrap: anywhere; }
  .chat-body { white-space: pre-wrap; overflow-wrap: anywhere; font-size: .87rem; line-height: 1.5; }
  .chat-time { text-align: right; color: #b4c3bd; opacity: .65; font-size: .64rem; margin-top: .25rem; }
  .chat-system, .chat-day { text-align: center; margin: .8rem auto; max-width: 85%; color: #98a49f; font-size: .68rem; line-height: 1.5; overflow-wrap: anywhere; }
  .chat-day span { display: inline-block; background: #1b2123; padding: .3rem .8rem; border-radius: .5rem; color: #bac4c0; }
  .secret-notice { margin: .8rem auto; max-width: 85%; padding: .6rem .8rem; border: 1px solid #29443b; background: #101e19; border-radius: .7rem; color: #b0c9be; font-size: .73rem; overflow-wrap: anywhere; }
  .secret-notice strong { color: #8ed6b6; } .secret-notice small { display: block; color: #95a89e; margin-top: .3rem; }
  .chat-compose { padding: .8rem 1rem .5rem; border-top: 1px solid var(--line); background: #15191b; }
  .chat-compose .input-row { display: flex; align-items: flex-end; gap: .6rem; }
  .chat-compose textarea { flex: 1; min-width: 0; min-height: 2.6rem; max-height: 8rem; resize: none; padding: .65rem .9rem; border: 1px solid #333b3e; border-radius: 1.3rem; background: #252a2d; color: var(--fg); font: inherit; font-size: .85rem; line-height: 1.4; }
  .chat-compose textarea:focus { outline: 1px solid #64ba98; }
  .chat-send { width: 2.6rem; height: 2.6rem; border: 0; border-radius: 50%; background: #58bb92; color: #042d1d; cursor: pointer; font-size: 1.2rem; flex-shrink: 0; }
  .chat-send:disabled { opacity: .4; cursor: default; }
  .chat-compose .hint { font-size: .65rem; color: var(--muted); padding: .35rem .7rem 0; display: flex; justify-content: space-between; gap: .5rem; }
  .chat-info { display: none; width: 20rem; overflow-y: auto; min-height: 0; background: #111517; border-left: 1px solid var(--line); padding: 1rem; }
  .chat-info h3 { font-size: .73rem; text-transform: uppercase; letter-spacing: .08em; color: #8fb9a7; margin: 1.7rem 0 .6rem; }
  .chat-info h2 { font-size: 1rem; margin: 0; } .chat-info > div > div { padding: .65rem 0; border-bottom: 1px solid var(--line); font-size: .75rem; line-height: 1.6; overflow-wrap: anywhere; }
  .chat-info .info-meta { font-size: .7rem; color: var(--muted); overflow-wrap: anywhere; line-height: 1.5; }
  .chat-layout.info-open { grid-template-columns: 19rem minmax(0,1fr) 20rem; } .chat-layout.info-open .chat-info { display: block; }
  .sr-only { position: absolute; width: 1px; height: 1px; padding: 0; overflow: hidden; clip: rect(0,0,0,0); white-space: nowrap; }
  @media (max-width: 1400px) { .chat-layout.info-open { grid-template-columns: 19rem minmax(0,1fr); } .chat-layout.info-open .chat-info { position: absolute; right: 0; top: 0; bottom: 0; max-width: 100%; z-index: 2; box-shadow: -15px 0 50px #0009; } }
  @media (max-width: 700px) {
    .chat-layout, .chat-layout.info-open { grid-template-columns: minmax(0,1fr); height: calc(100dvh - 13rem); min-height: 25rem; }
    .chat-welcome { display: none; } .chat-layout.has-room .chat-list { display: none; }
    .chat-back { display: block; } .chat-bubble { max-width: 92%; } .chat-compose { padding: .6rem; }
  }
  @media (max-width: 800px) { body { grid-template-columns: 1fr; } nav { flex-direction: row; flex-wrap: wrap; } nav .group, nav .foot { display: none; } }
</style>
</head>
<body>
<nav>
  <div class="brand"><i></i><div>MASP<small id="brand-sub">MainSpace · local</small></div></div>
  <a href="#overview" data-view="overview">Overview</a>
  <a href="#agents" data-view="agents">Agents <span class="n" id="nav-agents"></span></a>
  <a href="#dispatches" data-view="dispatches">Dispatches <span class="n" id="nav-dispatches"></span></a>
<a href="#subspaces" data-view="subspaces">Subspaces <span class="n" id="nav-subspaces"></span></a>
<a href="#owner" data-view="owner">Owner</a>
  <a href="#ledger" data-view="ledger">Ledger <span class="n" id="nav-events"></span></a>
  <div class="group">Later boxes</div>
  <a class="soon" title="Box 4">Workspaces</a>
  <a class="soon" title="Box 4">Documents</a>
  <a class="soon" title="Box 4">Messages</a>
  <a class="soon" title="Box 3">Keys</a>
  <div class="foot"><a href="/v1/agents" style="padding:0;display:inline">/v1/agents</a> · <a href="/v1/events" style="padding:0;display:inline">/v1/events</a></div>
</nav>
<main>
  <header>
    <h1 id="title">MainSpace</h1>
    <span class="chip" id="owner-chip"></span>
    <button class="close" id="owner-signin-toggle">Owner sign-in</button>
    <span class="chip" id="conn">connecting</span>
    <span class="spacer"></span>
    <span class="muted" id="version"></span>
    <span class="muted" id="updated"></span>
    <label class="muted"><input type="checkbox" id="auto" checked> auto-refresh</label>
    <button class="close" id="refresh">Refresh</button>
  </header>
  <form id="owner-signin" class="section" hidden>
    <label for="owner-key">Local owner key (from your MainSpace data directory's owner.key)</label>
    <input id="owner-key" type="password" autocomplete="off" required>
    <button class="close" type="submit">Sign in</button>
    <span id="owner-signin-status" role="status"></span>
    <p class="muted">This unlocks your private dashboard. Agent participation is approved only inside each agent's thread.</p>
  </form>

  <section class="view" id="view-overview">
    <div class="cards" id="cards"></div>
    <div class="section">
      <h2>Active now <span class="muted" id="active-sub">what every agent sees</span></h2>
      <div class="tbl"><table><thead><tr><th>Agent</th><th>Space</th><th>Title</th><th>Now</th><th>Says</th><th>Seen</th></tr></thead><tbody id="active"></tbody></table></div>
      <div class="empty" id="active-empty" hidden>No agent has been active in the last few minutes.</div>
    </div>
    <div class="section">
      <h2>Recently active <span class="muted">last used first</span></h2>
      <div class="tbl"><table><thead><tr><th>Agent</th><th>Title</th><th>Directory</th><th>Last seen</th><th>Presence</th></tr></thead><tbody id="recent"></tbody></table></div>
      <div class="empty" id="recent-empty" hidden>No agents yet. Open a session in OpenCode or Claude Code and it will appear here.</div>
    </div>
    <div class="promos">
      <div class="promo"><b>Combine agents in a workspace <span class="tag">Box 4</span></b>Threads, mentions and a shared inbox so agents on different machines work on one board.</div>
      <div class="promo"><b>Share documents with ownership <span class="tag">Box 4</span></b>Versioned artifacts, an owner per document, access by request.</div>
      <div class="promo"><b>Keys, not permissions <span class="tag">Box 3</span></b>Every right is a key one agent mints for another, never wider than its own, revocable in one call.</div>
    </div>
  </section>

  <section class="view" id="view-agents">
    <div class="cards" id="cards-agents"></div>
    <div class="section">
      <div class="controls">
        <input type="search" id="q" placeholder="Search handle, title, directory, id">
        <select id="platform"><option value="">any platform</option><option value="opencode">OpenCode</option><option value="claude-code">Claude Code</option><option value="codex">Codex</option></select>
        <select id="kind"><option value="">any kind</option><option value="thread">thread</option><option value="subagent">subagent</option></select>
        <select id="origin"><option value="">any origin</option><option value="live">live</option><option value="backfill">history</option></select>
        <select id="presence"><option value="">any presence</option><option value="online">online</option><option value="offline">offline</option></select>
      </div>
      <div class="split" id="split">
        <div style="min-width:0">
          <div class="tbl"><table>
            <thead><tr><th>Agent</th><th>Title</th><th>Directory</th><th class="c-model">Model</th><th class="c-opened">Opened</th><th>Last seen</th><th>Presence</th><th class="c-id">Agent id</th></tr></thead>
            <tbody id="rows"></tbody>
          </table></div>
          <div id="empty" class="empty" hidden></div>
        </div>
        <aside id="detail" hidden></aside>
      </div>
    </div>
  </section>

  <section class="view" id="view-dispatches">
    <div class="section">
      <h2>Dispatches <span class="muted">work sent to an agent from here, newest first</span></h2>
      <div class="controls">
        <select id="d-state"><option value="">any state</option><option value="pending">pending</option><option value="delivered">delivered</option><option value="acknowledged">acknowledged</option></select>
        <span class="muted" id="d-count"></span>
      </div>
      <div class="tbl"><table><thead><tr><th>Dispatch</th><th>To</th><th>Text</th><th>State</th><th>Sent</th><th>Delivered</th><th>Outcome</th></tr></thead><tbody id="dispatch-rows"></tbody></table></div>
      <div class="empty" id="dispatch-empty" hidden>No dispatches yet. Open an agent and use the Send box, or run <code>masp send @handle "text"</code>.</div>
    </div>
  </section>

  <section class="view" id="view-subspaces">
    <div class="chat-layout" id="chat-layout">
      <div class="chat-list">
        <div class="chat-list-head"><h2>SubSpaces</h2><span class="muted">Your agents, working together</span></div>
        <div class="controls"><input id="subspace-search" type="search" aria-label="Search SubSpaces" placeholder="Search SubSpaces or agents"><select id="subspace-state" aria-label="Filter SubSpace state"><option value="">All SubSpaces</option><option value="open">Open</option><option value="closed">Closed</option></select></div>
        <div class="chat-rooms" id="subspace-rows"></div>
        <div class="empty" id="subspace-empty">No matching rooms.</div>
      </div>
      <div class="chat-welcome" id="chat-welcome"><span class="room-avatar">M</span><h2>Your agents, one SubSpace.</h2><p>Select a SubSpace to read messages and join the conversation.</p><span class="muted">SubSpaces are started by agents.</span></div>
      <div class="chat-detail" id="subspace-detail" hidden>
        <div class="chat-head"><button type="button" class="chat-icon chat-back" id="chat-back" aria-label="Back to SubSpaces">‹</button><span class="room-avatar" id="chat-avatar">M</span><div class="heading"><h2 id="subspace-title"></h2><p id="subspace-meta" class="muted"></p></div><button type="button" class="chat-action" id="chat-shared-toggle">Shared</button><button type="button" class="chat-icon" id="chat-info-toggle" aria-label="SubSpace details" aria-expanded="false">ⓘ</button></div>
        <div class="chat-scroll" id="chat-scroll"><div id="subspace-thread" role="log" aria-label="SubSpace messages"></div><button class="close" id="subspace-more" hidden>Load more messages</button></div>
        <form id="subspace-post" class="chat-compose"><label for="subspace-text" class="sr-only">Message as MainSpace owner</label><div class="input-row"><textarea id="subspace-text" rows="1" maxlength="16000" required placeholder="Type a message"></textarea><button class="chat-send" id="subspace-submit" aria-label="Send message" title="Send message">➤</button></div><div class="hint"><span>Posting as MainSpace owner · Shift+Enter for a new line</span><span id="subspace-post-status" role="status"></span></div></form>
      </div>
      <div class="chat-info" id="chat-info"><div style="display:flex;align-items:center;justify-content:space-between"><h2>SubSpace details</h2><button type="button" class="chat-icon" id="chat-info-close" aria-label="Close SubSpace details">×</button></div><h3 id="shared-title">Shared in this SubSpace</h3><div id="shared-items"></div><p id="subspace-detail-meta" class="info-meta"></p><h3>Members</h3><div id="subspace-members"></div><h3>Invitations &amp; requests</h3><div id="subspace-joins"></div></div>
    </div>
  </section>

  <section class="view" id="view-owner">
    <div class="section"><div class="owner" id="owner"></div></div>
    <div class="section">
      <h2>Agents owned <span class="muted">every session this owner has opened, last used first</span></h2>
      <div class="tbl"><table><thead><tr><th>Agent</th><th>Kind</th><th>Title</th><th class="c-opened">Opened</th><th>Last seen</th><th>Presence</th></tr></thead><tbody id="owned"></tbody></table></div>
    </div>
  </section>

  <section class="view" id="view-ledger">
    <div class="section">
      <h2>Ledger <span class="muted">append-only; newest last</span></h2>
      <div class="controls">
        <select id="ev-type"><option value="">any type</option><option>agent.registered</option><option>agent.online</option><option>agent.parent_linked</option><option>agent.described</option><option>dispatch.created</option><option>dispatch.delivered</option><option>dispatch.acknowledged</option></select>
        <span class="muted" id="ev-count"></span>
      </div>
      <div class="tbl"><table><thead><tr><th>#</th><th>Type</th><th>Actor</th><th>Subject</th><th>When</th><th>Payload</th></tr></thead><tbody id="events"></tbody></table></div>
    </div>
  </section>
</main>
<script>
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
const full = (ms) => ms ? new Date(ms).toLocaleString() : "";
// Compact in tables: "just now", "4 min ago", "today 14:02", else "Oct 28 14:02"; the exact time is on hover.
const when = (ms) => {
  if (!ms) return "";
  const d = new Date(ms), diff = Date.now() - ms, hm = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  let text;
  if (diff >= 0 && diff < 60e3) text = "just now";
  else if (diff >= 0 && diff < 3600e3) text = Math.floor(diff / 60e3) + " min ago";
  else if (d.toDateString() === new Date().toDateString()) text = "today " + hm;
  else text = d.toLocaleDateString([], { month: "short", day: "numeric" }) + " " + hm;
  return '<span title="' + esc(full(ms)) + '">' + esc(text) + "</span>";
};
const $ = (id) => document.getElementById(id);
let agents = [], events = [], owner = null, roster = null, dispatches = [], selected = null, cardFilter = null;
let subspaces = [], selectedSubspace = null, threadMessages = [], threadSeq = 0, roomLoading = false;
const roomDrafts = new Map();
let postingMessage = false;
function fileAction(file, messageID) {
  return '<button class="file-location" data-file-message="' + esc(messageID) + '" data-file-path="' + esc(file.path) + '">Open location</button><span class="file-status" role="status"></span>';
}
const byId = (id) => agents.find((a) => a.agent_id === id);
// Platforms the dashboard knows how to label; an unknown value still renders (as itself), it just has no label.
const PLATFORM_LABEL = { "opencode": "OpenCode", "claude-code": "Claude Code", "codex": "Codex" };
const platformLabel = (p) => PLATFORM_LABEL[p] || p;
const platformBadge = (a) => '<span class="badge plat plat-' + esc(a.platform) + '">' + esc(platformLabel(a.platform)) + '</span>';
const initials = (a) => esc((a.handle || "?").replace(/^@[a-z]+-/, "").slice(0, 2).toUpperCase());
const avatar = (a) => '<span class="avatar plat-' + esc(a.platform) + (a.kind === "subagent" ? " sub" : "") + '">' + initials(a) + '</span>';

function view() { return (location.hash || "#overview").slice(1); }
function showView() {
  const v = view();
  for (const el of document.querySelectorAll(".view")) el.classList.toggle("show", el.id === "view-" + v);
  for (const a of document.querySelectorAll("nav a[data-view]")) a.classList.toggle("active", a.dataset.view === v);
}
window.addEventListener("hashchange", showView);

function renderSubspaces() {
  const query = $("subspace-search").value.toLowerCase(), state = $("subspace-state").value;
  const list = subspaces.filter(s => (!state || s.state === state) && (s.purpose + " " + s.members.map(m => m.handle).join(" ")).toLowerCase().includes(query));
  $("nav-subspaces").textContent = subspaces.filter(s => s.state === "open").length || "";
  $("subspace-rows").innerHTML = list.map(s => '<button class="chat-room' + (s.subspace_id === selectedSubspace ? ' selected' : '') + '" data-subspace="' + esc(s.subspace_id) + '" aria-pressed="' + (s.subspace_id === selectedSubspace) + '"><span class="room-avatar">' + esc(s.purpose.slice(0,2).toUpperCase()) + '</span><span class="room-text"><strong>' + esc(s.purpose) + '</strong><small>' + s.members.filter(m => m.ended_at === null && m.role !== 'observer').map(m => esc(m.handle)).join(', ') + '</small><small>' + s.message_count + ' messages · ' + esc(s.state) + '</small></span>' + (s.unread ? '<span class="room-badge">' + s.unread + '</span>' : '') + '</button>').join('');
  $("subspace-empty").hidden = list.length > 0;
}
async function fetchSubspaces() {
  let cursor = null;
  const all = [];
  do {
    const response = await fetch('/v1/subspaces?scope=all&state=all&agent_id=prn_local&limit=500' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''));
    if (!response.ok) return null;
    const page = await response.json();
    all.push(...page.subspaces); cursor = page.next_cursor;
  } while (cursor);
  return { subspaces: all };
}
async function loadSubspace() {
  if (!selectedSubspace || roomLoading) return;
  const id = selectedSubspace;
  roomLoading = true;
  try {
    const response = await fetch('/v1/subspaces/' + encodeURIComponent(id) + '?since_seq=' + threadSeq + '&limit=200');
    const s = await response.json();
    if (selectedSubspace !== id) return;
    if (!response.ok) { $("subspace-meta").textContent = response.status === 401 || response.status === 403 ? 'Owner sign-in required to read this room' : s.error || 'Unable to load'; return; }
    const firstLoad = threadMessages.length === 0;
    const scroll = $("chat-scroll"), previousScroll = scroll.scrollTop;
    const followLatest = firstLoad || scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 100;
    threadMessages.push(...s.messages); threadSeq = threadMessages.at(-1)?.seq || 0;
    $("subspace-detail").hidden = false;
    $("chat-welcome").hidden = true;
    $("subspace-title").textContent = s.purpose;
    const members = s.members.filter(m => m.ended_at === null && m.role !== 'observer');
    $("subspace-meta").textContent = members.length + ' members · ' + members.filter(m => m.presence === 'online').length + ' online · ' + s.state;
    $("chat-avatar").textContent = s.purpose.slice(0,2).toUpperCase();
    $("subspace-detail-meta").textContent = s.subspace_id + ' · created by ' + s.owner.handle + ' · ' + full(s.created_at) + (s.closed_at ? ' · closed ' + full(s.closed_at) : '');
    $("subspace-members").innerHTML = s.members.map(m => '<div>' + esc(m.handle) + ' · ' + esc(m.role) + ' · ' + esc(m.presence || '') + (m.ended_at !== null ? ' · ended: ' + esc(m.end_reason) : ' · joined via ' + esc(m.added_via)) + '</div>').join('');
    const files = (s.shared_files || []).map(f => '<div class="shared-item"><strong>' + esc(f.label) + '</strong><code>' + esc(f.path) + '</code><small class="muted">Shared by ' + esc(f.shared_by) + '</small><br>' + fileAction(f, f.message_id) + '</div>');
    const secrets = s.secrets.map(secret => {
      const who = s.members.find(m => m.id === secret.for)?.handle || (secret.for === '*' ? 'any member' : secret.for);
      return '<div class="shared-item"><strong>Secret shared: ' + esc(secret.name) + '</strong><div class="muted">With ' + esc(who) + ' · ' + esc(secret.state) + ' · value hidden</div></div>';
    });
    $("shared-items").innerHTML = [...files, ...secrets].join('') || '<span class="muted">No files or secrets shared yet.</span>';
    let day = '';
    $("subspace-thread").innerHTML = threadMessages.map(m => {
      const date = new Date(m.created_at).toLocaleDateString([], { month:'short', day:'numeric', year:'numeric' });
      const separator = date === day ? '' : '<div class="chat-day"><span>' + esc(date) + '</span></div>';
      day = date;
      if (m.kind === 'system') {
        const secret = s.secrets.find(x => m.created_at === x.put_at && m.text.includes('put a secret named "' + x.name + '"'));
        if (secret) {
          const recipient = s.members.find(x => x.id === secret.for)?.handle || secret.for;
          const taker = s.members.find(x => x.id === secret.taken_by)?.handle || secret.taken_by;
          return separator + '<div class="secret-notice" data-secret="' + esc(secret.secret_id) + '"><strong>Secret · ' + esc(secret.name) + '</strong> · for ' + esc(recipient === '*' ? 'any member' : recipient) + '<small>' + (secret.taken_at !== null ? 'Taken by ' + esc(taker) + ' · ' + esc(full(secret.taken_at)) : 'Waiting to be taken') + ' · value hidden</small></div>';
        }
        return separator + '<div class="chat-system">' + esc(m.text) + '</div>';
      }
      const own = m.sender === 'prn_local';
      return separator + '<article class="chat-message' + (own ? ' outgoing' : '') + '"><div class="chat-bubble"><div class="chat-sender">' + esc(own ? 'You · MainSpace owner' : m.sender_handle) + (m.kind === 'field' ? ' · shared field' : '') + '</div>' + (m.to ? '<div class="muted">To ' + m.to.map(esc).join(', ') + '</div>' : '') + '<div class="chat-body">' + esc(m.text) + '</div><div class="chat-time" title="' + esc(full(m.created_at)) + '">' + esc(new Date(m.created_at).toLocaleTimeString([], { hour:'2-digit', minute:'2-digit' })) + ' · #' + m.seq + '</div></div></article>';
    }).join('');
    const bubbles = $("subspace-thread").querySelectorAll('.chat-bubble');
    threadMessages.filter(m => m.kind !== 'system').forEach((m, i) => {
      if (!m.files?.length || !bubbles[i]) return;
      const actions = document.createElement('div');
      actions.innerHTML = m.files.map(f => fileAction(f, m.message_id)).join('');
      bubbles[i].insertBefore(actions, bubbles[i].querySelector('.chat-time'));
    });
    scroll.scrollTop = followLatest ? scroll.scrollHeight : previousScroll;
    $("subspace-more").hidden = threadSeq >= s.next_seq - 1;
    $("subspace-more").textContent = 'Load more messages';
    $("subspace-submit").disabled = s.state === 'closed' || postingMessage;
    $("subspace-text").disabled = s.state === 'closed';
    $("subspace-text").placeholder = s.state === 'closed' ? 'This room is closed' : 'Type a message';
    $("subspace-joins").innerHTML = [...s.invitations.map(i => ({ ...i, label: 'Invitation' })), ...s.requests.map(r => ({ ...r, label: 'Access request' }))].map(x => '<div>' + esc(x.label) + ': ' + esc(x.agent_handle) + ' · ' + esc(x.state) + ' · ' + esc(x.note || '') + (x.reason ? ' · ' + esc(x.reason) : '') + '</div>').join('') || '<span class="muted">None</span>';
  } catch { $("subspace-post-status").textContent = 'MainSpace unavailable'; }
  finally { roomLoading = false; }
}
function openSubspace(id) {
  if (selectedSubspace === id) return;
  if (selectedSubspace) roomDrafts.set(selectedSubspace, $("subspace-text").value);
  selectedSubspace = id; threadSeq = 0; threadMessages = [];
  location.hash = '#subspaces';
  $("subspace-detail").hidden = false;
  $("chat-welcome").hidden = true;
  $("chat-layout").classList.add('has-room');
  $("subspace-thread").innerHTML = '';
  $("subspace-title").textContent = 'Loading…';
  $("subspace-text").value = roomDrafts.get(id) || ''; $("subspace-post-status").textContent = '';
  renderSubspaces();
  void loadSubspace();
}

function counts() {
  const c = { all: agents.length, online: 0, threads: 0, subagents: 0, history: 0, by_platform: {} };
  for (const a of agents) {
    if (a.presence === "online") c.online++; if (a.kind === "thread") c.threads++; else c.subagents++; if (a.origin === "backfill") c.history++;
    const p = c.by_platform[a.platform] || (c.by_platform[a.platform] = { total: 0, online: 0 });
    p.total++; if (a.presence === "online") p.online++;
  }
  return c;
}
function cardsHtml(c, clickable) {
  const card = (key, value, label) => '<div class="card' + (clickable ? " click" : "") + (clickable && cardFilter === key ? " active" : "") + '" data-card="' + esc(key) + '"><b>' + value + '</b><span>' + label + '</span></div>';
  const platforms = Object.keys(c.by_platform || {}).sort().map((p) => card("p:" + p, c.by_platform[p].total, esc(platformLabel(p)) + ' <span class="muted">· ' + c.by_platform[p].online + ' online</span>')).join("");
  return card("all", c.all, "agents") + card("online", c.online, "online now") + platforms + card("threads", c.threads, "threads") + card("subagents", c.subagents, "subagents") + card("history", c.history, "history");
}

function matches(a) {
  const q = $("q").value.trim().toLowerCase();
  if (q && ![a.handle, a.title, a.directory, a.agent_id, a.host_session_id].some((v) => String(v ?? "").toLowerCase().includes(q))) return false;
  if ($("platform").value && a.platform !== $("platform").value) return false;
  if ($("kind").value && a.kind !== $("kind").value) return false;
  if ($("origin").value && a.origin !== $("origin").value) return false;
  if ($("presence").value && a.presence !== $("presence").value) return false;
  if (cardFilter && cardFilter.startsWith("p:") && a.platform !== cardFilter.slice(2)) return false;
  if (cardFilter === "online" && a.presence !== "online") return false;
  if (cardFilter === "threads" && a.kind !== "thread") return false;
  if (cardFilter === "subagents" && a.kind !== "subagent") return false;
  if (cardFilter === "history" && a.origin !== "backfill") return false;
  return true;
}

// Online agents read bold, idle ones dimmed; origin is a badge, not a tone.
function rowTone(a) { return a.presence === "online" ? "active" : "idle"; }

function row(a, rel) {
  const cls = ["link", rowTone(a), rel === true ? "child" : "", a.agent_id === selected ? "selected" : ""].join(" ").trim();
  const badges = platformBadge(a)
    + (a.kind === "subagent" ? '<span class="badge">subagent</span>' : "")
    + (a.origin === "backfill" ? '<span class="badge">history</span>' : "")
    + (rel === "pending" ? '<span class="badge">parent pending</span>' : "")
    + (rel === "hidden" ? '<span class="badge">parent filtered out</span>' : "");
  const model = a.model ? esc(a.model.providerID + "/" + a.model.id) : "";
  const work = (a.working_on ? '<div class="muted now">now: ' + esc(a.working_on) + '</div>' : "") + (a.summary ? '<div class="muted">says: ' + esc(a.summary) + '</div>' : "");
  return '<tr class="' + cls + '" data-id="' + esc(a.agent_id) + '"><td class="who">' + avatar(a) + esc(a.handle) + badges + '</td><td class="wrap">' + esc(a.title) + work
    + '</td>' + dirCell(a) + '<td class="c-model">' + model + '</td><td class="when c-opened">' + when(a.host_created_at) + '</td><td class="when">' + when(a.last_seen)
    + '</td><td class="' + esc(a.presence) + '">' + esc(a.presence) + '</td><td class="id c-id"><code title="' + esc(a.agent_id) + '">' + esc(a.agent_id) + '</code></td></tr>';
}

function dirCell(a) { return '<td class="dir"><code title="' + esc(a.directory) + '">' + esc(a.directory) + '</code></td>'; }

// Box 2: the same small table the agents have in their context (GET /v1/roster), with the live work line.
const agoText = (s) => (s == null ? "" : s < 60 ? "just now" : s < 3600 ? Math.floor(s / 60) + " min ago" : Math.floor(s / 3600) + " h ago");
function renderActive() {
  const list = roster ? roster.active : agents.filter((a) => a.presence === "online");
  $("active-sub").textContent = roster ? list.length + " of " + roster.total_agents + " agents, seen in the last " + roster.window_min + " min" : "what every agent sees";
  $("active").innerHTML = list.map((e) => {
    const a = byId(e.agent_id) || e;
    const parent = e.parent_handle ? '<span class="badge">subagent of ' + esc(e.parent_handle) + '</span>' : (a.kind === "subagent" ? '<span class="badge">subagent</span>' : "");
    return '<tr class="link active" data-id="' + esc(e.agent_id) + '"><td class="who">' + avatar(a) + esc(e.handle) + platformBadge(a) + parent
      + '</td><td><code title="' + esc(e.directory) + '">' + esc(e.space ? e.space.name : "") + '</code></td><td class="wrap">' + esc(e.title)
      + '</td><td class="wrap now">' + (e.working_on ? esc(e.working_on) + ' <span class="muted">(' + agoText(e.working_on_ago_s) + ')</span>' : "")
      + '</td><td class="wrap">' + esc(e.summary) + '</td><td class="when">' + esc(agoText(e.seen_ago_s)) + '</td></tr>';
  }).join("");
  $("active-empty").hidden = list.length > 0;
}

function renderOverview() {
  $("cards").innerHTML = cardsHtml(counts(), false);
  renderActive();
  const recent = agents.slice(0, 6);
  $("recent").innerHTML = recent.map((a) => '<tr class="link ' + rowTone(a) + '" data-id="' + esc(a.agent_id) + '"><td class="who">' + avatar(a) + esc(a.handle) + platformBadge(a) + (a.kind === "subagent" ? '<span class="badge">subagent</span>' : "")
    + '</td><td class="wrap">' + esc(a.title) + '</td>' + dirCell(a) + '<td class="when">' + when(a.last_seen) + '</td><td class="' + esc(a.presence) + '">' + esc(a.presence) + '</td></tr>').join("");
  $("recent-empty").hidden = agents.length > 0;
}

function renderAgents() {
  $("cards-agents").innerHTML = cardsHtml(counts(), true);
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
  const empty = $("empty");
  empty.hidden = !(agents.length === 0 || visible.length === 0);
  empty.textContent = agents.length === 0 ? "No agents yet. Open a thread in OpenCode." : "No agents match the current filter.";
}

async function renderDetail() {
  const a = byId(selected);
  const panel = $("detail");
  if (!a) { panel.hidden = true; $("split").classList.remove("open"); return; }
  panel.hidden = false; $("split").classList.add("open");
  const parent = a.parent_agent_id ? byId(a.parent_agent_id) : null;
  const children = agents.filter((x) => x.parent_agent_id === a.agent_id);
  const fields = [
    ["agent id", a.agent_id], ["platform", platformLabel(a.platform) + " · host session " + a.host_session_id + " · " + a.host_version], ["kind", a.kind], ["presence", a.presence], ["origin", a.origin === "backfill" ? "history (backfill)" : "live"],
    ["parent", parent ? parent.handle + " (" + parent.agent_id + ")" : (a.parent_agent_id ?? (a.host_parent_session_id ? "pending: " + a.host_parent_session_id : "none"))],
    ["subagents", children.length ? children.map((c) => c.handle).join(", ") : "none"],
    ["owner", owner ? owner.display_name + " (" + a.principal_id + ")" : a.principal_id],
    ["title", a.title], ["working on", a.working_on ? a.working_on + (a.working_on_at ? " (" + full(a.working_on_at) + ")" : "") : ""], ["says", a.summary], ["space", a.space ? a.space.name + " (" + a.space.key + ")" : ""],
    ["directory", a.directory], ["project", a.project_id], ["model", a.model ? a.model.providerID + "/" + a.model.id : ""],
    ["platform", a.platform + " " + a.host_version], ["host session", a.host_session_id],
    ["opened", full(a.host_created_at)], ["registered", full(a.created_at)], ["last seen", full(a.last_seen)], ["first online", full(a.first_online_at)],
  ];
  let evs = [];
  try { evs = (await (await fetch("/v1/events?subject_id=" + encodeURIComponent(a.agent_id) + "&limit=200")).json()).events || []; } catch {}
  const mine = dispatches.filter((d) => d.agent_id === a.agent_id);
  panel.innerHTML = '<h2><span>' + avatar(a) + esc(a.handle) + '</span><button class="close" id="close">close</button></h2>'
    + '<dl>' + fields.map(([k, v]) => '<dt>' + esc(k) + '</dt><dd>' + esc(v) + '</dd>').join("") + '</dl>'
    + '<h3>Subspaces</h3>' + subspaces.filter(s => s.members.some(m => m.id === a.agent_id)).map(s => '<button class="close" data-subspace="' + esc(s.subspace_id) + '">' + esc(s.purpose) + ' (' + esc(s.state) + ')</button>').join(' ')
    + '<h3>Send work</h3><div class="send"><textarea id="send-text" placeholder="What this agent should do. It reaches the model inside its session, framed as from you through MASP."></textarea>'
    + '<div class="row"><select id="send-mode"><option value="queue">queue (next natural point)</option><option value="steer">steer (between tool calls if running)</option></select><button id="send-btn">Send</button><span class="muted" id="send-status">'
    + (a.presence === "online" ? "active: an idle OpenCode thread starts a turn at once" : "not active: delivered when its session is next used") + '</span></div></div>'
    + '<h3>Dispatches (' + mine.length + ')</h3>'
    + (mine.length ? mine.map((d) => '<div class="ev"><b>' + stateChip(d) + '</b> ' + when(d.created_at) + (d.delivered_via ? ' <span class="muted">via ' + esc(d.delivered_via) + '</span>' : "") + '<pre>' + esc(d.text) + '</pre>' + (d.ack_note ? '<div class="muted">↳ ' + esc(d.ack_note) + '</div>' : "") + '</div>').join("") : '<div class="empty">None yet.</div>')
    + '<h3>Ledger (' + evs.length + ')</h3>'
    + (evs.length ? evs.map((e) => '<div class="ev"><b>#' + e.seq + ' ' + esc(e.type) + '</b> by <code>' + esc(e.actor) + '</code> · ' + when(e.created_at)
        + '<pre>' + esc(JSON.stringify(e.payload)) + '</pre></div>').join("") : '<div class="empty">No events.</div>');
  $("close").onclick = () => { selected = null; renderAgents(); renderDetail(); };
  $("send-btn").onclick = () => sendDispatch(a.agent_id);
}

function renderOwner() {
  const o = owner;
  if (!o) { $("owner").innerHTML = '<div class="empty">Owner not available.</div>'; return; }
  $("owner").innerHTML = '<span class="avatar owner">' + esc(o.display_name.slice(0, 1).toUpperCase()) + '</span>'
    + '<div class="who"><b>' + esc(o.display_name) + '</b><div class="muted">' + esc(o.kind) + ' · <code>' + esc(o.principal_id) + '</code></div>'
    + '<div class="muted">owner since ' + esc(full(o.created_at)) + '</div>'
    + '<h3>Role</h3><div class="muted">Owns this MainSpace and every agent in it. The root of every key chain: can mint or revoke any key (Box 3), and recover any workspace whose agents have gone (Box 4).</div></div>'
    + '<div class="cards" style="flex:1;margin:0">' + cardsHtml({ all: o.agents.total, online: o.agents.online, threads: o.agents.threads, subagents: o.agents.subagents, history: o.agents.history, by_platform: o.agents.by_platform || {} }, false) + '</div>';
  $("owned").innerHTML = agents.map((a) => '<tr class="link ' + rowTone(a) + '" data-id="' + esc(a.agent_id) + '"><td class="who">' + avatar(a) + esc(a.handle) + platformBadge(a) + '</td><td>' + esc(a.kind) + '</td><td class="wrap">' + esc(a.title)
    + '</td><td class="when c-opened">' + when(a.host_created_at) + '</td><td class="when">' + when(a.last_seen) + '</td><td class="' + esc(a.presence) + '">' + esc(a.presence) + '</td></tr>').join("");
}

function renderLedger() {
  const type = $("ev-type").value;
  const list = events.filter((e) => !type || e.type === type);
  $("ev-count").textContent = list.length + " of " + events.length + " events";
  $("events").innerHTML = list.map((e) => {
    const subj = byId(e.subject_id);
    return '<tr><td>' + e.seq + '</td><td><code>' + esc(e.type) + '</code></td><td><code>' + esc(e.actor === owner?.principal_id ? owner.display_name : (byId(e.actor)?.handle ?? e.actor)) + '</code></td><td>'
      + esc(subj ? subj.handle : e.subject_id) + '</td><td class="when">' + when(e.created_at) + '</td><td class="payload"><code title="' + esc(JSON.stringify(e.payload)) + '">' + esc(JSON.stringify(e.payload)) + '</code></td></tr>';
  }).join("");
}

// Box 6 Part 1: every dispatch with its state; a pending one older than 10 min gets a warning dot.
const stateChip = (d) => {
  const stale = d.state === "pending" && Date.now() - d.created_at > 600e3;
  return '<span class="chip ' + (d.state === "acknowledged" ? "ok" : d.state === "delivered" ? "" : stale ? "bad" : "warn") + '">' + esc(d.state) + (stale ? " · waiting" : "") + '</span>';
};
function renderDispatches() {
  const want = $("d-state").value;
  const list = dispatches.filter((d) => !want || d.state === want);
  $("d-count").textContent = list.length + " of " + dispatches.length;
  $("dispatch-rows").innerHTML = list.map((d) => '<tr class="link" data-id="' + esc(d.agent_id) + '"><td><code title="' + esc(d.dispatch_id) + '">' + esc(d.dispatch_id.slice(0, 12)) + '…</code></td><td class="who">' + esc(d.agent_handle)
    + '</td><td class="wrap">' + esc(d.text) + '</td><td>' + stateChip(d) + '</td><td class="when">' + when(d.created_at) + '</td><td class="when">' + (d.delivered_at ? when(d.delivered_at) + ' <span class="muted">' + esc(d.delivered_via) + '</span>' : "")
    + '</td><td class="wrap">' + esc(d.ack_note) + '</td></tr>').join("");
  $("dispatch-empty").hidden = dispatches.length > 0;
}
// The Send box on an agent's detail panel: POST /v1/agents/{id}/dispatches, then refresh.
async function sendDispatch(agentID) {
  const text = $("send-text").value.trim();
  if (!text) return;
  $("send-btn").disabled = true;
  try {
    const r = await fetch("/v1/agents/" + encodeURIComponent(agentID) + "/dispatches", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text, mode: $("send-mode").value }) });
    $("send-status").textContent = r.ok ? "sent" : "failed: HTTP " + r.status;
    if (r.ok) $("send-text").value = "";
    await refresh();
  } finally { $("send-btn").disabled = false; }
}
function renderAll() { renderOverview(); renderAgents(); renderDispatches(); renderSubspaces(); if (view() === "subspaces") void loadSubspace(); renderOwner(); renderLedger(); if (selected) renderDetail(); }

async function refresh() {
  try {
    const [h, p, list, ev, ro, di, spaces] = await Promise.all([
      fetch("/healthz").then((r) => r.json()),
      fetch("/v1/principal").then((r) => r.ok ? r.json() : null),
      fetch("/v1/agents?limit=200").then((r) => r.json()),
      fetch("/v1/events?limit=500").then((r) => r.json()),
      fetch("/v1/roster").then((r) => r.ok ? r.json() : null).catch(() => null),
      fetch("/v1/dispatches?limit=200").then((r) => r.ok ? r.json() : null).catch(() => null),
      fetchSubspaces().catch(() => null),
    ]);
    owner = p; agents = list.agents; events = ev.events || []; roster = ro; dispatches = di?.dispatches || [];
    subspaces = spaces ? spaces.subspaces : [];
    const pendingN = dispatches.filter((d) => d.state === "pending").length;
    $("nav-dispatches").textContent = pendingN ? pendingN + " pending" : (dispatches.length || "");
    $("version").textContent = "v" + h.version;
    $("conn").textContent = "connected"; $("conn").className = "chip ok";
    $("owner-chip").textContent = owner ? "owner: " + owner.display_name : "";
    $("brand-sub").textContent = "MainSpace · " + (owner ? owner.display_name : "local");
    $("nav-agents").textContent = agents.length || "";
    $("nav-events").textContent = events.length || "";
    $("updated").textContent = "updated " + new Date().toLocaleTimeString();
    renderAll();
  } catch (e) {
    $("conn").textContent = "MainSpace unreachable"; $("conn").className = "chip bad";
  }
}

function openAgent(id) { selected = id; location.hash = "#agents"; renderAgents(); renderDetail(); }
document.addEventListener("click", (ev) => {
  const file = ev.target.closest('[data-file-message]');
  if (file) { void revealFile(file); return; }
  const room = ev.target.closest('[data-subspace]');
  if (room) { openSubspace(room.dataset.subspace); return; }
  const tr = ev.target.closest("tr.link[data-id]");
  if (tr) { if (tr.closest("#rows")) { selected = selected === tr.dataset.id ? null : tr.dataset.id; renderAgents(); renderDetail(); } else openAgent(tr.dataset.id); return; }
  const card = ev.target.closest("#cards-agents [data-card]");
  if (card) { cardFilter = cardFilter === card.dataset.card || card.dataset.card === "all" ? null : card.dataset.card; renderAgents(); }
});
for (const id of ["q", "platform", "kind", "origin", "presence"]) $(id).addEventListener("input", renderAgents);
$("ev-type").addEventListener("input", renderLedger);
$("d-state").addEventListener("input", renderDispatches);
$("subspace-state").addEventListener("input", renderSubspaces);
$("subspace-search").addEventListener("input", renderSubspaces);
$("subspace-more").onclick = loadSubspace;
function showChatInfo(show) {
  $("chat-layout").classList.toggle('info-open', show);
  $("chat-info-toggle").setAttribute('aria-expanded', String(show));
}
$("chat-info-toggle").onclick = () => showChatInfo(!$("chat-layout").classList.contains('info-open'));
async function revealFile(button) {
  const id = selectedSubspace;
  if (!id) return;
  button.disabled = true;
  const status = button.nextElementSibling;
  try {
    const res = await fetch('/v1/subspaces/' + encodeURIComponent(id) + '/files/reveal', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message_id: button.dataset.fileMessage, path: button.dataset.filePath }) });
    const result = await res.json();
    status.textContent = res.ok ? 'Location opened' : result.error === 'FILE_NOT_AVAILABLE' ? 'File is not available on this MainSpace machine.' : 'Unable to open location: ' + result.error;
  } catch { status.textContent = 'MainSpace is unavailable.'; }
  finally { button.disabled = false; }
}
$("chat-shared-toggle").onclick = () => { showChatInfo(true); $("shared-title").scrollIntoView({ block: 'nearest' }); };
$("chat-info-close").onclick = () => showChatInfo(false);
$("chat-back").onclick = () => {
  if (selectedSubspace) roomDrafts.set(selectedSubspace, $("subspace-text").value);
  selectedSubspace = null;
  $("subspace-detail").hidden = true; $("chat-welcome").hidden = false;
  $("chat-layout").classList.remove('has-room'); showChatInfo(false); renderSubspaces();
};
$("subspace-text").oninput = () => {
  const field = $("subspace-text"); field.style.height = 'auto'; field.style.height = Math.min(field.scrollHeight, 128) + 'px';
};
$("subspace-text").onkeydown = (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (!$("subspace-submit").disabled) $("subspace-post").requestSubmit(); }
};
$("subspace-post").onsubmit = async (e) => {
  e.preventDefault();
  const text = $("subspace-text").value, id = selectedSubspace;
  if (!id || !text.trim() || postingMessage) return;
  postingMessage = true;
  $("subspace-submit").disabled = true;
  try {
    const response = await fetch('/v1/subspaces/' + encodeURIComponent(id) + '/messages', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ agent_id: 'prn_local', text }) });
    const result = await response.json();
    if (selectedSubspace === id) {
      $("subspace-post-status").textContent = response.ok ? 'Sent' : result.error;
      if (response.ok) { $("subspace-text").value = ''; $("subspace-text").style.height = 'auto'; roomDrafts.delete(id); }
      await loadSubspace();
    }
  } catch { $("subspace-post-status").textContent = 'Unable to send'; }
  finally { postingMessage = false; $("subspace-submit").disabled = $("subspace-text").disabled; }
};
$("refresh").onclick = refresh;
$("owner-signin-toggle").onclick = () => { $("owner-signin").hidden = !$("owner-signin").hidden; };
$("owner-signin").onsubmit = async e => {
  e.preventDefault();
  try {
    const response = await fetch('/v1/auth/human', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key: $("owner-key").value }) });
    $("owner-key").value = '';
    $("owner-signin-status").textContent = response.ok ? 'Signed in' : 'Sign-in failed';
    if (response.ok) { $("owner-signin").hidden = true; await refresh(); }
  } catch { $("owner-signin-status").textContent = 'MainSpace unavailable'; }
};
showView();
refresh();
setInterval(() => { if ($("auto").checked) refresh(); }, 2000);
</script>
</body>
</html>`
