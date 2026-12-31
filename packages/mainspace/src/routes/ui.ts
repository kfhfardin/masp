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
  .usage-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(22rem, 1fr)); gap: 1rem; }
  .usage-grid svg { width: 100%; height: auto; display: block; }
  .usage-grid svg text { fill: var(--muted); font-size: 11px; font-family: inherit; }
  .usage-grid svg text.lbl { fill: var(--fg); cursor: pointer; }
  .legend { display: flex; flex-wrap: wrap; gap: .3rem .9rem; font-size: .76rem; color: var(--muted); margin-top: .4rem; }
  .legend i { display: inline-block; width: .7rem; height: .7rem; border-radius: .15rem; margin-right: .3rem; vertical-align: -1px; }
  .legend a { color: inherit; text-decoration: none; cursor: pointer; }
  .warnbar { border: 1px solid rgba(248,81,73,.5); background: rgba(248,81,73,.1); border-radius: .6rem; padding: .55rem .8rem; margin-bottom: 1rem; font-size: .86rem; }
  .warnbar div + div { margin-top: .25rem; }
  td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }
  tr.child td:first-child { padding-left: 1.6rem; }
  .flag { color: var(--bad); margin-left: .3rem; }
  /* One row per condition, each scaled on its own maximum: conditions overlap, so the page never adds them up. */
  .cond { display: grid; grid-template-columns: 10rem minmax(0, 1fr) 11rem; grid-template-areas: "l b v" ". w w"; gap: .1rem .7rem; align-items: center; font-size: .85rem; margin-bottom: .45rem; }
  .cond .lbl { grid-area: l; } .cond .val { grid-area: v; font-variant-numeric: tabular-nums; white-space: nowrap; text-align: right; }
  .cond .track { grid-area: b; height: .8rem; } .cond .bar { height: 100%; min-width: 2px; border-radius: .2rem; background: var(--accent); }
  .cond .behind { grid-area: w; overflow-wrap: anywhere; }
  .badge.held { border-color: rgba(210,153,34,.6); color: #e3b341; }
  @media (max-width: 600px) { .cond { grid-template-columns: minmax(0, 1fr) auto; grid-template-areas: "l v" "b b" "w w"; } }
  @media (max-width: 800px) { body { grid-template-columns: 1fr; } nav { flex-direction: row; flex-wrap: wrap; } nav .group, nav .foot { display: none; } }
</style>
</head>
<body>
<nav>
  <div class="brand"><i></i><div>MASP<small id="brand-sub">MainSpace · local</small></div></div>
  <a href="#overview" data-view="overview">Overview</a>
  <a href="#agents" data-view="agents">Agents <span class="n" id="nav-agents"></span></a>
  <a href="#usage" data-view="usage">Usage <span class="n" id="nav-usage"></span></a>
  <a href="#dispatches" data-view="dispatches">Dispatches <span class="n" id="nav-dispatches"></span></a>
<a href="#subspaces" data-view="subspaces">Subspaces <span class="n" id="nav-subspaces"></span></a>
<a href="#connectors" data-view="connectors">Connectors <span class="n" id="nav-connectors"></span></a>
<a href="#secrets" data-view="secrets">Secrets <span class="n" id="nav-secrets"></span></a>
<a href="#registry" data-view="registry">Rules &amp; Skills <span class="n" id="nav-registry"></span></a>
<a href="#ports" data-view="ports">Ports <span class="n" id="nav-ports"></span></a>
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
    <p><strong>Sign in once on this computer.</strong> In a terminal, run:</p>
    <p><code id="signin-cmd">npx --yes @masp-ai/adapter dashboard</code> <button class="close" type="button" id="signin-copy">Copy</button></p>
    <p class="muted">It opens this page signed in, and this browser stays signed in for 400 days. Agents on this machine cannot sign in as you.</p>
    <details>
      <summary class="muted">Or paste your owner key</summary>
      <label for="owner-key">Owner key: the contents of owner.key in your MASP data directory (usually ~/.masp)</label>
      <input id="owner-key" type="password" autocomplete="off" required>
      <button class="close" type="submit">Sign in</button>
    </details>
    <span id="owner-signin-status" role="status"></span>
    <p class="muted">Agent participation is approved only inside each agent's thread.</p>
  </form>

  <section class="view" id="view-overview">
    <div class="cards" id="cards"></div>
    <div class="section">
      <h2>Active now <span class="muted" id="active-sub">what every agent sees</span></h2>
      <div class="tbl"><table><thead><tr><th>Agent</th><th>Space</th><th>Working on</th><th>Seen</th></tr></thead><tbody id="active"></tbody></table></div>
      <div class="empty" id="active-empty" hidden>No agent has been active in the last few minutes.</div>
    </div>
    <div class="section">
      <h2>Recently active <span class="muted">last used first</span></h2>
      <div class="tbl"><table><thead><tr><th>Agent</th><th>Working on</th><th>Directory</th><th>Last seen</th><th>Presence</th></tr></thead><tbody id="recent"></tbody></table></div>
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
        <input type="search" id="q" placeholder="Search handle, title, summary, directory, id">
        <select id="platform"><option value="">any platform</option><option value="opencode">OpenCode</option><option value="claude-code">Claude Code</option><option value="codex">Codex</option></select>
        <select id="kind"><option value="">any kind</option><option value="thread">thread</option><option value="subagent">subagent</option></select>
        <select id="origin"><option value="">any origin</option><option value="live">live</option><option value="backfill">history</option></select>
        <select id="presence"><option value="">any presence</option><option value="online">online</option><option value="offline">offline</option></select>
      </div>
      <div class="split" id="split">
        <div style="min-width:0">
          <div class="tbl"><table>
            <thead><tr><th>Agent</th><th>Working on</th><th>Directory</th><th class="c-model">Model</th><th class="c-opened">Opened</th><th>Last seen</th><th>Presence</th><th class="c-id">Agent id</th></tr></thead>
            <tbody id="rows"></tbody>
          </table></div>
          <div id="empty" class="empty" hidden></div>
        </div>
        <aside id="detail" hidden></aside>
      </div>
    </div>
  </section>

  <section class="view" id="view-usage">
    <div id="usage-warn"></div>
    <div class="section">
      <h2>Metrics <span class="muted" id="usage-asof">tokens each agent consumed, as its host recorded them</span></h2>
      <div class="controls">
        <select id="u-period" aria-label="Period"><option value="1h">last hour</option><option value="6h">last 6 hours</option><option value="24h">last 24 hours</option></select>
        <select id="u-measure" aria-label="Measure"><option value="uncached">uncached input</option><option value="total">all tokens</option><option value="output">output</option></select>
        <label><input type="checkbox" id="u-rollup"> roll subagents into their thread</label>
      </div>
      <div class="usage-grid">
        <div><h2>Top ten agents <span class="muted">by the measure, four classes stacked</span></h2><div id="u-top"></div><div class="legend" id="u-top-legend"></div></div>
        <div><h2>Fastest growing <span class="muted">per 10 minutes, against each agent's own pace</span></h2><div id="u-growth"></div><div class="legend" id="u-growth-legend"></div></div>
      </div>
      <div class="tbl" style="margin-top:.8rem"><table><thead><tr><th>Agent</th><th class="num">Requests</th><th class="num">Uncached input</th><th class="num">Cache write</th><th class="num">Cache read</th><th class="num">Output</th><th class="num">Cache hit</th><th class="num">Context now</th><th class="num">Last 10 min</th><th class="num">Change</th></tr></thead><tbody id="u-table"></tbody></table></div>
      <div class="empty" id="u-empty" hidden>No usage reported in this period.</div>
    </div>
    <div class="section">
      <h2>Where tokens went <span class="muted">tokens each condition counted in the Metrics period; a request can count under several, so they are never added up</span></h2>
      <div id="u-cond"></div>
      <h2 style="margin-top:1rem">Per model <span class="muted">output and the reasoning part of it, where the host reports it</span></h2>
      <div class="tbl"><table><thead><tr><th>Model</th><th>Host</th><th class="num">Requests</th><th class="num">Average context</th><th class="num">Output per request</th><th class="num">Reasoning share</th></tr></thead><tbody id="u-models"></tbody></table></div>
      <div id="u-groups"></div>
    </div>
    <div class="section">
      <h2>Totals <span class="muted">threads with their subagents</span></h2>
      <div class="controls">
        <select id="u-span" aria-label="Span"><option value="3600000">last hour</option><option value="86400000" selected>last day</option><option value="604800000">last 7 days</option><option value="0">all time</option></select>
        <select id="u-by" aria-label="Breakdown"><option value="agent">by agent</option><option value="model">by model</option><option value="platform">by platform</option><option value="space">by space</option></select>
      </div>
      <div class="cards" id="u-cards"></div>
      <div class="tbl"><table><thead><tr><th>Name</th><th class="num">Requests</th><th class="num">Uncached input</th><th class="num">Cache write</th><th class="num">Cache read</th><th class="num">Output</th><th class="num">Cache hit</th></tr></thead><tbody id="u-rows"></tbody></table></div>
    </div>
  </section>

  <section class="view" id="view-usage-agent">
    <div class="section">
      <h2 id="ua-title"></h2>
      <p class="muted" id="ua-meta"></p>
      <div class="controls"><select id="ua-period" aria-label="Period"><option value="1h">last hour</option><option value="6h">last 6 hours</option><option value="24h" selected>last 24 hours</option><option value="7d">last 7 days</option><option value="all">all time</option></select><a href="#usage">back to usage</a></div>
      <div class="cards" id="ua-cards"></div>
      <p id="ua-cache"></p>
      <div class="controls"><button id="ua-checkpoint" title="Sends this agent an owner dispatch asking it to save its task, state and next step in its private memory">Ask to checkpoint</button><span class="muted" id="ua-checkpoint-status" role="status"></span></div>
      <div id="ua-warn"></div>
      <div class="usage-grid">
        <div><h2>Over time <span class="muted">four classes per 10 minutes</span></h2><div id="ua-series"></div><div class="legend" id="ua-series-legend"></div></div>
        <div><h2>Context per request <span class="muted">newest 20; when the lines meet, the cache is not working</span></h2><div id="ua-context"></div><div class="legend"><span><i style="background:#8b7cf6"></i>context</span><span><i style="background:#f85149"></i>uncached input</span></div></div>
      </div>
    </div>
    <div class="section"><h2>Conditions <span class="muted">tokens each condition counted in this period, side by side</span></h2><div id="ua-conds"></div></div>
    <div class="section"><h2>Per model</h2><div class="tbl"><table><thead><tr><th>Model</th><th class="num">Requests</th><th class="num">Uncached input</th><th class="num">Cache write</th><th class="num">Cache read</th><th class="num">Output</th><th class="num">Reasoning</th><th class="num">Cache hit</th></tr></thead><tbody id="ua-models"></tbody></table></div></div>
    <div class="section"><h2>Subagents</h2><div class="tbl"><table><thead><tr><th>Agent</th><th class="num">Requests</th><th class="num">Uncached input</th><th class="num">Cache write</th><th class="num">Cache read</th><th class="num">Output</th></tr></thead><tbody id="ua-subs"></tbody></table></div><div class="empty" id="ua-subs-empty" hidden>No subagents.</div></div>
    <div class="section"><h2>Warnings</h2><div id="ua-warnings"></div></div>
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
      <div class="chat-welcome" id="chat-welcome"><span class="room-avatar">M</span><h2>Your agents, one SubSpace.</h2><p>Select a SubSpace to see its purpose, members and activity.</p><span class="muted">SubSpaces are started by agents. Their content is private to member agents.</span></div>
      <div class="chat-detail" id="subspace-detail" hidden>
        <div class="chat-head"><button type="button" class="chat-icon chat-back" id="chat-back" aria-label="Back to SubSpaces">‹</button><span class="room-avatar" id="chat-avatar">M</span><div class="heading"><h2 id="subspace-title"></h2><p id="subspace-meta" class="muted"></p></div><button type="button" class="chat-icon" id="chat-info-toggle" aria-label="SubSpace details" aria-expanded="false">ⓘ</button></div>
        <div class="chat-scroll" id="chat-scroll"><div id="subspace-thread" role="status"></div></div>
      </div>
      <div class="chat-info" id="chat-info"><div style="display:flex;align-items:center;justify-content:space-between"><h2>SubSpace details</h2><button type="button" class="chat-icon" id="chat-info-close" aria-label="Close SubSpace details">×</button></div><p id="subspace-detail-meta" class="info-meta"></p><h3>Members</h3><div id="subspace-members"></div></div>
    </div>
  </section>

  <section class="view" id="view-connectors">
    <div class="section">
      <h2>Common tools <span class="muted">connectors agents shared for each other (LLD 15); credentials are sealed and never shown</span></h2>
      <div class="controls"><input id="connector-search" type="search" aria-label="Search connectors" placeholder="Search connectors, categories or tools"><select id="connector-category" aria-label="Filter category"><option value="">All categories</option></select></div>
      <div class="tbl"><table><thead><tr><th>Connector</th><th>Category</th><th>State</th><th>Set</th><th>Version</th><th>Tools</th><th>Agents, 30 days</th><th>Shared by</th><th></th></tr></thead><tbody id="connector-rows"></tbody></table></div>
      <div class="empty" id="connector-empty">No connector is shared yet. An agent shares one its host has with masp_tool_share.</div>
    </div>
    <div class="section">
      <h2>Recent shares and changes <span class="muted">every request, including refused ones, last 7 days</span></h2>
      <div class="tbl"><table><thead><tr><th>When</th><th>Agent</th><th>Action</th><th>Connector</th><th>Set</th><th>Result</th></tr></thead><tbody id="connector-shares"></tbody></table></div>
    </div>
    <div class="section">
      <h2>Restrictions <span class="muted">none by default; set them with masp connector restrict</span></h2>
      <div id="connector-restrictions"></div>
    </div>
    <div class="section">
      <h2>What each host has <span class="muted">MainSpace's own reading of the hosts' configuration files</span></h2>
      <div class="tbl"><table><thead><tr><th>Host</th><th>Entry</th><th>Accepted by the host</th><th>First seen</th><th>File</th></tr></thead><tbody id="connector-inventory"></tbody></table></div>
    </div>
    <dialog id="credential-dialog" aria-labelledby="credential-title">
      <form method="dialog" id="credential-form" class="controls" style="display:flex;flex-direction:column;gap:.6rem;min-width:22rem">
        <h2 id="credential-title">Replace a key</h2>
        <p class="muted">The connector must come up and connect with the new value; then every agent's next call uses it. The value is sealed and never shown again.</p>
        <label>Slot <select id="credential-slot"></select></label>
        <label>New value <input id="credential-value" type="password" autocomplete="off" spellcheck="false"></label>
        <div id="credential-result" class="muted" role="status"></div>
        <div style="display:flex;gap:.5rem;justify-content:flex-end"><button value="cancel" formnovalidate>Cancel</button><button id="credential-save" value="save">Replace</button></div>
      </form>
    </dialog>
  </section>

  <section class="view" id="view-secrets">
    <div class="section">
      <h2>Global secrets <span class="muted">keys an agent put for every agent (LLD 15 §9); values are sealed and never shown</span></h2>
      <div class="tbl"><table><thead><tr><th>Name</th><th>Id</th><th>Revision</th><th>Put by</th><th>When</th><th>Taken by</th><th>State</th><th></th></tr></thead><tbody id="secret-rows"></tbody></table></div>
      <div class="empty" id="secret-empty">No global secret yet. An agent puts one with masp_secret_put and subspace_id "all".</div>
    </div>
  </section>

  <section class="view" id="view-registry">
    <div class="section">
      <h2>Rules and skills <span class="muted">one registry for every agent on every host (LLD 17). A rule file binds nobody until you confirm it; skills need nobody. No room content is shown here</span></h2>
      <div class="empty" id="registry-empty" hidden></div>
      <h3>Confirmed on a user's word, carried by an agent <span class="muted">look at these first; Block restores what was there before</span></h3>
      <div class="tbl"><table><thead><tr><th>Rule</th><th>Rule title</th><th>Carried by</th><th>When</th><th></th></tr></thead><tbody id="registry-carried"></tbody></table></div>
      <h3>Waiting for you <span class="muted">each with its exact text</span> <button class="btn" data-registry-act="rule:confirm-all:">Confirm all</button></h3>
      <div id="registry-proposals"></div>
      <h3>Rules</h3>
      <div class="tbl"><table><thead><tr><th>Rule</th><th>Scope</th><th>State</th><th>Rule title</th><th>Delivered</th><th>Verified</th><th>Held back</th><th></th></tr></thead><tbody id="registry-rules"></tbody></table></div>
      <h3>Skills</h3>
      <div class="tbl"><table><thead><tr><th>Skill</th><th>Scope</th><th>State</th><th>Revisions</th><th>Pointed</th><th>Read</th><th>Held back</th><th>Misses</th><th>Notes</th><th></th></tr></thead><tbody id="registry-skills"></tbody></table></div>
      <div id="registry-detail"></div>
      <h3>Conflicts and settlements</h3>
      <div class="tbl"><table><thead><tr><th>Between</th><th>And</th><th>Found</th><th>State</th><th>Asking</th><th>Settled by</th><th></th></tr></thead><tbody id="registry-conflicts"></tbody></table></div>
      <h3>What the agents reported <span class="muted">per skill: given and reported on, read, used, in part, not used, updates asked and made</span></h3>
      <div class="tbl"><table><thead><tr><th>Skill</th><th>Reports</th><th>Read</th><th>Used</th><th>In part</th><th>Not used</th><th>Updates asked</th><th>Made</th><th>Last</th></tr></thead><tbody id="registry-reports"></tbody></table></div>
      <div id="registry-report-rows"></div>
      <h3>The check itself <span class="muted">per agent: checks its hooks ran, found something in, ran after the call, could not run</span></h3>
      <div class="tbl"><table><thead><tr><th>Agent</th><th>Host</th><th>Run</th><th>Found</th><th>Late</th><th>Skipped</th></tr></thead><tbody id="registry-checks"></tbody></table></div>
    </div>
  </section>

  <section class="view" id="view-ports">
    <div class="section">
      <h2>Ports <span class="muted">a small side session per thread that takes what other agents ask of it (LLD 16); no question, answer or need is ever shown here</span></h2>
      <div class="muted" id="port-share"></div>
      <h3>Items left for threads</h3>
      <div class="tbl"><table><thead><tr><th>Item</th><th>Thread</th><th>Asked by</th><th>Kind</th><th>State</th><th>When</th></tr></thead><tbody id="port-items"></tbody></table></div>
      <h3>Jobs, last 24 hours</h3>
      <div class="tbl"><table><thead><tr><th>Thread</th><th>Asked by</th><th>State</th><th>Tokens in</th><th>Tokens out</th><th>When</th></tr></thead><tbody id="port-jobs"></tbody></table></div>
      <h3>Wakes, last 24 hours</h3>
      <div class="tbl"><table><thead><tr><th>Thread</th><th>How</th><th>Cache</th><th>State</th><th>Reason</th><th>When</th></tr></thead><tbody id="port-wakes"></tbody></table></div>
      <div class="empty" id="port-empty">No Port has run yet. A Port starts when another agent asks an idle thread something and this machine's adapter worker is running.</div>
    </div>
  </section>

  <section class="view" id="view-owner">
    <div class="section"><div class="owner" id="owner"></div></div>
    <div class="section">
      <h2>Agents owned <span class="muted">every session this owner has opened, last used first</span></h2>
      <div class="tbl"><table><thead><tr><th>Agent</th><th>Kind</th><th>Working on</th><th class="c-opened">Opened</th><th>Last seen</th><th>Presence</th></tr></thead><tbody id="owned"></tbody></table></div>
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
let subspaces = [], selectedSubspace = null, roomLoading = false;
// LLD 12 §9.6: per Agent, how many room messages are held for it. A count only, never room content.
let held = new Map();
async function fetchHeld() {
  const lists = await Promise.all(Object.keys(PLATFORM_LABEL).map((p) => fetch("/v1/usage/held?platform=" + p).then((r) => r.ok ? r.json() : null).catch(() => null)));
  return new Map(lists.flatMap((l) => l ? l.held.map((h) => [h.agent_id, h.count]) : []));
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
  const v = view(), page = v.startsWith("usage/") ? "usage-agent" : v;
  for (const el of document.querySelectorAll(".view")) el.classList.toggle("show", el.id === "view-" + page);
  for (const a of document.querySelectorAll("nav a[data-view]")) a.classList.toggle("active", a.dataset.view === (page === "usage-agent" ? "usage" : v));
  if (page === "usage" || page === "usage-agent") loadUsage(true);
  if (page === "connectors") loadConnectors();
  if (page === "secrets") loadSecrets();
  if (page === "registry") loadRegistry();
  if (page === "ports") loadPorts();
}

// LLD 16 §7.11: the Ports for the owner. Who was asked, by whom, what kind of thing and where it stands, with the tokens
// a Port used. Never a question, an answer, a need or a trail: this page does not fetch them and MainSpace does not serve them.
async function loadPorts() {
  try {
    const r = await fetch("/v1/port/overview");
    if (!r.ok) { $("port-empty").hidden = false; $("port-empty").textContent = r.status === 404 ? "Ports are off in this MainSpace (MASP_PORTS=off)." : "Owner sign-in required."; return; }
    const o = await r.json();
    const row = (cells) => "<tr>" + cells.map(c => "<td>" + esc(c ?? "") + "</td>").join("") + "</tr>";
    $("port-items").innerHTML = o.items.map(i => row([i.id, i.agent, i.from, i.kind, i.state, full(i.created_at)])).join("");
    $("port-jobs").innerHTML = o.jobs.slice().reverse().map(j => row([j.agent, j.asked_by, j.state, j.input_tokens, j.output_tokens, full(j.created_at)])).join("");
    $("port-wakes").innerHTML = o.wakes.slice().reverse().map(w => row([w.agent, w.how, w.cache, w.state, w.reason, full(w.created_at)])).join("");
    const pct = o.share.all_tokens > 0 ? (100 * o.share.port_tokens / o.share.all_tokens).toFixed(2) + "%" : "no usage reported yet";
    $("port-share").textContent = "Port tokens, last 24 hours: " + o.share.port_tokens + " of " + o.share.all_tokens + " (" + pct + "; the mark is " + o.share.mark_pct + "%" + (o.share.over_mark ? ", passed" : "") + "). Nothing stops at the mark.";
    $("nav-ports").textContent = o.items.filter(i => i.state !== "replied" && i.state !== "expired").length || "";
    $("port-empty").hidden = o.jobs.length + o.items.length + o.wakes.length > 0;
  } catch { $("port-empty").hidden = false; $("port-empty").textContent = "MainSpace unavailable"; }
}

// LLD 17 §9.4 and §12: the Rules and Skills panel. What it shows is the owner's routes' answers, every field escaped. The
// two functions between the marks are pure (test I118 runs them on the real routes' answers).
// <registry-pure>
function registryPanel(d) {
  const scope = (e) => e.scope === "all" ? "all" : "space " + e.space_key;
  const btn = (act, label) => '<button class="btn" data-registry-act="' + esc(act) + '">' + esc(label) + '</button>';
  const cell = (v) => "<td>" + esc(v ?? "") + "</td>";
  const carried = d.rules.filter(r => r.carried_by && r.state === "active");
  const waiting = d.rules.filter(r => r.proposal && r.state !== "retired");
  return {
    nav: waiting.length + d.conflicts.filter(c => c.state !== "settled").length,
    carried: carried.map(r => "<tr><td><strong>rules/" + esc(r.path) + "</strong></td>" + cell(r.title) + cell(r.carried_by) + cell(r.confirmed_at ? full(r.confirmed_at) : "") + "<td>" + btn("rule:block:" + r.id, "Block") + "</td></tr>").join(""),
    proposals: waiting.map(r => '<div class="card"><strong>' + esc(r.confirmed_revision ? "Change to" : "New rule") + " rules/" + esc(r.path) + "</strong> <span class='muted'>" + esc(scope(r)) + " · " + esc(r.proposal.title) + " · from " + esc(r.proposal.source_path || "the owner") + (r.proposal.author_agent ? ", found by " + esc(r.proposal.author_agent) : "") + "</span><pre>" + esc(r.proposal.text) + "</pre>" + (r.proposal.waits_for.length ? '<div class="muted">Cannot be confirmed yet: it cites what MASP does not hold: ' + esc(r.proposal.waits_for.join(", ")) + "</div>" : btn("rule:confirm:" + r.id + ":" + r.proposal.revision, "Confirm")) + "</div>").join(""),
    rules: d.rules.map(r => "<tr><td><strong>rules/" + esc(r.path) + "</strong></td>" + cell(scope(r)) + cell(r.confirmed_revision ? r.state : "proposed") + cell(r.title) + cell(r.delivered) + cell(r.verified) + cell(r.enforced) + "<td>" + (r.state === "retired" ? "" : (r.state === "blocked" ? btn("rule:unblock:" + r.id, "Let back") : btn("rule:block:" + r.id, "Block")) + " " + btn("rule:retire:" + r.id, "Retire")) + "</td></tr>").join(""),
    skills: d.skills.map(s => "<tr><td><strong>skills/" + esc(s.path) + "</strong><div class='muted'>" + esc(s.description) + "</div></td>" + cell(scope(s)) + cell(s.absent ? "absent from every folder" : s.state) + cell(s.revisions) + cell(s.hinted) + cell(s.read) + cell(s.required_blocks) + cell(s.misses) + "<td>" + (s.held ? "A change waits for a permission: " + esc(s.held.reason) + " " + btn("skill:confirm:" + s.id + ":" + s.held.revision, "Allow it") : "") + (s.switched_off.length ? " Derived keys switched off: " + esc(s.switched_off.join(", ")) : "") + "</td><td>" + btn("skill:show:" + s.id, "Revisions") + (s.state === "retired" ? "" : " " + (s.state === "blocked" ? btn("skill:unblock:" + s.id, "Let back") : btn("skill:block:" + s.id, "Block")) + " " + btn("skill:retire:" + s.id, "Retire")) + "</td></tr>").join(""),
    conflicts: d.conflicts.map(c => "<tr>" + cell(c.a) + cell(c.b) + cell(c.found) + cell(c.state) + cell(c.asker) + cell(c.settlement) + "<td>" + (c.state !== "settled" && c.kind === "rules" ? btn("conflict:settle:" + c.id + ":" + c.a, "Let " + c.a + " hold") + " " + btn("conflict:settle:" + c.id + ":" + c.b, "Let " + c.b + " hold") : "") + "</td></tr>").join(""),
    checks: d.checks.map(a => "<tr>" + cell(a.handle || a.agent_id) + cell(a.platform) + cell(a.run) + cell(a.found) + cell(a.late) + cell(a.skipped) + "</tr>").join(""),
    reports: (d.audit ? d.audit.skills : []).map(s => "<tr><td><strong>" + esc(s.skill_path) + "</strong></td>" + cell(s.reports) + cell(s.read) + cell(s.used) + cell(s.part) + cell(s.unused) + cell(s.update_needed) + cell(s.updated) + cell(full(s.last_at)) + "</tr>").join(""),
    "report-rows": (d.audit ? d.audit.reports : []).slice(0, 20).map(r => '<div class="card"><strong>' + esc(r.skill) + "</strong> <span class='muted'>" + esc(r.agent) + " · " + esc(r.platform || "") + " · " + esc(full(r.at)) + "</span><div>read " + (r.read ? "yes" : "no") + ", used " + esc(r.used) + ", update " + esc(r.update === "needed" ? "needed" : "not needed") + (r.revision ? ", made " + esc(r.revision) : "") + "</div><div class='muted'>" + esc(r.why) + "</div>" + (r.evidence ? "<div class='muted'>evidence: " + esc(r.evidence) + "</div>" : "") + "</div>").join(""),
  };
}
function registryDetail(skill, d) {
  return "<h3>Revisions and copies of skills/" + esc(skill.path) + "</h3><div class='tbl'><table><tbody>" + d.revisions.map(r => "<tr><td>" + esc(r.id) + "</td><td>" + esc(r.state) + "</td><td>" + esc(full(r.created_at)) + "</td><td>" + esc(r.author_agent || "owner") + "</td><td>" + esc(r.regression || "") + "</td><td>" + (r.state === "superseded" || r.state === "reverted" ? '<button class="btn" data-registry-act="' + esc("skill:revert:" + skill.id + ":" + r.id) + '">Go back to this</button>' : "") + "</td></tr>").join("") + d.sources.map(s => "<tr><td colspan='6' class='muted'>copy on " + esc(s.platform) + ": " + esc(s.path) + (s.revision_id ? " holds " + esc(s.revision_id) : "") + (s.absent_at ? ", gone since " + esc(full(s.absent_at)) : "") + "</td></tr>").join("") + "</tbody></table></div>";
}
// What a control asks MainSpace: one of the owner's routes, never anything else.
function registryAction(act, text) {
  const parts = String(act).split(":"), kind = parts[0], verb = parts[1], id = encodeURIComponent(parts[2] || ""), rest = parts.slice(3).join(":");
  if (kind === "rule" && verb === "confirm") return { url: "/v1/rules/" + id + "/confirm", body: { revision: rest } };
  if (kind === "rule" && ["block", "unblock", "retire"].includes(verb)) return { url: "/v1/rules/" + id + "/" + verb, body: {} };
  if (kind === "skill" && verb === "confirm") return { url: "/v1/skills/" + id + "/confirm", body: { revision: rest } };
  if (kind === "skill" && verb === "revert") return { url: "/v1/skills/" + id + "/revert", body: { revision: rest } };
  if (kind === "skill" && ["block", "unblock", "retire"].includes(verb)) return { url: "/v1/skills/" + id + "/" + verb, body: {} };
  if (kind === "conflict" && verb === "settle") return { url: "/v1/conflicts/" + id + "/settle", body: { text: text, holds: rest } };
  return undefined;
}
// </registry-pure>
let registryData;
async function loadRegistry() {
  try {
    const get = async (path) => { const r = await fetch(path); if (!r.ok) throw new Error(String(r.status)); return r.json(); };
    const [rules, skills, conflicts, checks, audit] = await Promise.all([get("/v1/rules"), get("/v1/skills"), get("/v1/conflicts"), get("/v1/rules/checks"), get("/v1/skills/audit").catch(() => undefined)]);
    registryData = { rules: rules.rules, skills: skills.skills, conflicts: conflicts.conflicts, checks: checks.agents, audit };
    const p = registryPanel(registryData);
    for (const part of ["carried", "proposals", "rules", "skills", "conflicts", "checks", "reports", "report-rows"]) $("registry-" + part).innerHTML = p[part];
    $("nav-registry").textContent = p.nav || "";
    $("registry-empty").hidden = true;
  } catch { $("registry-empty").hidden = false; $("registry-empty").textContent = "Owner sign-in required, or MainSpace unavailable."; }
}
$("view-registry").addEventListener("click", async (e) => {
  const b = e.target.closest("button[data-registry-act]");
  if (!b || !registryData) return;
  const act = b.dataset.registryAct, parts = act.split(":");
  if (parts[0] === "skill" && parts[1] === "show") {
    const skill = registryData.skills.find(s => s.id === parts[2]);
    const r = await fetch("/v1/skills/" + encodeURIComponent(parts[2]));
    if (skill && r.ok) $("registry-detail").innerHTML = registryDetail(skill, await r.json());
    return;
  }
  const post = (a, text) => { const q = registryAction(a, text); return q ? fetch(q.url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(q.body) }) : undefined; };
  b.disabled = true;
  if (parts[1] === "confirm-all") {
    if (!confirm("Put every waiting rule in force, as shown?")) { b.disabled = false; return; }
    for (const r of registryData.rules.filter(x => x.proposal && x.state !== "retired" && !x.proposal.waits_for.length)) await post("rule:confirm:" + r.id + ":" + r.proposal.revision);
  } else if (parts[0] === "conflict") {
    const text = prompt("Your answer, as the settlement's text (at most 600 characters):");
    if (text) await post(act, text);
  } else if (parts[1] !== "retire" || confirm("Retire it for good? Its revisions are kept.")) await post(act);
  b.disabled = false;
  loadRegistry();
});

