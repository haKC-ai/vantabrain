import * as vscode from 'vscode';
import * as api from './api';

let panel: vscode.WebviewPanel | undefined;
let timer: NodeJS.Timeout | undefined;

export function openHud(context: vscode.ExtensionContext) {
  if (panel) {
    panel.reveal(vscode.ViewColumn.Active);
    return;
  }

  panel = vscode.window.createWebviewPanel(
    'vantabrain.hud',
    'VantaBrain · Live HUD',
    vscode.ViewColumn.Active,
    {
      enableScripts: true,
      retainContextWhenHidden: true,
    },
  );

  panel.webview.html = renderShell();

  panel.webview.onDidReceiveMessage(async (msg) => {
    if (!panel) { return; }
    try {
      if (msg.type === 'togglePlugin') {
        await api.togglePlugin(msg.plugin, msg.enabled);
        await pushUpdate();
      } else if (msg.type === 'openDashboard') {
        const url = vscode.workspace.getConfiguration('vantabrain').get('dashboardUrl', 'http://localhost:3300');
        vscode.env.openExternal(vscode.Uri.parse(url));
      } else if (msg.type === 'autoSync') {
        await api.autoSync();
        await pushUpdate();
      } else if (msg.type === 'scanFleet') {
        await api.scanFleet();
        await pushUpdate();
      } else if (msg.type === 'refresh' || msg.type === 'ready') {
        await pushUpdate();
      }
    } catch (e: any) {
      panel.webview.postMessage({ type: 'error', message: e.message });
    }
  });

  panel.onDidDispose(() => {
    panel = undefined;
    if (timer) { clearInterval(timer); timer = undefined; }
  });

  const intervalSec = vscode.workspace.getConfiguration('vantabrain').get('hudRefreshInterval', 5);
  timer = setInterval(pushUpdate, Math.max(2, intervalSec) * 1000);
  context.subscriptions.push({ dispose: () => { if (timer) { clearInterval(timer); } } });
}

async function pushUpdate() {
  if (!panel) { return; }
  try {
    const [stats, brain, plugins, machines, activity, status, insults] = await Promise.all([
      api.getStats().catch(() => null),
      api.getBrain().catch(() => null),
      api.getPlugins().catch(() => null),
      api.getMachines().catch(() => []),
      api.getActivityLog().catch(() => []),
      api.getStatusFull().catch(() => null),
      api.getInsults().catch(() => null),
    ]);

    panel.webview.postMessage({
      type: 'state',
      payload: {
        stats: stats || {},
        brain: brain || {},
        plugins: plugins || {},
        machines: machines || [],
        activity: Array.isArray(activity) ? activity : (activity as any)?.entries || [],
        status: status || {},
        insults: insults || null,
        ts: Date.now(),
      },
    });
  } catch (e: any) {
    panel.webview.postMessage({ type: 'error', message: e.message });
  }
}