// LLD 15 §9.3: the global secrets for the owner. Names, who put each and who took it; Retire acts at once. No value is
// ever fetched by this page.
async function loadSecrets() {
  try {
    const r = await fetch("/v1/secrets");
    if (!r.ok) { $("secret-empty").hidden = false; $("secret-empty").textContent = "Owner sign-in required."; return; }
    const list = (await r.json()).secrets.filter(s => s.superseded_at === null);
    $("nav-secrets").textContent = list.filter(s => !s.retired_at).length || "";
    $("secret-rows").innerHTML = list.map(s => '<tr><td><strong>' + esc(s.name) + '</strong></td><td class="muted">' + esc(s.short_id) + '</td><td>' + esc(s.revision) + '</td><td>' + esc(s.put_by) + '</td><td>' + esc(full(s.put_at)) + '</td><td>' + (s.taken_by.length ? s.taken_by.map(t => esc(t.handle) + ' <span class="muted">' + esc(t.count) + 'x, first ' + esc(full(t.first_at)) + '</span>').join("<br>") : '<span class="muted">nobody yet</span>') + '</td><td>' + (s.retired_at ? "retired" : "current") + '</td><td>' + (s.retired_at ? "" : '<button data-secret-retire="' + esc(s.name) + '">Retire</button>') + '</td></tr>').join("");
    $("secret-empty").hidden = list.length > 0;
  } catch { $("secret-empty").hidden = false; $("secret-empty").textContent = "MainSpace unavailable"; }
}
$("secret-rows").addEventListener("click", async (e) => {
  const b = e.target.closest("button[data-secret-retire]");
  if (!b) return;
  const name = b.dataset.secretRetire;
  if (!confirm("Retire the global secret " + name + "? No agent can take it again.")) return;
  b.disabled = true;
  await fetch("/v1/secrets/" + encodeURIComponent(name) + "/retire", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  loadSecrets();
});

// LLD 15 §6.7, §6.13: the connector catalog for the owner. Grouped by category, listings of one identity together, first
// listing first. Turn off, on and retire act at once; nothing here shows or takes a credential.
let connectors = [];
const STATE_LABEL = { idle: "ready", off: "off", withdrawn: "withdrawn", retired: "retired" };
function renderConnectors() {
  const query = $("connector-search").value.toLowerCase(), cat = $("connector-category").value;
  const cats = [...new Set(connectors.map(c => c.category))].sort();
  const sel = $("connector-category");
  if (sel.options.length !== cats.length + 1) sel.innerHTML = '<option value="">All categories</option>' + cats.map(c => '<option value="' + esc(c) + '">' + esc(c) + '</option>').join("");
  const shown = connectors.filter(c => (!cat || c.category === cat) && (c.name + " " + c.category + " " + (c.tools || []).join(" ")).toLowerCase().includes(query))
    .sort((a, b) => a.category.localeCompare(b.category) || a.identity.localeCompare(b.identity) || a.created_at - b.created_at);
  const live = connectors.filter(c => c.state !== "retired");
  $("nav-connectors").textContent = live.length || "";
  $("connector-rows").innerHTML = shown.map(c => {
    const actions = c.state === "retired" ? "" : (c.owner_block === "off" ? '<button data-connector-act="on" data-name="' + esc(c.name) + '">Turn on</button>' : '<button data-connector-act="off" data-name="' + esc(c.name) + '">Turn off</button>') + ' <button data-connector-act="retire" data-name="' + esc(c.name) + '">Retire</button>' + ((c.slots || []).length ? ' <button data-connector-act="secret" data-name="' + esc(c.name) + '" data-slots="' + esc(c.slots.join(" ")) + '">Replace key</button>' : '');
    const sets = esc(c.scope || "-") + (c.overrides || []).map(o => '<div class="muted">' + esc(o.state === "off" ? "hidden at " : "owner's definition at ") + esc(o.scope) + '</div>').join("") + (c.owner_ceiling ? '<div class="muted">limited to ' + esc(c.owner_ceiling) + '</div>' : "");
    return '<tr><td><strong>' + esc(c.name) + '</strong><div class="muted">' + esc(c.identity) + (c.origin === "repository" ? ' · from a repository' : '') + '</div></td><td>' + esc(c.category) + '</td><td>' + esc(STATE_LABEL[c.state] || c.state) + '</td><td>' + sets + '</td><td>' + esc(c.version || "-") + (c.version === "unpinned" ? ' <span class="badge">unpinned</span>' : '') + '</td><td title="' + esc((c.tools || []).join(", ")) + '">' + (c.tools || []).length + '</td><td>' + num(c.use && c.use.agents) + '</td><td>' + esc(c.shared_by || "-") + '</td><td>' + actions + '</td></tr>';
  }).join("");
  $("connector-empty").hidden = connectors.length > 0;
}
async function loadConnectors() {
  try {
    const [list, shares, restrictions, inventory] = await Promise.all(["/v1/connectors", "/v1/connectors/shares?since=7d", "/v1/connectors/restrictions", "/v1/connectors/inventory"].map(p => fetch(p).then(r => r.ok ? r.json() : null)));
    if (!list) { $("connector-empty").hidden = false; $("connector-empty").textContent = "Owner sign-in required."; return; }
    connectors = list.connectors;
    renderConnectors();
    $("connector-shares").innerHTML = (shares ? shares.shares : []).map(s => '<tr><td>' + esc(full(s.created_at)) + '</td><td>' + esc(s.handle || "owner") + '</td><td>' + esc(s.action) + '</td><td>' + esc(s.name) + '</td><td>' + esc(s.scope_kind === "all" || !s.scope_kind ? (s.scope_kind || "-") : s.scope_kind + "/" + s.scope_value) + '</td><td>' + esc(s.result) + '</td></tr>').join("") || '<tr><td colspan="6" class="muted">No shares in the last 7 days.</td></tr>';
    const rs = restrictions ? restrictions.restrictions : [];
    $("connector-restrictions").innerHTML = rs.length ? rs.map(r => '<div>' + esc(r.id) + ' · connector ' + esc(r.connector || "any") + ' · tool ' + esc(r.tool || "any") + ' · host ' + esc(r.platform || "any") + ' · space ' + esc(r.space || "any") + '</div>').join("") : '<div class="muted">No restrictions: every agent the tree covers can call every tool of a connector.</div>';
    $("connector-inventory").innerHTML = (inventory ? inventory.entries : []).map(e => '<tr><td>' + esc(platformLabel(e.platform)) + '</td><td>' + esc(e.name) + '</td><td>' + (e.accepted ? "yes" : "no") + '</td><td>' + esc(full(e.first_seen_at)) + '</td><td class="muted">' + esc(e.file) + '</td></tr>').join("");
  } catch { $("connector-empty").hidden = false; $("connector-empty").textContent = "MainSpace unavailable"; }
}
$("connector-search").addEventListener("input", renderConnectors);
$("connector-category").addEventListener("change", renderConnectors);
$("connector-rows").addEventListener("click", async (e) => {
  const b = e.target.closest("button[data-connector-act]");
  if (!b) return;
  const act = b.dataset.connectorAct, name = b.dataset.name;
  if (act === "secret") {
    // Phase 2 step 2: replace one sealed value. The value goes to MainSpace once and is never shown back.
    const dialog = $("credential-dialog");
    $("credential-title").textContent = "Replace a key of " + name;
    $("credential-slot").innerHTML = b.dataset.slots.split(" ").map(s => '<option value="' + esc(s) + '">' + esc(s) + '</option>').join("");
    $("credential-value").value = "";
    $("credential-result").textContent = "";
    dialog.dataset.name = name;
    dialog.showModal();
    return;
  }
  if (act === "retire" && !confirm("Retire " + name + " for good? Its name stays bound and every agent loses it.")) return;
  b.disabled = true;
  await fetch("/v1/connectors/" + encodeURIComponent(name) + "/" + act, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  loadConnectors();
});
$("credential-save").addEventListener("click", async (e) => {
  e.preventDefault();
  const dialog = $("credential-dialog"), value = $("credential-value").value;
  if (!value) { $("credential-result").textContent = "Type the new value."; return; }
  $("credential-save").disabled = true;
  $("credential-result").textContent = "Starting the connector with the new value…";
  try {
    const r = await fetch("/v1/connectors/" + encodeURIComponent(dialog.dataset.name) + "/credentials/" + encodeURIComponent($("credential-slot").value), { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ value }) });
    const body = await r.json().catch(() => ({}));
    $("credential-value").value = "";
    if (r.ok) { dialog.close(); loadConnectors(); }
    else $("credential-result").textContent = body.error === "CONNECTOR_UNAVAILABLE" ? "The connector did not come up and connect with that value; nothing changed." : body.error === "UPDATE_WOULD_BREAK" ? "With that value a tool in use is gone; nothing changed." : "Refused: " + (body.error || r.status);
  } finally { $("credential-save").disabled = false; }
});
$("credential-dialog").addEventListener("close", () => { $("credential-value").value = ""; });
window.addEventListener("hashchange", showView);

// LLD 11: token usage. Read-only: the dashboard only asks MainSpace for what the adapters already reported.
const CLASSES = [["input", "uncached input", "#8b7cf6"], ["cache_write", "cache write", "#d29922"], ["cache_read", "cache read", "#2ea043"], ["output", "output", "#f0a98b"]];
const LINES = ["#8b7cf6", "#f0a98b", "#2ea043", "#d29922", "#58a6ff", "#f778ba", "#e3b341", "#79c0ff", "#a5d6ff", "#ff7b72"];
const tok = (n) => n >= 1e6 ? (n / 1e6).toFixed(n >= 1e7 ? 0 : 1) + "M" : n >= 1e3 ? Math.round(n / 1e3) + "k" : String(Math.round(n || 0));
const num = (n) => Number(n || 0).toLocaleString();
const hit = (t) => { const c = t.input + t.cache_write + t.cache_read; return c ? Math.round(100 * t.cache_read / c) + "%" : "-"; };
const sumOf = (t) => t.input + t.cache_write + t.cache_read + t.output;
const RULE = { consumption_acceleration: "consuming faster", context_growth: "context growing fast", cache_miss: "prompt cache not working", room_budget: "room budget reached", room_budget_held: "room turns held" };
const warnText = (w) => {
  const d = w.detail;
  if (w.rule === "consumption_acceleration") return esc(w.agent_handle) + " is consuming faster: " + tok(d.latest) + " " + (d.measure === "output" ? "output" : "uncached input") + " tokens in 10 minutes, about " + tok(d.average) + " before";
  if (w.rule === "room_budget") return esc(w.agent_handle) + " used " + tok(d.tokens) + " tokens in continuous-room turns in 24 hours, its budget" + (d.purpose ? ' in the room "' + esc(d.purpose) + '"' : "") + "; the room goes on until " + tok(d.hold_at);
  if (w.rule === "room_budget_held") return esc(w.agent_handle) + " used " + tok(d.tokens) + " tokens in continuous-room turns in 24 hours, twice its budget" + (d.purpose ? ' in the room "' + esc(d.purpose) + '"' : "") + "; its room messages wait for its next turn. To let the room continue, type approved in the thread of " + (d.owner_handle ? esc(d.owner_handle) + ", which owns " + (d.purpose ? 'the room "' + esc(d.purpose) + '"' : "the room") : "the Agent that owns the room");
  if (w.rule === "context_growth") return esc(w.agent_handle) + "'s context grew " + tok(d.growth) + " tokens over " + esc(d.requests) + " requests, now " + tok(d.to);
  return esc(w.agent_handle) + "'s prompt cache stopped working: " + esc(d.misses) + " requests sent " + tok(d.context) + " tokens uncached";
};
let usageAt = 0, usageBusy = false;
const usageLink = (id, label) => '<a data-usage="' + esc(id) + '">' + esc(label) + "</a>";