function renderShell(): string {
  return /* html */ `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline';" />
<style>
  :root {
    --bg: #0a0a12;
    --bg-panel: rgba(16, 14, 26, 0.92);
    --bg-hover: rgba(30, 26, 48, 0.9);
    --bg-inset: rgba(6, 5, 10, 0.7);
    --border: rgba(80, 60, 140, 0.22);
    --border-bright: rgba(120, 90, 200, 0.4);
    --border-panel: rgba(80, 60, 140, 0.35);
    --text: #d0cce0;
    --text-dim: #5a5470;
    --text-bright: #eae6f8;
    --cyan: #5ee4ff;
    --green: #3fb950;
    --red: #f85149;
    --yellow: #d29922;
    --magenta: #bc8cff;
    --purple: #9065e0;
    --pink: #f778ba;
  }
  * { margin: 0; padding: 0; box-sizing: border-box; }
  html, body {
    background: var(--bg);
    color: var(--text);
    font-family: 'JetBrains Mono', 'SF Mono', 'Fira Code', Menlo, Consolas, monospace;
    font-size: 12px;
    line-height: 1.4;
    height: 100vh;
    overflow-y: auto;
  }
  /* ── Top bar ─────────────────────────────────────────── */
  .topbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 6px 12px;
    background: rgba(12, 10, 20, 0.95);
    border-bottom: 1px solid var(--border-panel);
    position: sticky;
    top: 0;
    z-index: 50;
    backdrop-filter: blur(12px);
  }
  .topbar-left { display: flex; align-items: center; gap: 8px; }
  .topbar-center { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; }
  .topbar-right { display: flex; align-items: center; gap: 8px; }
  .logo {
    font-size: 14px;
    font-weight: 700;
    color: var(--magenta);
    text-shadow: 0 0 20px rgba(188, 140, 255, 0.3);
    letter-spacing: 0.5px;
  }
  .logo-mark {
    display: inline-block;
    width: 10px; height: 10px;
    border-radius: 50%;
    background: linear-gradient(135deg, var(--magenta), var(--cyan));
    box-shadow: 0 0 8px var(--magenta);
    margin-right: 6px;
    vertical-align: middle;
  }
  .logo-mark.live { animation: throb 1.4s ease-in-out infinite; }
  @keyframes throb {
    0%, 100% { box-shadow: 0 0 8px var(--magenta); transform: scale(1); }
    50%      { box-shadow: 0 0 18px var(--cyan); transform: scale(1.18); }
  }
  .version { font-size: 9px; color: var(--text-dim); font-weight: 400; margin-left: 4px; }
  .navlink {
    padding: 3px 9px;
    font-size: 10px;
    color: var(--text-dim);
    border-radius: 4px;
    font-weight: 500;
    letter-spacing: 0.3px;
  }
  .navlink.active {
    color: var(--magenta);
    background: rgba(188, 140, 255, 0.12);
    box-shadow: inset 0 -2px 0 var(--magenta);
  }
  .machines-badge {
    font-size: 9px;
    color: var(--text-dim);
    padding: 2px 6px;
    background: rgba(94, 228, 255, 0.05);
    border: 1px solid rgba(94, 228, 255, 0.18);
    border-radius: 3px;
  }
  .machines-badge .num { color: var(--cyan); font-weight: 700; }
  .btn {
    padding: 3px 10px;
    border: 1px solid var(--border);
    border-radius: 4px;
    background: transparent;
    color: var(--text);
    font-family: inherit;
    font-size: 10px;
    cursor: pointer;
    white-space: nowrap;
  }
  .btn:hover { background: var(--bg-hover); border-color: var(--border-bright); }
  .btn-auto { border-color: rgba(63, 185, 80, 0.4); color: var(--bg); background: var(--green); font-weight: 600; }
  .btn-auto:hover { background: #4cc960; }
  .btn-unenroll { border-color: rgba(248, 81, 73, 0.3); color: var(--red); }

  /* ── Grid ─────────────────────────────────────────────── */
  .grid {
    display: flex;
    flex-direction: column;
    gap: 3px;
    padding: 3px;
  }
  .row {
    display: grid;
    gap: 3px;
  }
  .row-1 { grid-template-columns: 1fr 1.2fr 1fr 1.2fr 1fr 1.2fr; }
  .row-2 { grid-template-columns: 1fr; }
  .row-3 { grid-template-columns: 1.4fr 1.6fr 1.5fr 1fr; }

  /* ── Panel ────────────────────────────────────────────── */
  .panel {
    background: var(--bg-panel);
    border: 1px solid var(--border-panel);
    border-radius: 4px;
    overflow: hidden;
    display: flex;
    flex-direction: column;
    min-height: 0;
  }
  .panel-title {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 5px 10px;
    background: rgba(80, 60, 140, 0.08);
    border-bottom: 1px solid var(--border);
    font-size: 10px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.8px;
    color: var(--text-dim);
    flex-shrink: 0;
    user-select: none;
  }
  .panel-title .label { color: var(--magenta); }
  .panel-title .right { font-weight: 400; font-size: 9px; }
  .panel-body {
    padding: 8px 10px;
    flex: 1;
    overflow: auto;
    font-size: 11px;
  }
  .panel.rage { border-color: rgba(248, 81, 73, 0.3); }

  /* ── Stats cells ──────────────────────────────────────── */
  .stats-row {
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    gap: 4px;
    margin-bottom: 4px;
  }
  .stat-cell {
    background: var(--bg-inset);
    border: 1px solid var(--border);
    border-radius: 3px;
    padding: 6px 6px;
    text-align: center;
  }
  .stat-cell .sv {
    font-size: 20px;
    font-weight: 700;
    color: var(--cyan);
    line-height: 1.05;
    text-shadow: 0 0 10px rgba(94, 228, 255, 0.15);
    font-variant-numeric: tabular-nums;
  }
  .stat-cell .sl {
    font-size: 8px;
    color: var(--text-dim);
    text-transform: uppercase;
    letter-spacing: 0.5px;
    margin-top: 2px;
  }
  .savings {
    color: var(--green);
    margin-top: 4px;
    padding: 4px 6px;
    background: var(--bg-inset);
    border-radius: 3px;
    border: 1px solid var(--border);
    font-size: 10px;
    text-align: center;
  }
  .savings b { font-weight: 700; }

  /* ── Machine card ─────────────────────────────────────── */
  .machine {
    background: var(--bg-inset);
    border: 1px solid var(--border);
    border-radius: 3px;
    padding: 6px 8px;
    margin-bottom: 4px;
  }
  .machine:last-child { margin-bottom: 0; }
  .machine .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 4px;
  }
  .dot {
    display: inline-block;
    width: 6px; height: 6px;
    border-radius: 50%;
    margin-right: 4px;
    background: var(--green);
    box-shadow: 0 0 4px var(--green);
  }
  .dot.off { background: var(--red); box-shadow: none; }
  .machine .name { font-weight: 600; font-size: 11px; color: var(--text-bright); }
  .machine .sess { color: var(--cyan); font-size: 10px; font-weight: 600; }
  .machine .sess .dim { color: var(--text-dim); font-size: 8px; }
  .machine .meta {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    font-size: 9px;
    color: var(--text-dim);
  }
  .machine .bar {
    height: 3px;
    background: var(--bg);
    border-radius: 2px;
    margin-top: 4px;
    overflow: hidden;
  }
  .machine .fill { height: 100%; border-radius: 2px; }

  /* ── HBar (used in Brain, Tokens, Insults) ────────────── */
  .hbar {
    display: flex;
    align-items: center;
    gap: 4px;
    margin-bottom: 3px;
    font-size: 11px;
  }
  .hbar .lbl {
    min-width: 60px;
    text-align: right;
    color: var(--text-dim);
    font-size: 10px;
    flex-shrink: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .hbar .track {
    flex: 1;
    height: 12px;
    background: var(--bg-inset);
    border-radius: 2px;
    overflow: hidden;
    border: 1px solid rgba(80, 60, 140, 0.1);
  }
  .hbar .fill {
    height: 100%;
    border-radius: 2px;
    transition: width 0.4s ease;
    min-width: 2px;
  }
  .hbar .val {
    min-width: 50px;
    font-size: 10px;
    color: var(--text-dim);
    flex-shrink: 0;
  }
  .fill-cyan    { background: linear-gradient(90deg, var(--cyan),    rgba(94,228,255,0.4)); }
  .fill-magenta { background: linear-gradient(90deg, var(--magenta), rgba(188,140,255,0.4)); }
  .fill-green   { background: linear-gradient(90deg, var(--green),   rgba(63,185,80,0.4)); }
  .fill-yellow  { background: linear-gradient(90deg, var(--yellow),  rgba(210,153,34,0.4)); }
  .fill-red     { background: linear-gradient(90deg, var(--red),     rgba(248,81,73,0.4)); }
  .fill-pink    { background: linear-gradient(90deg, var(--pink),    rgba(247,120,186,0.4)); }

  /* ── Sparkline ────────────────────────────────────────── */
  .spark { width: 100%; height: 50px; margin: 4px 0; display: block; }
  .spark-labels {
    display: flex;
    justify-content: space-between;
    font-size: 7px;
    color: var(--text-dim);
    margin-top: 1px;
  }
  .section-divider {
    border: none;
    border-top: 1px solid var(--border);
    margin: 6px 0;
  }
  .section-label {
    font-size: 8px;
    text-transform: uppercase;
    color: var(--text-dim);
    letter-spacing: 0.4px;
    margin-bottom: 3px;
  }

  /* ── KV pairs ─────────────────────────────────────────── */
  .kv { display: flex; align-items: baseline; gap: 6px; padding: 2px 0; font-size: 11px; }
  .kv .k { color: var(--text-dim); min-width: 55px; font-size: 9px; flex-shrink: 0; }
  .kv .v { color: var(--text); }
  .kv .v.cyan { color: var(--cyan); }
  .kv .v.green { color: var(--green); }
  .kv .v.yellow { color: var(--yellow); }
  .kv .v.dim { color: var(--text-dim); }
  .check { color: var(--green); }

  /* ── Rage meter ───────────────────────────────────────── */
  .rage-grid {
    display: grid;
    grid-template-columns: 150px minmax(0,1fr) minmax(0,0.7fr) minmax(0,0.5fr) minmax(0,1.5fr);
    gap: 8px;
    align-items: start;
  }
  .rage-hero {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    text-align: center;
    gap: 8px;
  }
  .rage-level {
    font-size: 32px;
    font-weight: 900;
    letter-spacing: 3px;
    line-height: 1;
  }
  .rage-rate { font-size: 9px; color: var(--text-dim); text-transform: uppercase; letter-spacing: 0.5px; }
  .rage-shame {
    max-height: 220px;
    overflow-y: auto;
  }
  .insult-card {
    font-size: 9px;
    padding: 4px 6px;
    margin-top: 4px;
    background: var(--bg-inset);
    border-radius: 3px;
    border-left: 3px solid var(--red);
  }
  .insult-text { color: var(--text); }
  .insult-meta { color: var(--text-dim); font-size: 8px; margin-top: 2px; }
  .feeling { font-size: 10px; color: var(--text); padding: 4px 0; }
  .feeling .e { font-size: 14px; margin-right: 6px; }
  .reaction {
    display: inline-block;
    margin-right: 6px;
    margin-bottom: 4px;
    padding: 2px 6px;
    background: rgba(247, 120, 186, 0.08);
    color: var(--pink);
    font-size: 9px;
    border-radius: 3px;
    border: 1px solid rgba(247, 120, 186, 0.2);
  }
  .reaction .n { color: var(--text-bright); font-weight: 700; }

  /* ── Plugin grid ──────────────────────────────────────── */
  .plugin-grid {
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    gap: 4px;
  }
  .plug {
    padding: 5px 7px;
    background: var(--bg-inset);
    border: 1px solid var(--border);
    border-left: 2px solid var(--magenta);
    border-radius: 3px;
    cursor: pointer;
    overflow: hidden;
  }
  .plug:hover { border-color: var(--magenta); background: var(--bg-hover); }
  .plug .nm {
    color: var(--text-bright);
    font-weight: 600;
    font-size: 10px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .plug .mp {
    color: var(--text-dim);
    font-size: 8px;
    text-transform: uppercase;
    letter-spacing: 0.06em;
  }

  /* ── Tables ───────────────────────────────────────────── */
  table { width: 100%; border-collapse: collapse; font-size: 10px; }
  th {
    text-align: left;
    color: var(--text-dim);
    font-weight: 500;
    padding: 3px 5px;
    border-bottom: 1px solid var(--border);
    font-size: 9px;
    text-transform: uppercase;
    letter-spacing: 0.4px;
  }
  td {
    padding: 3px 5px;
    border-bottom: 1px solid rgba(80, 60, 140, 0.08);
    vertical-align: top;
  }
  tr:last-child td { border-bottom: none; }
  td .badge {
    display: inline-block;
    padding: 1px 5px;
    border-radius: 8px;
    font-size: 8px;
    font-weight: 600;
  }
  .b-green { background: rgba(63, 185, 80, 0.12); color: var(--green); border: 1px solid rgba(63, 185, 80, 0.2); }
  .b-red { background: rgba(248, 81, 73, 0.12); color: var(--red); border: 1px solid rgba(248, 81, 73, 0.2); }
  .b-yellow { background: rgba(210, 153, 34, 0.12); color: var(--yellow); border: 1px solid rgba(210, 153, 34, 0.2); }

  /* ── Activity log ─────────────────────────────────────── */
  .log-entry {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 1px 0;
    font-size: 10px;
    border-bottom: 1px solid rgba(255,255,255,0.03);
  }
  .log-time { color: var(--text-dim); font-size: 9px; min-width: 40px; text-align: right; }
  .log-machine { font-weight: 600; font-size: 9px; min-width: 70px; color: var(--cyan); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .log-action { font-size: 9px; font-weight: 600; min-width: 50px; }
  .log-action.git { color: var(--green); }
  .log-action.sync { color: var(--cyan); }
  .log-action.live { color: var(--magenta); }
  .log-action.session { color: var(--yellow); }
  .log-action.harvest { color: var(--pink); }
  .log-detail { color: var(--text-dim); font-size: 9px; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .empty { color: var(--text-dim); font-style: italic; padding: 12px 0; text-align: center; font-size: 10px; }

  /* ── Active session preview ───────────────────────────── */
  .session-card {
    padding: 6px 8px;
    background: var(--bg-inset);
    border: 1px solid var(--border);
    border-radius: 3px;
    margin-bottom: 4px;
    border-left: 2px solid var(--magenta);
  }
  .session-card:last-child { margin-bottom: 0; }
  .session-card .sh {
    display: flex;
    justify-content: space-between;
    margin-bottom: 3px;
  }
  .session-card .proj { color: var(--magenta); font-weight: 700; font-size: 10px; }
  .session-card .ago { color: var(--text-dim); font-size: 9px; }
  .session-card .msg-h, .session-card .msg-a {
    font-size: 9px;
    line-height: 1.35;
    margin: 2px 0;
    overflow: hidden;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
  }
  .session-card .msg-h { color: var(--cyan); }
  .session-card .msg-h::before { content: '› '; color: var(--cyan); }
  .session-card .msg-a { color: var(--text-dim); }
  .session-card .msg-a::before { content: '‹ '; color: var(--text-dim); }
</style>
</head>
<body>
  <div class="topbar">
    <div class="topbar-left">
      <span><span id="logo-mark" class="logo-mark"></span><span class="logo">VantaBrain</span><span class="version" id="version">v0.2.4</span></span>
      <span class="navlink active">Live HUD</span>
    </div>
    <div class="topbar-center">
      <button class="btn btn-auto" id="btn-auto">✳ Auto Sync</button>
      <button class="btn" id="btn-scan">Scan</button>
      <button class="btn" id="btn-dashboard">▶ Dashboard</button>
    </div>
    <div class="topbar-right">
      <div class="machines-badge"><span class="num" id="badge-machines">0</span> machines</div>
      <div class="machines-badge"><span class="num" id="badge-live" style="color:var(--green)">0</span> live</div>
      <div class="machines-badge"><span class="num" id="badge-cost" style="color:var(--yellow)">$0</span></div>
    </div>
  </div>

  <div class="grid">
    <div class="row row-1">
      <div class="panel"><div class="panel-title"><span class="label">Stats</span><span class="right" id="stats-right">—</span></div><div class="panel-body" id="p-stats"></div></div>
      <div class="panel"><div class="panel-title"><span class="label">Machines</span><span class="right" id="machines-right">—</span></div><div class="panel-body" id="p-machines"></div></div>
      <div class="panel"><div class="panel-title"><span class="label">✦ Brain</span><span class="right" id="brain-right">—</span></div><div class="panel-body" id="p-brain"></div></div>
      <div class="panel"><div class="panel-title"><span class="label">Token Usage</span><span class="right" id="tokens-right">—</span></div><div class="panel-body" id="p-tokens"></div></div>
      <div class="panel"><div class="panel-title"><span class="label">Activity</span><span class="right" id="activity-right">—</span></div><div class="panel-body" id="p-activity"></div></div>
      <div class="panel"><div class="panel-title"><span class="label">Daemon &amp; Git</span><span class="right" id="daemon-right">—</span></div><div class="panel-body" id="p-daemon"></div></div>
    </div>

    <div class="row row-2">
      <div class="panel rage"><div class="panel-title"><span class="label">🤬 Rage Meter</span><span class="right" id="rage-right">—</span></div><div class="panel-body" id="p-rage"></div></div>
    </div>

    <div class="row row-3">
      <div class="panel"><div class="panel-title"><span class="label">Fleet</span><span class="right" id="fleet-right">—</span></div><div class="panel-body" id="p-fleet"></div></div>
      <div class="panel"><div class="panel-title"><span class="label">Sessions</span><span class="right" id="sessions-right">—</span></div><div class="panel-body" id="p-sessions"></div></div>
      <div class="panel"><div class="panel-title"><span class="label">Recent Activity</span><span class="right" id="recent-right">—</span></div><div class="panel-body" id="p-recent"></div></div>
      <div class="panel"><div class="panel-title"><span class="label">Plugins</span><span class="right" id="plugins-right">—</span></div><div class="panel-body" id="p-plugins"></div></div>
    </div>
  </div>

<script>
  const vscode = acquireVsCodeApi();
  vscode.postMessage({ type: 'ready' });

  document.getElementById('btn-dashboard').addEventListener('click', function () { vscode.postMessage({ type: 'openDashboard' }); });
  document.getElementById('btn-auto').addEventListener('click', function () { vscode.postMessage({ type: 'autoSync' }); });
  document.getElementById('btn-scan').addEventListener('click', function () { vscode.postMessage({ type: 'scanFleet' }); });

  // ── Safe DOM helpers ─────────────────────────────────────
  function el(tag, opts, children) {
    var n = document.createElement(tag);
    if (opts) {
      if (opts.cls) { n.className = opts.cls; }
      if (opts.text != null) { n.textContent = String(opts.text); }
      if (opts.title) { n.title = String(opts.title); }
      if (opts.style) { for (var k in opts.style) { n.style[k] = opts.style[k]; } }
      if (opts.data) { for (var d in opts.data) { n.dataset[d] = String(opts.data[d]); } }
      if (opts.onClick) { n.addEventListener('click', opts.onClick); }
    }
    if (children) {
      for (var i = 0; i < children.length; i++) {
        var c = children[i];
        if (c == null) { continue; }
        if (typeof c === 'string' || typeof c === 'number') {
          n.appendChild(document.createTextNode(String(c)));
        } else {
          n.appendChild(c);
        }
      }
    }
    return n;
  }
  function clear(n) { while (n.firstChild) { n.removeChild(n.firstChild); } }
  function setText(id, txt) { var n = document.getElementById(id); if (n) { n.textContent = String(txt); } }

  function fmtCost(n) {
    if (!n) { return '$0'; }
    if (n >= 1000) { return '$' + (n / 1000).toFixed(1) + 'k'; }
    return '$' + Number(n).toFixed(2);
  }
  function fmtNum(n) {
    if (n == null || isNaN(n)) { return '0'; }
    if (n >= 1000000) { return (n / 1000000).toFixed(1) + 'M'; }
    if (n >= 1000) { return (n / 1000).toFixed(1) + 'k'; }
    return String(Math.round(n));
  }
  function timeAgo(iso) {
    if (!iso) { return ''; }
    var diff = Date.now() - new Date(iso).getTime();
    var m = Math.floor(diff / 60000);
    if (m < 1) { return 'now'; }
    if (m < 60) { return m + 'm'; }
    var h = Math.floor(m / 60);
    if (h < 24) { return h + 'h'; }
    return Math.floor(h / 24) + 'd';
  }
  function formatDate(iso) {
    if (!iso) { return ''; }
    var d = new Date(iso);
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) + ' ' + d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false });
  }

  // ── Cell builders ────────────────────────────────────────
  function statCell(value, label, color) {
    var sv = el('div', { cls: 'sv', text: value });
    if (color) { sv.style.color = color; }
    return el('div', { cls: 'stat-cell' }, [
      sv,
      el('div', { cls: 'sl', text: label }),
    ]);
  }
  function statsRow(cells) {
    return el('div', { cls: 'stats-row' }, cells);
  }
  function hbar(label, pct, val, fillCls) {
    var fill = el('div', { cls: 'fill ' + fillCls, style: { width: Math.max(2, Math.min(100, pct)) + '%' } });
    return el('div', { cls: 'hbar' }, [
      el('span', { cls: 'lbl', text: label }),
      el('div', { cls: 'track' }, [fill]),
      el('span', { cls: 'val', text: val }),
    ]);
  }
  function kv(k, v, vCls) {
    return el('div', { cls: 'kv' }, [
      el('span', { cls: 'k', text: k }),
      el('span', { cls: 'v ' + (vCls || ''), text: v }),
    ]);
  }
  function divider() {
    var hr = document.createElement('hr');
    hr.className = 'section-divider';
    return hr;
  }
  function sectionLabel(text) {
    return el('div', { cls: 'section-label', text: text });
  }
  function makeSparkline(perDay) {
    if (!perDay || perDay.length < 2) { return null; }
    var counts = perDay.map(function (d) { return d.count; });
    var maxCount = Math.max.apply(null, counts.concat([1]));
    var w = 280;
    var hh = 50;
    var pad = 2;
    var step = (w - pad * 2) / (counts.length - 1);
    var pts = counts.map(function (c, i) {
      var x = pad + i * step;
      var y = hh - pad - ((c / maxCount) * (hh - pad * 2));
      return x.toFixed(1) + ',' + y.toFixed(1);
    });
    var polyline = pts.join(' ');
    var firstX = pad.toFixed(1);
    var lastX = (pad + (counts.length - 1) * step).toFixed(1);
    var polygon = firstX + ',' + hh + ' ' + polyline + ' ' + lastX + ',' + hh;

    var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'spark');
    svg.setAttribute('viewBox', '0 0 ' + w + ' ' + hh);
    svg.setAttribute('preserveAspectRatio', 'none');
    var poly = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
    poly.setAttribute('points', polygon);
    poly.setAttribute('fill', 'rgba(94,228,255,0.1)');
    var line = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
    line.setAttribute('points', polyline);
    line.setAttribute('fill', 'none');
    line.setAttribute('stroke', '#5ee4ff');
    line.setAttribute('stroke-width', '1.5');
    line.setAttribute('stroke-linejoin', 'round');
    line.setAttribute('stroke-linecap', 'round');
    svg.appendChild(poly);
    svg.appendChild(line);

    var labels = el('div', { cls: 'spark-labels' }, [
      el('span', { text: perDay[0].date || '' }),
      el('span', { text: 'peak: ' + maxCount + '/day' }),
      el('span', { text: perDay[perDay.length - 1].date || '' }),
    ]);
    return [svg, labels];
  }

  // ── STATS panel ──────────────────────────────────────────
  function renderStats(stats) {
    var root = document.getElementById('p-stats');
    clear(root);
    if (!stats) { root.appendChild(el('div', { cls: 'empty', text: 'no stats' })); return; }

    var totalInput = 0, totalOutput = 0, totalCacheRead = 0, totalCacheWrite = 0;
    var byModel = stats.tokensByModel || {};
    for (var k in byModel) {
      var m = byModel[k] || {};
      totalInput      += (m.inputTokens || 0);
      totalOutput     += (m.outputTokens || 0);
      totalCacheRead  += (m.cacheReadTokens || 0);
      totalCacheWrite += (m.cacheWriteTokens || 0);
    }
    var cacheSavings = totalCacheRead > 0 ? (totalCacheRead / 1000000) * 2.70 : 0;

    root.appendChild(statsRow([
      statCell(fmtNum(stats.totalSessions || 0), 'Sessions'),
      statCell(fmtCost(stats.totalEstimatedCost || 0), 'Est. Cost', '#d29922'),
    ]));
    root.appendChild(el('div', { cls: 'stat-cell', style: { marginTop: '3px' } }, [
      (function () { var d = el('div', { cls: 'sv', text: fmtNum(stats.totalProjects || 0) }); d.style.color = '#3fb950'; return d; })(),
      el('div', { cls: 'sl', text: 'Projects' }),
    ]));
    root.appendChild(statsRow([
      statCell(fmtNum(totalInput), 'Input', '#5ee4ff'),
      statCell(fmtNum(totalOutput), 'Output', '#bc8cff'),
    ]));
    root.appendChild(statsRow([
      statCell(fmtNum(totalCacheRead), 'Cache Read', '#3fb950'),
      statCell(fmtNum(totalCacheWrite), 'Cache Write', '#d29922'),
    ]));
    if (cacheSavings > 0) {
      var sav = el('div', { cls: 'savings' });
      var b = el('b', { text: '↓' + fmtCost(cacheSavings) + ' saved' });
      sav.appendChild(b);
      sav.appendChild(document.createTextNode(' — Anthropic caches your context server-side. This is what you didn\\'t pay.'));
      root.appendChild(sav);
    }
    setText('stats-right', (stats.analyzedSessions || 0) + ' analyzed');
  }

  // ── MACHINES panel ───────────────────────────────────────
  function renderMachines(machines, stats) {
    var root = document.getElementById('p-machines');
    clear(root);
    if (!machines || !machines.length) { root.appendChild(el('div', { cls: 'empty', text: 'no machines' })); return; }

    var machineStats = {};
    if (stats && stats.machines) {
      for (var i = 0; i < stats.machines.length; i++) {
        machineStats[stats.machines[i].name] = stats.machines[i].sessions || 0;
      }
    }
    var totalSess = 0;
    for (var k in machineStats) { totalSess += machineStats[k]; }
    if (totalSess === 0) { totalSess = 1; }

    for (var mi = 0; mi < machines.length; mi++) {
      var m = machines[mi];
      var name = (m.id || m.hostname || '').replace('.local', '');
      var sessions = machineStats[m.id] || machineStats[m.hostname] || machineStats[name] || 0;
      var pct = Math.max(2, (sessions / totalSess) * 100);
      var os = m.os || m.platform || '';
      var arch = m.arch || '';
      var lastSeen = m.last_seen ? timeAgo(m.last_seen) : '?';

      root.appendChild(el('div', { cls: 'machine' }, [
        el('div', { cls: 'head' }, [
          el('span', null, [el('span', { cls: 'dot' }), el('span', { cls: 'name', text: name })]),
          el('span', { cls: 'sess' }, [
            document.createTextNode(sessions + ' '),
            el('span', { cls: 'dim', text: 'sessions' }),
          ]),
        ]),
        el('div', { cls: 'meta' }, [
          el('span', { text: os + ' ' + arch }),
          el('span', { text: lastSeen + ' ago' }),
          m.cpus ? el('span', { text: m.cpus + 'c' }) : null,
          m.total_mem ? el('span', { text: m.total_mem }) : null,
        ]),
        el('div', { cls: 'bar' }, [el('div', { cls: 'fill fill-cyan', style: { width: pct + '%' } })]),
      ]));
    }
    setText('machines-right', machines.length + ' connected');
  }

  // ── BRAIN panel ──────────────────────────────────────────
  function renderBrain(brain) {
    var root = document.getElementById('p-brain');
    clear(root);
    if (!brain) { root.appendChild(el('div', { cls: 'empty', text: 'unavailable' })); return; }

    var v = brain.vault || {};
    var k = brain.kernel || {};
    var ll = brain.learningLoop || {};
    var active = brain.activeSessions || [];

    var totalNotes = 0;
    var keys = Object.keys(v);
    var maxV = 1;
    for (var i = 0; i < keys.length; i++) {
      totalNotes += v[keys[i]];
      if (v[keys[i]] > maxV) { maxV = v[keys[i]]; }
    }
    var colors = ['fill-cyan', 'fill-magenta', 'fill-green', 'fill-yellow', 'fill-pink'];
    for (var ki = 0; ki < keys.length; ki++) {
      var key = keys[ki];
      var count = v[key];
      var pct = (count / maxV) * 100;
      root.appendChild(hbar(key + '/', pct, count, colors[ki % colors.length]));
    }

    root.appendChild(divider());
    root.appendChild(kv('vault', totalNotes + ' notes', 'cyan'));
    root.appendChild(kv('learnings', (ll.globalLearnings || 0) + '', 'magenta'));
    root.appendChild(kv('patterns', (k.patterns || 0) + '', 'green'));
    root.appendChild(kv('registry', (ll.registrySessions || 0) + '', 'dim'));

    if (active.length > 0) {
      root.appendChild(divider());
      root.appendChild(sectionLabel(active.length + ' active sessions'));
      for (var ai = 0; ai < Math.min(3, active.length); ai++) {
        var s = active[ai];
        root.appendChild(el('div', { cls: 'kv' }, [
          el('span', { cls: 'k', text: s.project || '?' }),
          el('span', { cls: 'v dim', text: timeAgo(s.modified) }),
        ]));
      }
    }
    setText('brain-right', totalNotes + ' notes');
  }

  // ── TOKEN USAGE panel ────────────────────────────────────
  function renderTokens(stats) {
    var root = document.getElementById('p-tokens');
    clear(root);
    if (!stats) { root.appendChild(el('div', { cls: 'empty', text: 'no data' })); return; }

    var byModel = stats.tokensByModel || {};
    var entries = Object.entries(byModel);
    entries.sort(function (a, b) { return (b[1].totalTokens || 0) - (a[1].totalTokens || 0); });

    if (entries.length === 0) {
      root.appendChild(el('div', { cls: 'empty', text: 'no model data' }));
      return;
    }

    var maxTotal = 1;
    for (var i = 0; i < entries.length; i++) {
      var t = entries[i][1].totalTokens || 0;
      if (t > maxTotal) { maxTotal = t; }
    }

    for (var ei = 0; ei < entries.length; ei++) {
      var name = entries[ei][0];
      var data = entries[ei][1];
      var family = name.indexOf('opus') >= 0 ? 'magenta'
                 : name.indexOf('sonnet') >= 0 ? 'cyan'
                 : 'green';
      var shortName = name.replace('claude-', '').replace(/-\\d{4,}.*$/, '');
      var pct = ((data.totalTokens || 0) / maxTotal) * 100;
      root.appendChild(hbar(shortName, pct, fmtNum(data.totalTokens || 0) + ' · ' + fmtCost(data.estimatedCost || 0), 'fill-' + family));
    }

    root.appendChild(divider());
    root.appendChild(sectionLabel('Most active projects'));
    var top = (stats.mostActiveProjects || []).slice(0, 5);
    var maxSess = 1;
    for (var pj = 0; pj < top.length; pj++) { if (top[pj].sessions > maxSess) { maxSess = top[pj].sessions; } }
    for (var tj = 0; tj < top.length; tj++) {
      var p = top[tj];
      root.appendChild(hbar(p.name, (p.sessions / maxSess) * 100, p.sessions + '', 'fill-cyan'));
    }
    setText('tokens-right', entries.length + ' models');
  }

  // ── ACTIVITY panel ───────────────────────────────────────
  function renderActivity(stats) {
    var root = document.getElementById('p-activity');
    clear(root);
    if (!stats) { root.appendChild(el('div', { cls: 'empty', text: 'no data' })); return; }

    var perDay = stats.sessionsOverTime || [];
    var spark = makeSparkline(perDay);
    if (spark) {
      root.appendChild(spark[0]);
      root.appendChild(spark[1]);
    }

    var machines = stats.machines || [];
    if (machines.length > 0) {
      root.appendChild(divider());
      root.appendChild(sectionLabel('By machine'));
      var maxM = machines[0].sessions || 1;
      for (var i = 0; i < machines.length; i++) {
        var mn = machines[i];
        var p = Math.max(1, (mn.sessions / maxM) * 100);
        root.appendChild(hbar(mn.name, p, mn.sessions + '', 'fill-green'));
      }
    }

    if (stats.totalFileSize) {
      var sizeMB = (stats.totalFileSize / 1024 / 1024).toFixed(1);
      root.appendChild(el('div', { cls: 'section-label', style: { marginTop: '6px' }, text: 'Data: ' + sizeMB + ' MB' }));
    }
    setText('activity-right', perDay.length > 0 ? perDay.length + ' days' : '');
  }

  // ── DAEMON & GIT panel ───────────────────────────────────
  function renderDaemon(status) {
    var root = document.getElementById('p-daemon');
    clear(root);
    if (!status) { root.appendChild(el('div', { cls: 'empty', text: 'unavailable' })); return; }

    var d = status.daemon || {};
    var g = status.git || {};
    if (!d.running) {
      root.appendChild(el('div', { cls: 'empty', text: 'daemon not running' }));
    } else {
      root.appendChild(kv('PID', d.pid != null ? d.pid : '—'));
      root.appendChild(kv('Interval', (d.interval || 30) + 's'));
      root.appendChild(kv('Syncs', (d.sync_count || 0) + '', 'cyan'));
      root.appendChild(kv('Last sync', d.last_sync ? formatDate(d.last_sync) : '—', 'dim'));
    }

    root.appendChild(divider());
    root.appendChild(sectionLabel('Git'));
    if (g.branch) { root.appendChild(kv('Branch', g.branch)); }
    if (g.lastCommit) { root.appendChild(kv('Commit', g.lastCommit, 'dim')); }
    if (g.clean) {
      root.appendChild(kv('Status', '✓ clean', 'green'));
    } else {
      root.appendChild(kv('Changed', (g.uncommitted || 0) + ' files', 'yellow'));
      var noisePat = /^(projects|sessions|learnings|errors|references)\\//;
      var interesting = (g.files || []).filter(function (f) { return !noisePat.test(f.file); });
      var statusColors = { modified: 'yellow', added: 'green', deleted: 'red', untracked: 'dim', renamed: 'cyan' };
      for (var i = 0; i < Math.min(8, interesting.length); i++) {
        var f = interesting[i];
        var statColor = statusColors[f.status] || 'dim';
        root.appendChild(el('div', { cls: 'kv', style: { fontSize: '9px' } }, [
          el('span', { cls: 'k', style: { minWidth: '50px', color: 'var(--' + (statColor === 'dim' ? 'text-dim' : statColor) + ')' }, text: f.status }),
          el('span', { cls: 'v dim', text: f.file }),
        ]));
      }
      if (interesting.length > 8) {
        root.appendChild(el('div', { cls: 'section-label', text: '+' + (interesting.length - 8) + ' more' }));
      }
    }
    setText('daemon-right', d.running ? '✓ PID ' + d.pid : '✗ stopped');
  }

  // ── RAGE METER panel ─────────────────────────────────────
  function renderRage(insults) {
    var root = document.getElementById('p-rage');
    clear(root);
    if (!insults) { root.appendChild(el('div', { cls: 'empty', text: 'loading curses…' })); return; }

    var rate = insults.curseRate || 0;
    var level = rate > 10 ? 'UNHINGED' : rate > 5 ? 'HEATED' : rate > 2 ? 'SPICY' : rate > 0 ? 'MILD' : 'SAINTLY';
    var color = rate > 10 ? '#f85149' : rate > 5 ? '#d29922' : rate > 2 ? '#5ee4ff' : '#3fb950';

    var grid = el('div', { cls: 'rage-grid' });

    // Hero column
    var hero = el('div', { cls: 'rage-hero' });
    var heroLevel = el('div', { cls: 'rage-level', text: level });
    heroLevel.style.color = color;
    heroLevel.style.textShadow = '0 0 25px ' + color;
    hero.appendChild(heroLevel);
    hero.appendChild(el('div', { cls: 'rage-rate', text: rate.toFixed(2) + ' curses / msg' }));
    var heroRow = el('div', { cls: 'stats-row', style: { width: '100%' } }, [
      statCell(insults.totalCurses || 0, 'curses', '#f85149'),
      statCell(insults.claudeInsultCount || 0, 'at claude', '#bc8cff'),
    ]);
    hero.appendChild(heroRow);
    grid.appendChild(hero);

    // Bad words column
    var wordsCol = el('div');
    wordsCol.appendChild(sectionLabel('All the bad words'));
    var topWords = (insults.topWords || []).slice(0, 8);
    var maxWord = topWords[0] ? topWords[0].count : 1;
    for (var wi = 0; wi < topWords.length; wi++) {
      var w = topWords[wi];
      wordsCol.appendChild(hbar(w.word, (w.count / maxWord) * 100, w.count + '', 'fill-red'));
    }
    grid.appendChild(wordsCol);

    // Cursed projects column
    var projCol = el('div');
    projCol.appendChild(sectionLabel('Most cursed projects'));
    var topProjs = (insults.topProjects || []).slice(0, 6);
    var maxP = topProjs[0] ? topProjs[0].count : 1;
    for (var pi = 0; pi < topProjs.length; pi++) {
      var pr = topProjs[pi];
      projCol.appendChild(hbar(pr.project, (pr.count / maxP) * 100, pr.count + '', 'fill-yellow'));
    }
    grid.appendChild(projCol);

    // Reactions column
    var reactCol = el('div');
    reactCol.appendChild(sectionLabel('Reactions'));
    var reactions = insults.reactions || [];
    for (var ri = 0; ri < reactions.length; ri++) {
      var r = reactions[ri];
      var tag = el('span', { cls: 'reaction' }, [
        document.createTextNode(r.reaction + ' '),
        el('span', { cls: 'n', text: r.count + 'x' }),
      ]);
      reactCol.appendChild(tag);
    }
    if ((insults.feelings || []).length > 0) {
      reactCol.appendChild(divider());
      var feelings = insults.feelings.slice(0, 1);
      for (var fi = 0; fi < feelings.length; fi++) {
        var f = feelings[fi];
        reactCol.appendChild(el('div', { cls: 'feeling' }, [
          el('span', { cls: 'e', text: f.emoji }),
          document.createTextNode(f.text),
        ]));
      }
    }
    grid.appendChild(reactCol);

    // Hall of shame column
    var shameCol = el('div', { cls: 'rage-shame' });
    shameCol.appendChild(sectionLabel('Hall of shame'));
    var shame = (insults.hallOfShame || []).slice(0, 6);
    for (var si = 0; si < shame.length; si++) {
      var ins = shame[si];
      shameCol.appendChild(el('div', { cls: 'insult-card' }, [
        el('div', { cls: 'insult-text', text: ins.text || '' }),
        el('div', { cls: 'insult-meta', text: (ins.project || '?') + ' · ' + (ins.date || '') }),
      ]));
    }
    grid.appendChild(shameCol);

    root.appendChild(grid);
    setText('rage-right', level + ' · ' + rate.toFixed(2) + '/msg');
  }

  // ── FLEET panel ──────────────────────────────────────────
  function renderFleet(status) {
    var root = document.getElementById('p-fleet');
    clear(root);
    var fleet = status && status.fleet ? status.fleet : null;
    if (!fleet) { root.appendChild(el('div', { cls: 'empty', text: 'no fleet' })); return; }

    var local = fleet.local || [];
    var enrolled = local.filter(function (p) { return p.has_claude_md; });
    var unenrolled = local.filter(function (p) { return !p.has_claude_md; });
    var stale = enrolled.filter(function (p) { return p.claude_md_current === false; });

    var table = el('table');
    var thead = el('thead', null, [
      el('tr', null, [
        el('th', { text: 'Project' }),
        el('th', { text: 'State' }),
        el('th', { text: 'Git' }),
      ]),
    ]);
    table.appendChild(thead);
    var tbody = el('tbody');
    var rows = local.slice(0, 30);
    for (var i = 0; i < rows.length; i++) {
      var p = rows[i];
      var stateBadge;
      if (!p.has_claude_md) {
        stateBadge = el('span', { cls: 'badge b-yellow', text: 'unenrolled' });
      } else if (p.claude_md_current === false) {
        stateBadge = el('span', { cls: 'badge b-yellow', text: 'stale' });
      } else {
        stateBadge = el('span', { cls: 'badge b-green', text: 'enrolled' });
      }
      tbody.appendChild(el('tr', null, [
        el('td', { text: p.name }),
        el('td', null, [stateBadge]),
        el('td', { text: p.is_git ? (p.has_hook ? 'hook' : 'git') : '—' }),
      ]));
    }
    table.appendChild(tbody);
    root.appendChild(table);
    setText('fleet-right', enrolled.length + '/' + local.length + (stale.length ? ' · ' + stale.length + ' stale' : ''));
  }

  // ── SESSIONS panel ───────────────────────────────────────
  function renderSessions(brain) {
    var root = document.getElementById('p-sessions');
    clear(root);
    var active = (brain && brain.activeSessions) || [];
    if (active.length === 0) {
      root.appendChild(el('div', { cls: 'empty', text: 'no active sessions' }));
      setText('sessions-right', '0 live');
      return;
    }
    for (var i = 0; i < active.length; i++) {
      var s = active[i];
      var card = el('div', { cls: 'session-card' });
      card.appendChild(el('div', { cls: 'sh' }, [
        el('span', { cls: 'proj', text: s.project || '?' }),
        el('span', { cls: 'ago', text: timeAgo(s.modified) }),
      ]));
      if (s.lastHuman) { card.appendChild(el('div', { cls: 'msg-h', text: s.lastHuman })); }
      if (s.lastAssistant) { card.appendChild(el('div', { cls: 'msg-a', text: s.lastAssistant })); }
      root.appendChild(card);
    }
    setText('sessions-right', active.length + ' live');
  }

  // ── RECENT ACTIVITY panel ────────────────────────────────
  function renderRecent(activity) {
    var root = document.getElementById('p-recent');
    clear(root);
    if (!activity || !activity.length) {
      root.appendChild(el('div', { cls: 'empty', text: 'no recent activity' }));
      setText('recent-right', '');
      return;
    }
    for (var i = 0; i < Math.min(20, activity.length); i++) {
      var a = activity[i];
      var typeCls = 'log-action ' + (a.type || '');
      root.appendChild(el('div', { cls: 'log-entry' }, [
        el('div', { cls: 'log-time', text: timeAgo(a.time) }),
        el('div', { cls: 'log-machine', text: a.machine || '?' }),
        el('div', { cls: typeCls, text: a.type || a.action || '?' }),
        el('div', { cls: 'log-detail', text: a.detail || a.action || '' }),
      ]));
    }
    setText('recent-right', activity.length + ' entries');
  }

  // ── PLUGINS panel ────────────────────────────────────────
  function renderPlugins(plugins) {
    var root = document.getElementById('p-plugins');
    clear(root);
    if (!plugins || !plugins.catalog) {
      root.appendChild(el('div', { cls: 'empty', text: 'no plugins' }));
      return;
    }
    var enabled = plugins.catalog.filter(function (p) { return p.enabled; });
    if (enabled.length === 0) {
      root.appendChild(el('div', { cls: 'empty', text: 'no enabled plugins' }));
      setText('plugins-right', '0 enabled');
      return;
    }
    var grid = el('div', { cls: 'plugin-grid' });
    for (var i = 0; i < enabled.length; i++) {
      (function (p) {
        grid.appendChild(el('div', {
          cls: 'plug',
          title: 'click to disable',
          onClick: function () { vscode.postMessage({ type: 'togglePlugin', plugin: p.id, enabled: false }); },
        }, [
          el('div', { cls: 'nm', text: p.name }),
          el('div', { cls: 'mp', text: p.marketplace }),
        ]));
      })(enabled[i]);
    }
    root.appendChild(grid);
    setText('plugins-right', enabled.length + ' enabled · ' + (plugins.stats ? plugins.stats.totalInMarketplaces : '?') + ' available');
  }

  // ── Top bar updater ──────────────────────────────────────
  function renderTopbar(s) {
    var live = (s.brain.activeSessions || []).length;
    var mark = document.getElementById('logo-mark');
    if (live > 0) { mark.classList.add('live'); }
    else { mark.classList.remove('live'); }
    setText('badge-machines', s.machines.length);
    setText('badge-live', live);
    setText('badge-cost', fmtCost((s.stats && s.stats.totalEstimatedCost) || 0));
  }

  // ── Master render ────────────────────────────────────────
  function renderState(s) {
    renderTopbar(s);
    renderStats(s.stats);
    renderMachines(s.machines, s.stats);
    renderBrain(s.brain);
    renderTokens(s.stats);
    renderActivity(s.stats);
    renderDaemon(s.status);
    renderRage(s.insults);
    renderFleet(s.status);
    renderSessions(s.brain);
    renderRecent(s.activity);
    renderPlugins(s.plugins);
  }

  window.addEventListener('message', function (e) {
    var msg = e.data;
    if (msg.type === 'error') { console.error(msg.message); return; }
    if (msg.type === 'state') { renderState(msg.payload); }
  });
</script>
</body>
</html>`;
}