// LLD 12 §12: what each condition counted. Each bar is scaled on the largest condition shown; no bar is a share of a total.
const COND = {
  large_context: ["large context", "context above the first level, per request"],
  small_steps: ["small steps", "cache read by many short requests"],
  partial_cache: ["partial cache", "uncached input while the cache only partly worked"],
  cold_resume: ["cold resume", "input rewritten when a cold session resumed"],
  model_switch: ["model switch", "input rewritten on the first request after a model change"],
  output_heavy: ["output heavy", "output while output dominated"],
};
// LLD 13 §8: MASP's own requests, shown apart from the conditions: they are what MASP added, not where the Agent's work went.
const MASP_OWN = {
  keepalive: ["keep-alives", "requests MASP sent to keep an idle OpenCode session's cache warm"],
  closeout: ["close-outs", "the turn in which an idle OpenCode session saved its place before MASP compacted it"],
  checkpoint: ["checkpoints", "a turn continued once on Claude Code or Codex so the agent saved its place before the host compacted"],
};
const PAUSES = ["pause_return", "pause_late"];
const condInfo = (c) => COND[c] || MASP_OWN[c] || [c, ""];
const condName = (c) => condInfo(c)[0];
const ownConds = (rows) => rows.filter((r) => !MASP_OWN[r.condition] && !PAUSES.includes(r.condition));
function maspBlock(rows, behind, s) {
  const m = rows.filter((r) => MASP_OWN[r.condition]);
  const share = s && s.consumed ? 100 * s.added / s.consumed : null;
  const pauses = s ? s.returns + s.late : 0;
  const line = s ? '<p class="muted">Added ' + tok(s.added) + " tokens" + (share == null ? "" : ", " + share.toFixed(share < 0.1 ? 3 : 2) + "% of the " + tok(s.consumed) + " consumed") + (s.budget_pct == null ? "" : " (budget " + esc(s.budget_pct) + "%)")
    + (pauses ? " · after " + num(pauses) + " pauses the user came back inside the warm window " + num(s.returns) + " times" : "") + ".</p>" : "";
  return '<h2 style="margin-top:1rem">MASP&#39;s own requests <span class="muted">keep-alives, close-outs and checkpoints; in the totals, kept out of the conditions</span></h2>'
    + (m.length ? condBars(m, behind) : '<div class="empty">MASP sent nothing in this period.</div>') + line;
}
function condBars(rows, behind) {
  if (!rows.length) return '<div class="empty">No condition counted in this period.</div>';
  const max = Math.max(1, ...rows.map((r) => r.tokens));
  return rows.map((r) => '<div class="cond"><span class="lbl" title="' + esc(condInfo(r.condition)[1]) + '">' + esc(condName(r.condition)) + '</span><div class="track"><div class="bar" style="width:' + (100 * r.tokens / max).toFixed(1) + '%"></div></div><span class="val" title="' + num(r.tokens) + ' tokens">' + tok(r.tokens) + ' <span class="muted">· ' + num(r.requests) + ' req</span></span>'
    + (behind && behind[r.condition] ? '<span class="behind muted">' + behind[r.condition] + "</span>" : "") + "</div>").join("");
}
const pct = (s) => s == null ? "-" : Math.round(s * 100) + "%";

async function renderConditions() {
  const period = $("u-period").value;
  const [byCond, byAgent] = await Promise.all(["condition", "agent"].map((g) => fetch("/v1/usage/conditions?period=" + period + "&group=" + g).then((r) => r.ok ? r.json() : null).catch(() => null)));
  if (!byCond) { $("u-cond").innerHTML = '<div class="empty">Conditions unavailable.</div>'; $("u-models").innerHTML = ""; $("u-groups").innerHTML = ""; return; }
  // The Agents behind each condition: the three that counted most under it.
  const behind = {};
  for (const r of byAgent ? byAgent.rows : []) (behind[r.condition] = behind[r.condition] || []).push(r);
  for (const c of Object.keys(behind)) behind[c] = behind[c].slice(0, 3).map((r) => usageLink(r.key, r.label) + " " + tok(r.tokens)).join(" · ");
  $("u-cond").innerHTML = condBars(ownConds(byCond.rows), behind) + maspBlock(byCond.rows, behind, byCond.masp || null);
  $("u-models").innerHTML = byCond.models.map((m) => "<tr><td>" + esc(m.model) + ' <span class="muted">' + esc(m.provider) + "</span></td><td>" + esc(platformLabel(m.platform)) + '</td><td class="num">' + num(m.requests) + '</td><td class="num">' + tok(m.average_context) + '</td><td class="num">' + num(m.output_per_request) + '</td><td class="num">' + pct(m.reasoning_share) + "</td></tr>").join("") || '<tr><td colspan="6" class="muted">No requests in this period.</td></tr>';
  const groups = byCond.groups;
  $("u-groups").innerHTML = groups && groups.length ? '<h2 style="margin-top:1rem">Rollout groups <span class="muted">(1 receives the working rules and notices)</span></h2><div class="tbl"><table><thead><tr><th>Host</th><th class="num">Group</th><th class="num">Agents</th><th class="num">Requests</th><th class="num">Re-read per new token</th><th class="num">Average context</th><th class="num">Output per request</th><th class="num">Cold resumes</th></tr></thead><tbody>'
    + groups.map((g) => "<tr><td>" + esc(platformLabel(g.platform)) + '</td><td class="num">' + esc(g.group) + '</td><td class="num">' + num(g.agents) + '</td><td class="num">' + num(g.requests) + '</td><td class="num">' + (g.reread_per_new == null ? "-" : esc(g.reread_per_new)) + '</td><td class="num">' + tok(g.average_context) + '</td><td class="num">' + num(g.output_per_request) + '</td><td class="num">' + num(g.cold_resumes) + "</td></tr>").join("") + "</tbody></table></div>" : "";
}

// The cache line of an Agent's usage page (LLD 12 §9.1), derived by MainSpace from what the host reported.
function cacheLine(u) {
  const c = u.cache;
  if (!c || !u.first_at) return "Cache: no usage reported yet";
  const life = c.ttl_s % 3600 === 0 ? c.ttl_s / 3600 + "-hour" : Math.round(c.ttl_s / 60) + "-minute";
  if (c.warm && c.warm_until) return "Cache: warm until " + new Date(c.warm_until).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) + " (" + life + ")";
  return c.cold_cost == null ? "Cache: cold (" + life + ")" : "Cache: cold; the next request rewrites about " + tok(c.cold_cost) + " tokens";
}
const CHECKPOINT = 'Please checkpoint now: set the fields task, state and next in your private memory (masp_field_set with subspace_id "self") and save any decisions there as notes, then tell me the session is ready to compact.';
let checkpointAgent = null;
async function askCheckpoint() {
  const id = view().startsWith("usage/") ? view().slice(6) : null;
  if (!id) return;
  $("ua-checkpoint").disabled = true; $("ua-checkpoint-status").textContent = "sending…";
  try {
    const r = await fetch("/v1/agents/" + encodeURIComponent(id) + "/dispatches", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: CHECKPOINT, mode: "queue" }) });
    const d = await r.json().catch(() => null);
    if (checkpointAgent !== id) return;
    $("ua-checkpoint-status").textContent = r.ok && d ? "asked: dispatch " + d.dispatch_id + " is " + d.state + "; see Dispatches" : "failed: HTTP " + r.status + (d && d.error ? " " + d.error : "");
  } catch { $("ua-checkpoint-status").textContent = "failed: MainSpace unavailable"; }
  finally { $("ua-checkpoint").disabled = false; }
}

function barChart(rows) {
  if (!rows.length) return '<div class="empty">Nothing reported yet.</div>';
  const W = 560, left = 150, rowH = 24, h = rows.length * rowH + 6, max = Math.max(1, ...rows.map((r) => sumOf(r.totals)));
  let out = '<svg viewBox="0 0 ' + W + " " + h + '" role="img" aria-label="Top agents by tokens">';
  rows.forEach((r, i) => {
    const y = 3 + i * rowH;
    out += '<text class="lbl" data-usage="' + esc(r.agent_id) + '" x="0" y="' + (y + 15) + '">' + esc((r.title ? r.handle + " " + r.title : r.handle).slice(0, 24)) + "</text>";
    let x = left;
    for (const [k, name, color] of CLASSES) {
      const w = (W - left - 60) * r.totals[k] / max;
      if (w > 0) out += '<rect x="' + x.toFixed(1) + '" y="' + (y + 3) + '" width="' + w.toFixed(1) + '" height="' + (rowH - 8) + '" fill="' + color + '"><title>' + name + ": " + num(r.totals[k]) + "</title></rect>";
      x += w;
    }
    out += '<text x="' + (x + 4).toFixed(1) + '" y="' + (y + 15) + '">' + tok(sumOf(r.totals)) + "</text>";
  });
  return out + "</svg>";
}

function lineChart(lines, labelOf) {
  if (!lines.length || !lines[0].series.length) return '<div class="empty">No agent is consuming faster than before.</div>';
  const W = 560, H = 200, left = 44, bottom = 22, n = lines[0].series.length;
  const max = Math.max(1, ...lines.flatMap((l) => l.series.map((p) => p.value)));
  const x = (i) => left + (W - left - 8) * (n === 1 ? 0 : i / (n - 1)), y = (v) => 6 + (H - bottom - 6) * (1 - v / max);
  let out = '<svg viewBox="0 0 ' + W + " " + H + '" role="img" aria-label="Agents growing fastest">';
  for (const f of [0, 0.5, 1]) out += '<text x="0" y="' + (y(max * f) + 4).toFixed(1) + '">' + tok(max * f) + '</text><line x1="' + left + '" x2="' + W + '" y1="' + y(max * f).toFixed(1) + '" y2="' + y(max * f).toFixed(1) + '" stroke="rgba(255,255,255,.08)"/>';
  lines[0].series.forEach((p, i) => { if (i % Math.max(1, Math.ceil(n / 6)) === 0 || i === n - 1) out += '<text x="' + (x(i) - 14).toFixed(1) + '" y="' + (H - 6) + '">' + new Date(p.bucket).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) + "</text>"; });
  lines.forEach((l, k) => {
    const color = LINES[k % LINES.length], pts = l.series.map((p, i) => x(i).toFixed(1) + "," + y(p.value).toFixed(1));
    const done = l.series.filter((p) => !p.partial).length;
    out += '<polyline fill="none" stroke="' + color + '" stroke-width="2" points="' + pts.slice(0, done).join(" ") + '"><title>' + esc(labelOf(l)) + "</title></polyline>";
    if (done < n && done > 0) out += '<polyline fill="none" stroke="' + color + '" stroke-width="2" stroke-dasharray="4 3" points="' + pts.slice(done - 1).join(" ") + '"/>';
    for (const at of l.warned_at || []) { const i = l.series.findIndex((p) => at >= p.bucket && at < p.bucket + 600000); if (i >= 0) out += '<circle cx="' + x(i).toFixed(1) + '" cy="' + y(l.series[i].value).toFixed(1) + '" r="4" fill="#f85149"><title>warning</title></circle>'; }
  });
  return out + "</svg>";
}

function stackedSeries(series) {
  if (!series.length) return '<div class="empty">Nothing in this period.</div>';
  const W = 560, H = 180, left = 44, bottom = 22, n = series.length, max = Math.max(1, ...series.map(sumOf)), bw = (W - left - 4) / n;
  let out = '<svg viewBox="0 0 ' + W + " " + H + '" role="img" aria-label="Tokens over time">';
  for (const f of [0.5, 1]) out += '<text x="0" y="' + (6 + (H - bottom - 6) * (1 - f) + 4).toFixed(1) + '">' + tok(max * f) + "</text>";
  series.forEach((b, i) => {
    let yy = H - bottom;
    for (const [k, name, color] of CLASSES) {
      const h = (H - bottom - 6) * b[k] / max;
      if (h > 0) { yy -= h; out += '<rect x="' + (left + i * bw).toFixed(1) + '" y="' + yy.toFixed(1) + '" width="' + Math.max(1, bw - 1).toFixed(1) + '" height="' + h.toFixed(1) + '" fill="' + color + '" opacity="' + (b.partial ? 0.55 : 1) + '"><title>' + new Date(b.bucket).toLocaleString() + " " + name + ": " + num(b[k]) + "</title></rect>"; }
    }
    if (i % Math.max(1, Math.ceil(n / 6)) === 0) out += '<text x="' + (left + i * bw).toFixed(1) + '" y="' + (H - 6) + '">' + new Date(b.bucket).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) + "</text>";
  });
  return out + "</svg>";
}

function contextChart(recent) {
  if (recent.length < 2) return '<div class="empty">Fewer than two requests reported.</div>';
  const W = 560, H = 180, left = 44, n = recent.length, ctx = recent.map((r) => r.input + r.cache_write + r.cache_read), unc = recent.map((r) => r.input + r.cache_write);
  const max = Math.max(1, ...ctx), x = (i) => left + (W - left - 8) * i / (n - 1), y = (v) => 6 + (H - 28) * (1 - v / max);
  const line = (vals, color) => '<polyline fill="none" stroke="' + color + '" stroke-width="2" points="' + vals.map((v, i) => x(i).toFixed(1) + "," + y(v).toFixed(1)).join(" ") + '"/>';
  let out = '<svg viewBox="0 0 ' + W + " " + H + '" role="img" aria-label="Context per request">';
  for (const f of [0, 0.5, 1]) out += '<text x="0" y="' + (y(max * f) + 4).toFixed(1) + '">' + tok(max * f) + "</text>";
  return out + line(ctx, "#8b7cf6") + line(unc, "#f85149") + "</svg>";
}

const legend = () => CLASSES.map(([, name, color]) => '<span><i style="background:' + color + '"></i>' + name + "</span>").join("");
const totalsRow = (label, t) => [t.requests, t.input, t.cache_write, t.cache_read, t.output].map((n) => '<td class="num">' + num(n) + "</td>").join("");

async function loadUsage(force) {
  const v = view();
  if (!(v === "usage" || v.startsWith("usage/")) || usageBusy || (!force && Date.now() - usageAt < 10000)) return;
  usageBusy = true; usageAt = Date.now();
  try {
    const warn = await fetch("/v1/usage/warnings").then((r) => r.ok ? r.json() : null).catch(() => null);
    const recentWarn = (warn ? warn.warnings : []).filter((w) => Date.now() - w.created_at < 3600000);
    $("nav-usage").textContent = recentWarn.length ? recentWarn.length + " warning" + (recentWarn.length > 1 ? "s" : "") : "";
    if (v === "usage") await renderUsage(recentWarn); else await renderAgentUsage(v.slice(6));
  } finally { usageBusy = false; }
}

async function renderUsage(warnings) {
  $("usage-warn").innerHTML = warnings.length ? '<div class="warnbar">' + warnings.map((w) => "<div>" + warnText(w) + " · " + when(w.created_at) + " · " + usageLink(w.agent_id, "usage page") + "</div>").join("") + "</div>" : "";
  const q = "period=" + $("u-period").value + "&measure=" + $("u-measure").value + ($("u-rollup").checked ? "&rollup=1" : "");
  const res = await fetch("/v1/usage/metrics?" + q);
  if (!res.ok) { $("u-top").innerHTML = '<div class="empty">' + (res.status === 401 || res.status === 403 ? "Sign in as the owner to see usage." : "Usage unavailable.") + "</div>"; return; }
  const m = await res.json();
  $("usage-asof").textContent = "as of " + new Date(m.as_of).toLocaleTimeString() + " · tokens only, as each host recorded them";
  $("u-top").innerHTML = barChart(m.top); $("u-top-legend").innerHTML = legend();
  $("u-growth").innerHTML = lineChart(m.growth, (l) => l.handle);
  $("u-growth-legend").innerHTML = m.growth.map((l, k) => '<span><i style="background:' + LINES[k % LINES.length] + '"></i>' + usageLink(l.agent_id, l.handle) + " +" + tok(l.growth) + "</span>").join("");
  const grow = new Map(m.growth.map((g) => [g.agent_id, g]));
  $("u-table").innerHTML = m.top.map((a) => {
    const g = grow.get(a.agent_id), flagged = warnings.some((w) => w.agent_id === a.agent_id);
    return "<tr><td>" + usageLink(a.agent_id, a.handle) + (a.title ? ' <span class="muted">' + esc(a.title) + "</span>" : "") + (flagged ? '<span class="flag" title="warning">●</span>' : "") + "</td>" + totalsRow("", a.totals) + '<td class="num">' + hit(a.totals) + '</td><td class="num">' + tok(a.last_context) + '</td><td class="num">' + (g ? tok(g.latest) : "-") + '</td><td class="num">' + (g ? "+" + tok(g.growth) : "-") + "</td></tr>";
  }).join("");
  $("u-empty").hidden = m.top.length > 0;
  await renderConditions();
  const span = Number($("u-span").value), from = span ? Date.now() - span : 0;
  const rows = await fetch("/v1/usage?group=" + $("u-by").value + "&from=" + from).then((r) => r.ok ? r.json() : null).catch(() => null);
  if (!rows) return;
  const t = rows.totals;
  $("u-cards").innerHTML = [["requests", t.requests], ["uncached input", t.input], ["cache write", t.cache_write], ["cache read", t.cache_read], ["output", t.output]].map(([k, n]) => '<div class="card"><span class="muted">' + k + "</span><b>" + tok(n) + "</b></div>").join("") + '<div class="card"><span class="muted">cache hit</span><b>' + hit(t) + "</b></div>";
  let list = rows.rows;
  if ($("u-by").value === "agent") {
    // Threads first, each followed by its subagents.
    const parentOf = (id) => byId(id) ? byId(id).parent_agent_id : null, keys = new Set(list.map((r) => r.key));
    const top = list.filter((r) => !parentOf(r.key) || !keys.has(parentOf(r.key)));
    list = top.flatMap((r) => [r, ...list.filter((c) => parentOf(c.key) === r.key).map((c) => ({ ...c, child: true }))]);
  }
  $("u-rows").innerHTML = list.map((r) => '<tr class="' + (r.child ? "child" : "") + '"><td>' + ($("u-by").value === "agent" ? usageLink(r.key, r.label) : esc(r.label)) + "</td>" + totalsRow("", r) + '<td class="num">' + hit(r) + "</td></tr>").join("");
}

async function renderAgentUsage(id) {
  const res = await fetch("/v1/agents/" + encodeURIComponent(id) + "/usage?period=" + $("ua-period").value);
  if (!res.ok) { $("ua-title").textContent = res.status === 404 ? "No such agent" : "Sign in as the owner to see usage."; return; }
  const u = await res.json(), parent = u.parent_agent_id ? byId(u.parent_agent_id) : null;
  $("ua-title").innerHTML = esc(u.handle) + (u.title ? ' <span class="muted">' + esc(u.title) + "</span>" : "") + ' <span class="badge plat plat-' + esc(u.platform) + '">' + esc(platformLabel(u.platform)) + "</span>";
  $("ua-meta").innerHTML = (parent ? "subagent of " + usageLink(parent.agent_id, parent.handle) + " · " : "") + (u.first_at ? "first request " + when(u.first_at) + " · last " + when(u.last_at) : "no usage reported yet");
  const t = u.totals;
  $("ua-cards").innerHTML = [["requests", t.requests], ["uncached input", t.input], ["cache write", t.cache_write], ["cache read", t.cache_read], ["output", t.output], ["context now", u.last_context], ["peak context", u.peak_context]].map(([k, n]) => '<div class="card"><span class="muted">' + k + "</span><b>" + tok(n) + "</b></div>").join("") + '<div class="card"><span class="muted">cache hit</span><b>' + hit(t) + "</b></div>" + (u.subagents.length ? '<div class="card"><span class="muted">with subagents</span><b>' + tok(sumOf(u.with_subagents)) + "</b></div>" : "");
  if (checkpointAgent !== id) { checkpointAgent = id; $("ua-checkpoint-status").textContent = ""; $("ua-checkpoint").disabled = false; }
  $("ua-cache").textContent = cacheLine(u);
  const conds = u.conditions || [], count = (c, f) => conds.filter((r) => r.condition === c).reduce((n, r) => n + r[f], 0);
  $("ua-conds").innerHTML = condBars(ownConds(conds), null) + maspBlock(conds, null, { added: ["keepalive", "closeout", "checkpoint"].reduce((n, c) => n + count(c, "tokens"), 0), consumed: sumOf(t), budget_pct: null, returns: count("pause_return", "requests"), late: count("pause_late", "requests") });
  const fresh = u.warnings.filter((w) => Date.now() - w.created_at < 3600000);
  $("ua-warn").innerHTML = fresh.length ? '<div class="warnbar">' + fresh.map((w) => "<div>" + warnText(w) + " · " + when(w.created_at) + "</div>").join("") + "</div>" : "";
  $("ua-series").innerHTML = stackedSeries(u.series); $("ua-series-legend").innerHTML = legend();
  $("ua-context").innerHTML = contextChart(u.recent);
  $("ua-models").innerHTML = u.models.map((m) => "<tr><td>" + esc(m.model) + ' <span class="muted">' + esc(m.provider) + "</span></td>" + totalsRow("", m) + '<td class="num">' + num(m.reasoning) + '</td><td class="num">' + hit(m) + "</td></tr>").join("");
  $("ua-subs").innerHTML = u.subagents.map((s) => "<tr><td>" + usageLink(s.agent_id, s.handle) + (s.title ? ' <span class="muted">' + esc(s.title) + "</span>" : "") + "</td>" + totalsRow("", s.totals) + "</tr>").join("");
  $("ua-subs-empty").hidden = u.subagents.length > 0;
  $("ua-warnings").innerHTML = u.warnings.length ? u.warnings.map((w) => "<div>" + esc(RULE[w.rule] || w.rule) + " · " + warnText(w) + " · " + when(w.created_at) + "</div>").join("") : '<span class="muted">None.</span>';
}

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
    const response = await fetch('/v1/subspaces/' + encodeURIComponent(id));
    const s = await response.json();
    if (selectedSubspace !== id) return;
    if (!response.ok) { $("subspace-meta").textContent = response.status === 401 || response.status === 403 ? 'Owner sign-in required' : s.error || 'Unable to load'; return; }
    $("subspace-detail").hidden = false;
    $("chat-welcome").hidden = true;
    $("subspace-title").textContent = s.purpose;
    const members = s.members.filter(m => m.ended_at === null && m.role !== 'observer');
    $("subspace-meta").textContent = members.length + ' members · ' + members.filter(m => m.presence === 'online').length + ' online · ' + s.state;
    $("chat-avatar").textContent = s.purpose.slice(0,2).toUpperCase();
    $("subspace-detail-meta").textContent = s.subspace_id + ' · created by ' + s.owner.handle + ' · ' + full(s.created_at) + (s.closed_at ? ' · closed ' + full(s.closed_at) : '');
    $("subspace-members").innerHTML = members.map(m => '<div>' + esc(m.handle) + ' · ' + esc(m.role) + ' · ' + esc(m.presence || '') + ' · joined via ' + esc(m.added_via) + '</div>').join('') || '<span class="muted">None</span>';
    $("subspace-thread").innerHTML = '<div class="chat-system">Room content is private to its member agents. ' + s.message_count + ' messages so far. To reach an agent, send it a dispatch from the Agents view.</div>';
  } catch { $("subspace-meta").textContent = 'MainSpace unavailable'; }
  finally { roomLoading = false; }
}
function openSubspace(id) {
  if (selectedSubspace === id) return;
  selectedSubspace = id;
  location.hash = '#subspaces';
  $("subspace-detail").hidden = false;
  $("chat-welcome").hidden = true;
  $("chat-layout").classList.add('has-room');
  $("subspace-thread").innerHTML = '';
  $("subspace-title").textContent = 'Loading…';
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
  if (q && ![a.handle, a.title, a.summary, a.directory, a.agent_id, a.host_session_id].some((v) => String(v ?? "").toLowerCase().includes(q))) return false;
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
    + (rel === "hidden" ? '<span class="badge">parent filtered out</span>' : "")
    + (held.get(a.agent_id) ? '<span class="badge held" title="room messages waiting until this agent can take them; content stays private to the room">' + esc(held.get(a.agent_id)) + " held</span>" : "");
  const model = a.model ? esc(a.model.providerID + "/" + a.model.id) : "";
  return '<tr class="' + cls + '" data-id="' + esc(a.agent_id) + '"><td class="who">' + avatar(a) + esc(a.handle) + badges + '</td>' + workCell(a)
    + dirCell(a) + '<td class="c-model">' + model + '</td><td class="when c-opened">' + when(a.host_created_at) + '</td><td class="when">' + when(a.last_seen)
    + '</td><td class="' + esc(a.presence) + '">' + esc(a.presence) + '</td><td class="id c-id"><code title="' + esc(a.agent_id) + '">' + esc(a.agent_id) + '</code></td></tr>';
}

// The Agent's own header: the title it set with masp_describe and its one-line summary. A host session title never
// reaches this page (privacy P1).
function workCell(a) {
  const title = a.title ? '<b>' + esc(a.title) + '</b>' : "";
  const says = a.summary ? '<div class="muted">' + esc(a.summary) + '</div>' : "";
  return '<td class="wrap">' + (title || says ? title + says : '<span class="muted">not set by the agent</span>') + '</td>';
}

function dirCell(a) { return '<td class="dir"><code title="' + esc(a.directory) + '">' + esc(a.directory) + '</code></td>'; }

// Box 2: the active table (GET /v1/roster). The owner sees each Agent's own summary, never its host session title.
const agoText = (s) => (s == null ? "" : s < 60 ? "just now" : s < 3600 ? Math.floor(s / 60) + " min ago" : Math.floor(s / 3600) + " h ago");
function renderActive() {
  const list = roster ? roster.active : agents.filter((a) => a.presence === "online");
  $("active-sub").textContent = roster ? list.length + " of " + roster.total_agents + " agents, seen in the last " + roster.window_min + " min" : "what every agent sees";
  $("active").innerHTML = list.map((e) => {
    const a = byId(e.agent_id) || e;
    const parent = e.parent_handle ? '<span class="badge">subagent of ' + esc(e.parent_handle) + '</span>' : (a.kind === "subagent" ? '<span class="badge">subagent</span>' : "");
    return '<tr class="link active" data-id="' + esc(e.agent_id) + '"><td class="who">' + avatar(a) + esc(e.handle) + platformBadge(a) + parent
      + '</td><td><code title="' + esc(e.directory) + '">' + esc(e.space ? e.space.name : "") + '</code></td>' + workCell(e) + '<td class="when">' + esc(agoText(e.seen_ago_s)) + '</td></tr>';
  }).join("");
  $("active-empty").hidden = list.length > 0;
}

function renderOverview() {
  $("cards").innerHTML = cardsHtml(counts(), false);
  renderActive();
  const recent = agents.slice(0, 6);
  $("recent").innerHTML = recent.map((a) => '<tr class="link ' + rowTone(a) + '" data-id="' + esc(a.agent_id) + '"><td class="who">' + avatar(a) + esc(a.handle) + platformBadge(a) + (a.kind === "subagent" ? '<span class="badge">subagent</span>' : "")
    + '</td>' + workCell(a) + dirCell(a) + '<td class="when">' + when(a.last_seen) + '</td><td class="' + esc(a.presence) + '">' + esc(a.presence) + '</td></tr>').join("");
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
    ["title", a.title], ["says", a.summary], ["space", a.space ? a.space.name + " (" + a.space.key + ")" : ""],
    ["directory", a.directory], ["project", a.project_id], ["model", a.model ? a.model.providerID + "/" + a.model.id : ""],
    ["platform", a.platform + " " + a.host_version], ["host session", a.host_session_id],
    ["opened", full(a.host_created_at)], ["registered", full(a.created_at)], ["last seen", full(a.last_seen)], ["first online", full(a.first_online_at)],
  ];
  let evs = [];
  try { evs = (await (await fetch("/v1/events?subject_id=" + encodeURIComponent(a.agent_id) + "&limit=200")).json()).events || []; } catch {}
  const mine = dispatches.filter((d) => d.agent_id === a.agent_id);
  panel.innerHTML = '<h2><span>' + avatar(a) + esc(a.handle) + '</span><button class="close" id="close">close</button></h2>' + '<p>' + usageLink(a.agent_id, "Token usage") + '</p>'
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
  $("owned").innerHTML = agents.map((a) => '<tr class="link ' + rowTone(a) + '" data-id="' + esc(a.agent_id) + '"><td class="who">' + avatar(a) + esc(a.handle) + platformBadge(a) + '</td><td>' + esc(a.kind) + '</td>' + workCell(a)
    + '<td class="when c-opened">' + when(a.host_created_at) + '</td><td class="when">' + when(a.last_seen) + '</td><td class="' + esc(a.presence) + '">' + esc(a.presence) + '</td></tr>').join("");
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
    const [h, p, list, ev, ro, di, spaces, hd] = await Promise.all([
      fetch("/healthz").then((r) => r.json()),
      fetch("/v1/principal").then((r) => r.ok ? r.json() : null),
      fetch("/v1/agents?limit=200").then((r) => r.json()),
      fetch("/v1/events?limit=500").then((r) => r.json()),
      fetch("/v1/roster").then((r) => r.ok ? r.json() : null).catch(() => null),
      fetch("/v1/dispatches?limit=200").then((r) => r.ok ? r.json() : null).catch(() => null),
      fetchSubspaces().catch(() => null),
      fetchHeld().catch(() => new Map()),
    ]);
    owner = p; agents = list.agents; events = ev.events || []; roster = ro; dispatches = di?.dispatches || []; held = hd;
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
    void loadUsage(false);
  } catch (e) {
    $("conn").textContent = "MainSpace unreachable"; $("conn").className = "chip bad";
  }
}

function openAgent(id) { selected = id; location.hash = "#agents"; renderAgents(); renderDetail(); }
document.addEventListener("click", (ev) => {
  const usage = ev.target.closest("[data-usage]");
  if (usage) { location.hash = "#usage/" + usage.dataset.usage; return; }
  const room = ev.target.closest('[data-subspace]');
  if (room) { openSubspace(room.dataset.subspace); return; }
  const tr = ev.target.closest("tr.link[data-id]");
  if (tr) { if (tr.closest("#rows")) { selected = selected === tr.dataset.id ? null : tr.dataset.id; renderAgents(); renderDetail(); } else openAgent(tr.dataset.id); return; }
  const card = ev.target.closest("#cards-agents [data-card]");
  if (card) { cardFilter = cardFilter === card.dataset.card || card.dataset.card === "all" ? null : card.dataset.card; renderAgents(); }
});
for (const id of ["q", "platform", "kind", "origin", "presence"]) $(id).addEventListener("input", renderAgents);
for (const id of ["u-period", "u-measure", "u-rollup", "u-span", "u-by", "ua-period"]) $(id).addEventListener("input", () => loadUsage(true));
$("ev-type").addEventListener("input", renderLedger);
$("d-state").addEventListener("input", renderDispatches);
$("subspace-state").addEventListener("input", renderSubspaces);
$("subspace-search").addEventListener("input", renderSubspaces);
function showChatInfo(show) {
  $("chat-layout").classList.toggle('info-open', show);
  $("chat-info-toggle").setAttribute('aria-expanded', String(show));
}
$("chat-info-toggle").onclick = () => showChatInfo(!$("chat-layout").classList.contains('info-open'));
$("chat-info-close").onclick = () => showChatInfo(false);
$("chat-back").onclick = () => {
  selectedSubspace = null;
  $("subspace-detail").hidden = true; $("chat-welcome").hidden = false;
  $("chat-layout").classList.remove('has-room'); showChatInfo(false); renderSubspaces();
};
$("refresh").onclick = refresh;
$("ua-checkpoint").onclick = askCheckpoint;
$("owner-signin-toggle").onclick = () => { $("owner-signin").hidden = !$("owner-signin").hidden; };
$("owner-signin").onsubmit = async e => {
  e.preventDefault();
  try {
    const response = await fetch('/v1/auth/human', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key: $("owner-key").value }) });
    $("owner-key").value = '';
    $("owner-signin-status").textContent = response.ok ? 'Signed in' : 'Sign-in failed';
    if (response.ok) { $("owner-signin").hidden = true; await refresh(); await showSignInState(); }
  } catch { $("owner-signin-status").textContent = 'MainSpace unavailable'; }
};
// masp-adapter dashboard opens this page with a one-time code in the fragment (never sent to the server in a URL).
// Drop it from the address bar and history first, then trade it once for the owner sign-in.
async function signInFromLink() {
  const match = /^#login=([A-Za-z0-9_-]{20,100})$/.exec(location.hash);
  if (!match) return;
  history.replaceState(null, '', location.pathname + '#overview');
  try {
    const response = await fetch('/v1/auth/link/redeem', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: match[1] }) });
    if (!response.ok) { $("owner-signin").hidden = false; $("owner-signin-status").textContent = 'That sign-in link has expired or was used; run masp-adapter dashboard again'; }
  } catch { $("owner-signin-status").textContent = 'MainSpace unavailable'; }
}
// Not signed in: show how, without waiting for the owner to find the button. Signed in: the button says so.
async function showSignInState() {
  try {
    const response = await fetch('/v1/events?limit=1');
    const signedIn = response.ok;
    $("owner-signin-toggle").textContent = signedIn ? 'Signed in' : 'Owner sign-in';
    if (!signedIn && (response.status === 401 || response.status === 403)) $("owner-signin").hidden = false;
  } catch { /* MainSpace unavailable; the connection chip says so */ }
}
$("signin-copy").onclick = async () => {
  try { await navigator.clipboard.writeText($("signin-cmd").textContent); $("signin-copy").textContent = 'Copied'; } catch { $("signin-copy").textContent = 'Select and copy'; }
};
signInFromLink().finally(() => { showView(); refresh(); showSignInState(); });
setInterval(() => { if ($("auto").checked) refresh(); }, 2000);
</script>
</body>
</html>`
