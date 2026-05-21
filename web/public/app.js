// VantaBrain Dashboard v4 — btop-inspired grid layout
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => document.querySelectorAll(sel);

let state = {};
let localMachine = '';
let selectedProject = null;
let sessionPage = 0;
const SESSION_PAGE_SIZE = 10;
let sessionSort = 'date';
let sessionSortDir = 'desc';
let sessionFilter = 'all';
let fleetShowNoise = false;
let fleetPage = 0;
const FLEET_PAGE_SIZE = 10;
let fleetCollapsed = false;
let fleetPopped = false;
let remoteShowOnline = true; // default to online only
let ragePopped = false;
let dashLayout = localStorage.getItem('vb-layout') || 'grid'; // grid, dense, focus, wide
let hiddenPanels = new Set(JSON.parse(localStorage.getItem('vb-hidden') || '[]'));
let logStreamOpen = false;
let logStreamInterval = null;
let chatStreamOpen = false;
let chatStreamInterval = null;
// Overlay states: 'hidden' | 'preview' | 'full'
let overlayState = { chat: 'hidden', log: 'hidden' };
let overlayChatData = [];
let overlayLogData = [];

// ── Helpers ──────────────────────────────────────────────────────────────

function escHtml(s) {
  return (s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function esc(s) {
  return (s || '').replace(/'/g, "\\'").replace(/"/g, '&quot;');
}

function formatNumber(n) {
  if (n == null) return '0';
  if (n >= 1e9) return (n / 1e9).toFixed(1) + 'B';
  if (n >= 1e6) return (n / 1e6).toFixed(1) + 'M';
  if (n >= 1e3) return (n / 1e3).toFixed(1) + 'K';
  return n.toLocaleString();
}

function formatCost(n) {
  if (n == null) return '$0.00';
  return '$' + Number(n).toFixed(2);
}

function formatDate(iso) {
  if (!iso) return '\u2014';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '\u2014';
  const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  const now = new Date();
  const yearStr = d.getFullYear() !== now.getFullYear() ? ` ${d.getFullYear()}` : '';
  let hr = d.getHours();
  const ampm = hr >= 12 ? 'pm' : 'am';
  hr = hr % 12 || 12;
  return `${months[d.getMonth()]} ${d.getDate()}${yearStr} ${hr}:${d.getMinutes().toString().padStart(2, '0')}${ampm}`;
}

function formatDateWithAgo(iso) {
  if (!iso) return '\u2014';
  return `${formatDate(iso)} (${timeAgo(iso)})`;
}

function timeAgo(iso) {
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'now';
  if (mins < 60) return mins + 'm';
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return hrs + 'h';
  return Math.floor(hrs / 24) + 'd';
}

function timeDiff(start, end) {
  const ms = new Date(end).getTime() - new Date(start).getTime();
  if (ms < 0) return '\u2014';
  const mins = Math.floor(ms / 60000);
  if (mins < 60) return mins + 'm';
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return hrs + 'h ' + (mins % 60) + 'm';
  return Math.floor(hrs / 24) + 'd ' + (hrs % 24) + 'h';
}

function getModelFamily(model) {
  if (!model) return 'unknown';
  const m = model.toLowerCase();
  if (m.includes('opus')) return 'opus';
  if (m.includes('sonnet')) return 'sonnet';
  if (m.includes('haiku')) return 'haiku';
  return 'unknown';
}

// Set window.VB_WORK_KEYWORDS = ['proj-prefix', ...] before this script loads
// to badge matching project names as "work" in the dashboard. Default: empty.
const WORK_KEYWORDS = Array.isArray(window.VB_WORK_KEYWORDS) ? window.VB_WORK_KEYWORDS : [];
function isWorkProject(name) {
  if (!name || WORK_KEYWORDS.length === 0) return false;
  const lower = name.toLowerCase();
  return WORK_KEYWORDS.some(kw => lower.includes(kw));
}

function projectBadge(name) {
  return isWorkProject(name)
    ? '<span class="model-badge" style="background:rgba(210,153,34,0.15);color:var(--yellow);border:1px solid rgba(210,153,34,0.2)">work</span>'
    : '';
}

const NOISE_PROJECTS = new Set(['.fzf', '.oh-my-zsh', 'fast-syntax-highlighting', 'zsh-autosuggestions',
  'zsh-completions', 'zsh-history-substring-search', 'zsh-syntax-highlighting', 'powerlevel10k']);

function isNoiseProject(p) {
  if (NOISE_PROJECTS.has(p.name)) return true;
  if (p.path && /\.oh-my-zsh\/custom\/(plugins|themes)\//.test(p.path)) return true;
  return false;
}

function extractOrgRepo(remote) {
  if (!remote) return '';
  const m = remote.match(/github\.com[:/]([^/]+)\/([^/.]+)/);
  if (m) return `${m[1]}/${m[2]}`;
  return '';
}

function stripMarkdownHtml(s) {
  if (!s) return '';
  return s.replace(/<[^>]+>/g, '').replace(/!\[.*?\]\(.*?\)/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[#*_~`]/g, '').replace(/\s+/g, ' ').trim();
}

// ── Sync Freshness ───────────────────────────────────────────────────────

function syncBadge(isoDate, thresholdMins = 10) {
  if (!isoDate) return '<span class="sync-badge error">\u2717 never</span>';
  const age = (Date.now() - new Date(isoDate).getTime()) / 60000;
  if (age < thresholdMins) return `<span class="sync-badge ok">\u2713 ${timeAgo(isoDate)}</span>`;
  if (age < thresholdMins * 6) return `<span class="sync-badge stale">\u25CB ${timeAgo(isoDate)}</span>`;
  return `<span class="sync-badge error">\u2717 ${timeAgo(isoDate)}</span>`;
}

// ── Layout Switcher ──────────────────────────────────────────────────────

// Layout presets: each defines which panels go in which row
const LAYOUTS = {
  grid: {
    label: '\u2593\u2593', title: 'Grid — 3+3+3+1',
    rows: { stats:1, machines:1, brain:1, models:2, activity:2, daemon:2, insults:3, fleet:4, sessions:4, remote:4, vault:5 },
  },
  dense: {
    label: '\u2591\u2591', title: 'Dense — 6 tiles + tables',
    rows: { stats:1, machines:1, brain:1, models:1, activity:1, daemon:1, insults:2, fleet:3, sessions:3, remote:4, vault:4 },
  },
  focus: {
    label: '\u2588\u2591', title: 'Focus — stats top, data below',
    rows: { stats:1, machines:1, brain:1, daemon:1, models:2, activity:2, insults:3, fleet:4, sessions:5, remote:5, vault:5 },
  },
  wide: {
    label: '\u2501\u2501', title: 'Wide — everything in 2 rows',
    rows: { stats:1, machines:1, brain:1, models:1, activity:1, daemon:1, insults:2, fleet:3, sessions:3, remote:3, vault:3 },
  },
};

function setLayout(layout) {
  dashLayout = layout;
  localStorage.setItem('vb-layout', layout);
  loadDashboard();
}

function renderLayoutPicker() {
  const el = document.getElementById('layout-picker');
  if (!el) return;
  el.innerHTML = Object.entries(LAYOUTS).map(([key, v]) => {
    const active = dashLayout === key ? 'btn-primary' : '';
    return `<button class="btn btn-sm ${active}" onclick="setLayout('${key}')" title="${v.title}" style="font-size:10px;padding:2px 6px;letter-spacing:1px">${v.label}</button>`;
  }).join('');
}

// ── Panel Hide/Show ──────────────────────────────────────────────────────

function togglePanel(id) {
  if (hiddenPanels.has(id)) hiddenPanels.delete(id);
  else hiddenPanels.add(id);
  localStorage.setItem('vb-hidden', JSON.stringify([...hiddenPanels]));
  loadDashboard();
}

function renderHiddenBar() {
  if (hiddenPanels.size === 0) return '';
  const btns = [...hiddenPanels].map(id =>
    `<button class="btn btn-sm" onclick="togglePanel('${id}')" style="font-size:9px">${id} \u25B6</button>`
  ).join(' ');
  return `<div style="display:flex;gap:4px;align-items:center;padding:2px 6px;font-size:9px;color:var(--text-dim)">Hidden: ${btns}</div>`;
}

// ── Panel Builder ────────────────────────────────────────────────────────

function panel(title, rightLabel, bodyHtml) {
  return `<div class="panel-title"><span class="title-label">${title}</span><span class="title-right">${rightLabel || ''}</span></div><div class="panel-body">${bodyHtml}</div>`;
}

function panelWithHide(id, html) {
  // Inject hide button into the panel-title
  return html.replace(
    '</span></div><div class="panel-body">',
    `</span> <button class="btn btn-sm panel-hide-btn" onclick="event.stopPropagation();togglePanel('${id}')" title="Hide panel">\u2715</button></div><div class="panel-body">`
  );
}

// ── Top Bar Badges ───────────────────────────────────────────────────────

function renderMachinesBadge(machines) {
  const el = $('#machines-badge');
  if (!el) return;
  const count = machines.length;
  const names = machines.map(m => m.name || m.id || m.hostname).join(', ');
  el.innerHTML = count > 0
    ? `<span class="badge badge-green" title="${escHtml(names)}" style="font-size:9px;padding:1px 6px">${count} machine${count !== 1 ? 's' : ''}</span>`
    : '';
}

function renderDaemonBadge(daemon, mode) {
  const badge = $('#daemon-badge');
  if (mode) {
    badge.innerHTML = `<span class="badge badge-green" onclick="toggleMode()" style="cursor:pointer" title="Click to deactivate"><span class="live-dot"></span>VantaBrain ON</span>`;
  } else if (daemon.running) {
    badge.innerHTML = `<span class="badge badge-yellow" onclick="toggleMode()" style="cursor:pointer">\u25CB DAEMON</span>`;
  } else {
    badge.innerHTML = `<span class="badge badge-red" onclick="toggleMode()" style="cursor:pointer">\u25CB OFF</span>`;
  }
}

async function toggleMode() {
  const res = await fetch('api/mode');
  const data = await res.json();
  const endpoint = !data.mode ? '/api/mode/on' : '/api/mode/off';
  const r = await fetch(endpoint, { method: 'POST' });
  const result = await r.json();
  if (result.ok) loadDashboard();
}

// ── Overlay System (Chat + Log) ────────────────────────────────────────

function toggleOverlay(which) {
  const cur = overlayState[which];
  if (cur === 'hidden') {
    overlayState[which] = 'preview';
  } else if (cur === 'preview') {
    overlayState[which] = 'hidden';
  } else if (cur === 'full') {
    overlayState[which] = 'hidden';
  }
  renderOverlays();
  // Start/stop intervals
  if (which === 'chat') {
    if (overlayState.chat !== 'hidden') {
      loadChatOverlay();
      if (!chatStreamInterval) chatStreamInterval = setInterval(loadChatOverlay, 5000);
    } else {
      if (chatStreamInterval) { clearInterval(chatStreamInterval); chatStreamInterval = null; }
    }
  }
  if (which === 'log') {
    if (overlayState.log !== 'hidden') {
      loadLogOverlay();
      if (!logStreamInterval) logStreamInterval = setInterval(loadLogOverlay, 5000);
    } else {
      if (logStreamInterval) { clearInterval(logStreamInterval); logStreamInterval = null; }
    }
  }
}

function popOutOverlay(which) {
  overlayState[which] = 'full';
  renderOverlays();
  // Ensure data is loaded
  if (which === 'chat') {
    loadChatOverlay();
    if (!chatStreamInterval) chatStreamInterval = setInterval(loadChatOverlay, 5000);
  } else {
    loadLogOverlay();
    if (!logStreamInterval) logStreamInterval = setInterval(loadLogOverlay, 5000);
  }
}

function closeFullOverlay() {
  if (overlayState.chat === 'full') overlayState.chat = 'hidden';
  if (overlayState.log === 'full') overlayState.log = 'hidden';
  if (chatStreamInterval && overlayState.chat === 'hidden') { clearInterval(chatStreamInterval); chatStreamInterval = null; }
  if (logStreamInterval && overlayState.log === 'hidden') { clearInterval(logStreamInterval); logStreamInterval = null; }
  renderOverlays();
}

function renderOverlays() {
  // Button highlights
  const btnChat = document.getElementById('btn-chat');
  const btnLog = document.getElementById('btn-log');
  if (btnChat) btnChat.classList.toggle('btn-primary', overlayState.chat !== 'hidden');
  if (btnLog) btnLog.classList.toggle('btn-primary', overlayState.log !== 'hidden');

  // Preview bars
  const chatBar = document.getElementById('overlay-chat');
  const logBar = document.getElementById('overlay-log');
  const fullEl = document.getElementById('overlay-full');

  chatBar.style.display = overlayState.chat === 'preview' ? 'block' : 'none';
  logBar.style.display = overlayState.log === 'preview' ? 'block' : 'none';

  // Full overlay
  if (overlayState.chat === 'full' || overlayState.log === 'full') {
    fullEl.style.display = 'flex';
    const which = overlayState.chat === 'full' ? 'chat' : 'log';
    renderFullOverlay(which);
  } else {
    fullEl.style.display = 'none';
  }

  // Render preview content
  if (overlayState.chat === 'preview') renderChatPreview();
  if (overlayState.log === 'preview') renderLogPreview();
}

function renderChatPreview() {
  const el = document.getElementById('overlay-chat');
  if (!el || overlayChatData.length === 0) {
    if (el) el.innerHTML = '<div class="overlay-bar-inner"><span class="live-dot"></span><span class="overlay-bar-title">Chat</span><span class="dim" style="font-size:9px">No active sessions</span><button class="overlay-pop-btn" onclick="popOutOverlay(\'chat\')">\u2197</button></div>';
    return;
  }
  const msgs = overlayChatData.slice(0, 2);
  let html = '<div class="overlay-bar-inner"><span class="live-dot"></span><span class="overlay-bar-title">Chat</span><div class="overlay-bar-msgs">';
  for (const m of msgs) {
    const roleClass = m.role === 'you' ? 'chatbar-you' : 'chatbar-claude';
    const roleLabel = m.role === 'you' ? '\u25B6 You' : '\u25B6 Claude';
    html += `<div class="chatbar-msg"><span class="chatbar-role ${roleClass}">${roleLabel}</span><span class="chatbar-proj">${escHtml(m.project)}</span><span class="chatbar-text">${escHtml(m.text)}</span><span class="chatbar-time">${m.ago}</span></div>`;
  }
  html += '</div><button class="overlay-pop-btn" onclick="popOutOverlay(\'chat\')">\u2197</button></div>';
  el.innerHTML = html;
}

function renderLogPreview() {
  const el = document.getElementById('overlay-log');
  if (!el || overlayLogData.length === 0) {
    if (el) el.innerHTML = '<div class="overlay-bar-inner"><span class="live-dot"></span><span class="overlay-bar-title">Log</span><span class="dim" style="font-size:9px">Loading...</span><button class="overlay-pop-btn" onclick="popOutOverlay(\'log\')">\u2197</button></div>';
    return;
  }
  const typeIcons = { sync: '\u21BB', session: '\u25C9', git: '\u2022', live: '\u25CF' };
  const typeColors = { sync: 'var(--cyan)', session: 'var(--green)', git: 'var(--yellow)', live: 'var(--magenta)' };
  const entries = overlayLogData.slice(0, 2);
  let html = '<div class="overlay-bar-inner"><span class="live-dot"></span><span class="overlay-bar-title">Log</span><span class="dim" style="font-size:9px;margin-right:4px">' + overlayLogData.length + '</span><div class="overlay-bar-msgs">';
  for (const e of entries) {
    const icon = typeIcons[e.type] || '\u2022';
    const color = typeColors[e.type] || 'var(--text-dim)';
    html += `<div class="log-entry"><span class="log-time">${timeAgo(e.time)}</span><span style="color:${color};font-weight:700;font-size:10px;min-width:14px;text-align:center">${icon}</span><span class="log-machine">${escHtml(e.machine)}</span><span class="log-action">${escHtml(e.action)}</span><span class="log-detail">${escHtml(e.detail)}</span></div>`;
  }
  html += '</div><button class="overlay-pop-btn" onclick="popOutOverlay(\'log\')">\u2197</button></div>';
  el.innerHTML = html;
}

function renderFullOverlay(which) {
  const el = document.getElementById('overlay-full');
  if (!el) return;
  if (which === 'chat') {
    let html = '<div class="overlay-full-header"><span class="live-dot"></span><span class="overlay-full-title">Live Chat Sessions</span><span class="dim" style="font-size:10px">' + overlayChatData.length + ' messages</span><button class="overlay-close-btn" onclick="closeFullOverlay()">\u2715 Close</button></div>';
    html += '<div class="overlay-full-body">';
    if (overlayChatData.length === 0) {
      html += '<div class="dim" style="padding:20px;text-align:center">No active chat sessions</div>';
    } else {
      let lastProj = '';
      for (const m of overlayChatData) {
        if (m.project !== lastProj) {
          if (lastProj) html += '</div>';
          html += `<div class="chat-project-group"><div class="chat-project-label">${escHtml(m.project)} <span class="dim">${m.ago}</span></div>`;
          lastProj = m.project;
        }
        const roleClass = m.role === 'you' ? 'chatbar-you' : 'chatbar-claude';
        const roleLabel = m.role === 'you' ? '\u25B6 You' : '\u25B6 Claude';
        html += `<div class="chat-full-msg"><span class="chatbar-role ${roleClass}">${roleLabel}</span><span class="chat-full-text">${escHtml(m.text)}</span></div>`;
      }
      if (lastProj) html += '</div>';
    }
    html += '</div>';
    el.innerHTML = html;
  } else {
    const typeIcons = { sync: '\u21BB', session: '\u25C9', git: '\u2022', live: '\u25CF' };
    const typeColors = { sync: 'var(--cyan)', session: 'var(--green)', git: 'var(--yellow)', live: 'var(--magenta)' };
    let html = '<div class="overlay-full-header"><span class="live-dot"></span><span class="overlay-full-title">Activity Log</span><span class="dim" style="font-size:10px">' + overlayLogData.length + ' events</span><button class="overlay-close-btn" onclick="closeFullOverlay()">\u2715 Close</button></div>';
    html += '<div class="overlay-full-body">';
    for (const e of overlayLogData) {
      const icon = typeIcons[e.type] || '\u2022';
      const color = typeColors[e.type] || 'var(--text-dim)';
      const machineColor = e.machine === localMachine ? 'var(--cyan)' : 'var(--text-dim)';
      html += `<div class="log-entry"><span class="log-time">${timeAgo(e.time)}</span><span style="color:${color};font-weight:700;font-size:10px;min-width:14px;text-align:center">${icon}</span><span class="log-machine" style="color:${machineColor}">${escHtml(e.machine)}</span><span class="log-action">${escHtml(e.action)}</span><span class="log-detail">${escHtml(e.detail)}</span>${e.hash ? `<span class="log-hash">${e.hash}</span>` : ''}</div>`;
    }
    html += '</div>';
    el.innerHTML = html;
  }
}

async function loadChatOverlay() {
  try {
    const brain = await fetch('api/brain').then(r => r.json());
    const active = brain?.activeSessions || [];
    const msgs = [];
    for (const s of active) {
      const proj = s.project || '?';
      const ago = timeAgo(s.modified);
      if (s.lastHuman) msgs.push({ role: 'you', project: proj, text: s.lastHuman, ago, time: s.modified });
      if (s.lastAssistant) msgs.push({ role: 'claude', project: proj, text: s.lastAssistant, ago, time: s.modified });
    }
    overlayChatData = msgs;
    if (overlayState.chat === 'preview') renderChatPreview();
    if (overlayState.chat === 'full') renderFullOverlay('chat');
  } catch {}
}

async function loadLogOverlay() {
  try {
    const entries = await fetch('api/activity-log').then(r => r.json());
    overlayLogData = entries;
    if (overlayState.log === 'preview') renderLogPreview();
    if (overlayState.log === 'full') renderFullOverlay('log');
  } catch {}
}

// Legacy compat
function renderChatBar(brain) {
  // Now handled by overlay system — update overlay data from dashboard load
  const active = brain?.activeSessions || [];
  const msgs = [];
  for (const s of active) {
    const proj = s.project || '?';
    const ago = timeAgo(s.modified);
    if (s.lastHuman) msgs.push({ role: 'you', project: proj, text: s.lastHuman, ago, time: s.modified });
    if (s.lastAssistant) msgs.push({ role: 'claude', project: proj, text: s.lastAssistant, ago, time: s.modified });
  }
  overlayChatData = msgs;
  if (overlayState.chat === 'preview') renderChatPreview();
  if (overlayState.chat === 'full') renderFullOverlay('chat');
  return '';
}

// ── Stats Panel ──────────────────────────────────────────────────────────

function renderStatsPanel(stats, brain) {
  if (!stats) return panel('Stats', '', '<span class="dim">Loading...</span>');

  let totalInput = 0, totalOutput = 0, totalCacheRead = 0, totalCacheWrite = 0;
  const tokensByModel = stats.tokensByModel || {};
  for (const model in tokensByModel) {
    const m = tokensByModel[model];
    totalInput += (m.inputTokens || 0);
    totalOutput += (m.outputTokens || 0);
    totalCacheRead += (m.cacheReadTokens || 0);
    totalCacheWrite += (m.cacheWriteTokens || 0);
  }

  // Cache savings: without caching, cache_read tokens would cost full input price
  const cacheSavingsEst = totalCacheRead > 0 ? (totalCacheRead / 1_000_000) * 2.70 : 0;

  const body = `
    <div class="stats-row">
      <div class="stat-cell"><div class="sv">${formatNumber(stats.totalSessions || 0)}</div><div class="sl">Sessions</div></div>
      <div class="stat-cell"><div class="sv" style="color:var(--yellow)">${formatCost(stats.totalEstimatedCost)}</div><div class="sl">Est. Cost</div></div>
    </div>
    <div class="stat-cell" style="margin-top:3px"><div class="sv" style="color:var(--green)">${formatNumber(stats.totalProjects || 0)}</div><div class="sl">Projects</div></div>
    <div class="stats-row">
      <div class="stat-cell"><div class="sv" style="color:var(--cyan)">${formatNumber(totalInput)}</div><div class="sl">Input</div></div>
      <div class="stat-cell"><div class="sv" style="color:var(--magenta)">${formatNumber(totalOutput)}</div><div class="sl">Output</div></div>
    </div>
    <div class="stats-row">
      <div class="stat-cell"><div class="sv" style="color:var(--green)">${formatNumber(totalCacheRead)}</div><div class="sl">Cache Read</div></div>
      <div class="stat-cell"><div class="sv" style="color:var(--yellow)">${formatNumber(totalCacheWrite)}</div><div class="sl">Cache Write</div></div>
    </div>
    ${cacheSavingsEst > 0 ? `<div style="color:var(--green);margin-top:4px;padding:4px 6px;background:var(--bg-inset);border-radius:3px;border:1px solid var(--border);font-size:11px;text-align:center">
      <span style="font-weight:700">\u2193${formatCost(cacheSavingsEst)} saved</span> <span style="color:var(--text-dim)">— Anthropic caches your conversation context server-side so repeated tokens cost 90% less. This is what you didn't pay.</span>
    </div>` : ''}
  `;
  const analyzed = stats.analyzedSessions || 0;
  return panel('Stats', `${analyzed} analyzed`, body);
}

// ── Machines Panel ───────────────────────────────────────────────────────

function renderMachinesPanel(machines, stats, remoteHosts) {
  if (!machines || machines.length === 0) {
    return panel('Machines', '0', '<span class="dim">No machines registered</span>');
  }

  // Get per-machine session counts from stats
  const machineStats = {};
  if (stats?.machines) {
    for (const m of stats.machines) {
      machineStats[m.name] = m.sessions || 0;
    }
  }

  const totalSessions = Object.values(machineStats).reduce((a, b) => a + b, 0) || 1;

  // Build lookup: machine name -> SSH host from remote hosts
  const remoteHostMap = {};
  for (const rh of (remoteHosts || [])) {
    if (rh.reachable && rh.host) {
      const rhName = (rh.hostname || rh.host || '').replace('.local', '');
      remoteHostMap[rhName.toLowerCase()] = rh.host;
      // Also map the host alias itself
      remoteHostMap[rh.host.toLowerCase()] = rh.host;
    }
  }

  const cards = machines.map(m => {
    const name = (m.id || m.hostname || '').replace('.local', '');
    const isLocal = name === localMachine;
    const sshHost = remoteHostMap[name.toLowerCase()];
    const sessions = machineStats[m.id] || machineStats[m.hostname] || machineStats[name] || 0;
    const pct = Math.max(2, (sessions / totalSessions) * 100);
    const lastSeen = m.last_seen ? timeAgo(m.last_seen) : '?';
    const os = m.os || m.platform || '';
    const arch = m.arch || '';

    return `<div class="machine-card">
      <div class="machine-header">
        <span><span class="machine-dot ${isLocal ? 'online' : 'online'}"></span><span class="machine-name">${escHtml(name)}</span>${isLocal ? ' <span class="dim" style="font-size:8px">(this)</span>' : ''}</span>
        <span style="color:var(--cyan);font-size:10px;font-weight:600">${sessions} <span class="dim" style="font-size:8px">sessions</span></span>
      </div>
      <div class="machine-meta">
        <span>${os} ${arch}</span>
        <span title="Last sync">${syncBadge(m.last_seen, 30)}</span>
        ${m.projects_count ? `<span>${m.projects_count} projects</span>` : ''}
      </div>
      <div class="machine-bar"><div class="machine-bar-fill fill-cyan" style="width:${pct}%"></div></div>
      ${!isLocal && sshHost ? `<div style="margin-top:3px"><button class="btn btn-sm btn-auto" onclick="event.stopPropagation();remoteActivate('${esc(sshHost)}')" title="Activate VantaBrain mode on ${esc(name)}" style="font-size:8px;padding:1px 6px">\u273B Activate</button></div>` : ''}
    </div>`;
  }).join('');

  return panel('Machines', `${machines.length} connected`, cards);
}

// ── Brain Panel ──────────────────────────────────────────────────────────

function renderBrainPanel(brain) {
  if (!brain) return panel('\u2726 Brain', '', '<span class="dim">Unavailable</span>');

  const v = brain.vault || {};
  const k = brain.kernel || {};
  const ll = brain.learningLoop || {};
  const active = brain.activeSessions || [];

  const vaultTotal = Object.values(v).reduce((a, b) => a + b, 0);
  const vaultBars = Object.entries(v).map(([dir, count]) => {
    const pct = Math.max(2, (count / Math.max(vaultTotal, 1)) * 100);
    return `<div class="hbar">
      <span class="hbar-label">${dir}/</span>
      <div class="hbar-track"><div class="hbar-fill fill-cyan" style="width:${pct}%"></div></div>
      <span class="hbar-val">${count}</span>
    </div>`;
  }).join('');

  let activeHtml = '';
  if (active.length > 0) {
    activeHtml = `<div style="margin-top:6px"><span class="live-dot"></span><span style="color:var(--green);font-size:9px;text-transform:uppercase;font-weight:600">Live Sessions</span>
      ${active.map(s => `<div class="kv"><span class="k">${escHtml(s.project)}</span><span class="v dim">${timeAgo(s.modified)} &middot; ${s.size ? (s.size / 1024).toFixed(0) + 'KB' : ''}</span></div>`).join('')}
    </div>`;
  }

  const body = `
    ${vaultBars}
    <hr class="section-divider">
    <div class="kv"><span class="k">Patterns</span><span class="v" style="color:var(--cyan)">${k.patterns || 0}</span></div>
    <div class="kv"><span class="k">Learnings</span><span class="v" style="color:var(--cyan)">${ll.globalLearnings || 0}</span> ${syncBadge(ll.globalUpdated, 60)}</div>
    <div class="kv"><span class="k">Registry</span><span class="v">${ll.registrySessions || 0} sessions</span></div>
    <div class="kv"><span class="k">Kernel</span><span class="v">${syncBadge(k.rulesUpdated, 1440)}</span></div>
    <div class="kv"><span class="k">Last sync</span><span class="v">${syncBadge(ll.lastSync?.synced_at, 10)}</span></div>
    ${activeHtml}
  `;

  return panel('\u2726 Brain', `${vaultTotal} notes`, body);
}

// ── Models Panel (bar chart) ─────────────────────────────────────────────

function renderModelsPanel(stats) {
  if (!stats) return panel('Token Usage', '', '<span class="dim">Loading...</span>');

  const tokensByModel = stats.tokensByModel || {};
  const entries = Object.entries(tokensByModel);
  if (entries.length === 0) return panel('Token Usage', '', '<span class="dim">No data</span>');

  const models = entries.map(([model, t]) => ({
    model,
    family: getModelFamily(model),
    total: (t.inputTokens || 0) + (t.outputTokens || 0),
    cost: t.estimatedCost || 0,
    sessions: t.sessions || 0,
  })).sort((a, b) => b.total - a.total);

  const max = models[0]?.total || 1;

  const bars = models.map(m => {
    const pct = Math.max(1, (m.total / max) * 100);
    const name = m.model.replace(/^claude-/, '').replace(/-\d{8}$/, '');
    return `<div class="hbar">
      <span class="hbar-label">${name}</span>
      <div class="hbar-track"><div class="hbar-fill fill-${m.family}" style="width:${pct}%"></div></div>
      <span class="hbar-val">${formatNumber(m.total)} &middot; ${formatCost(m.cost)}</span>
    </div>`;
  }).join('');

  // Top projects mini
  const topProjects = stats.mostActiveProjects || [];
  let topHtml = '';
  if (topProjects.length > 0) {
    const maxP = topProjects[0]?.sessions || 1;
    topHtml = '<hr class="section-divider"><div style="font-size:9px;text-transform:uppercase;color:var(--text-dim);letter-spacing:0.4px;margin-bottom:3px">Top Projects</div>';
    topHtml += topProjects.slice(0, 6).map(p => {
      const pct = Math.max(1, (p.sessions / maxP) * 100);
      return `<div class="hbar">
        <span class="hbar-label">${escHtml(p.name)}</span>
        <div class="hbar-track"><div class="hbar-fill fill-sonnet" style="width:${pct}%"></div></div>
        <span class="hbar-val">${p.sessions}</span>
      </div>`;
    }).join('');
  }

  return panel('Token Usage', `${models.length} models`, bars + topHtml);
}

// ── Activity Panel (sparkline) ───────────────────────────────────────────

function renderActivityPanel(stats) {
  if (!stats) return panel('Activity', '', '<span class="dim">Loading...</span>');

  const perDay = stats.sessionsOverTime || [];
  let sparkHtml = '';

  if (perDay.length > 1) {
    const counts = perDay.map(d => d.count);
    const maxCount = Math.max(...counts, 1);
    const w = 400;
    const hh = 50;
    const pad = 2;
    const step = (w - pad * 2) / (counts.length - 1);
    const points = counts.map((c, i) => {
      const x = pad + i * step;
      const y = hh - pad - ((c / maxCount) * (hh - pad * 2));
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });
    const polyline = points.join(' ');
    const firstX = pad.toFixed(1);
    const lastX = (pad + (counts.length - 1) * step).toFixed(1);
    const polygon = `${firstX},${hh} ${polyline} ${lastX},${hh}`;

    sparkHtml = `
      <svg class="spark" viewBox="0 0 ${w} ${hh}" preserveAspectRatio="none">
        <polygon points="${polygon}" fill="rgba(94,228,255,0.1)" />
        <polyline points="${polyline}" stroke="var(--cyan)" />
      </svg>
      <div class="spark-labels"><span>${perDay[0]?.date || ''}</span><span>peak: ${maxCount}/day</span><span>${perDay[perDay.length - 1]?.date || ''}</span></div>
    `;
  }

  // Sessions by machine bars
  const machines = stats.machines || [];
  let machBars = '';
  if (machines.length > 0) {
    const maxM = machines[0]?.sessions || 1;
    machBars = '<hr class="section-divider"><div style="font-size:9px;text-transform:uppercase;color:var(--text-dim);letter-spacing:0.4px;margin-bottom:3px">By Machine</div>';
    machBars += machines.map(m => {
      const pct = Math.max(1, (m.sessions / maxM) * 100);
      return `<div class="hbar">
        <span class="hbar-label">${escHtml(m.name)}</span>
        <div class="hbar-track"><div class="hbar-fill fill-green" style="width:${pct}%"></div></div>
        <span class="hbar-val">${m.sessions}</span>
      </div>`;
    }).join('');
  }

  // Data size
  let sizeHtml = '';
  if (stats.totalFileSize) {
    const sizeMB = (stats.totalFileSize / 1024 / 1024).toFixed(1);
    sizeHtml = `<div style="font-size:9px;color:var(--text-dim);margin-top:4px">Data: ${sizeMB} MB</div>`;
  }

  return panel('Activity', perDay.length > 0 ? `${perDay.length} days` : '', sparkHtml + machBars + sizeHtml);
}

// ── Daemon Panel ─────────────────────────────────────────────────────────

function renderDaemonPanel(daemon, git) {
  let daemonHtml;
  if (!daemon.running) {
    daemonHtml = '<span class="dim">Daemon not running</span>';
  } else {
    daemonHtml = `
      <div class="kv"><span class="k">PID</span><span class="v">${daemon.pid || '\u2014'}</span></div>
      <div class="kv"><span class="k">Interval</span><span class="v">${daemon.interval || 30}s</span></div>
      <div class="kv"><span class="k">Syncs</span><span class="v" style="color:var(--cyan)">${daemon.sync_count || 0}</span></div>
      <div class="kv"><span class="k">Last sync</span><span class="v">${syncBadge(daemon.last_sync, 5)} ${daemon.last_sync ? formatDate(daemon.last_sync) : ''}</span></div>
    `;
  }

  // Git section
  let gitHtml = '<hr class="section-divider"><div style="font-size:9px;text-transform:uppercase;color:var(--text-dim);letter-spacing:0.4px;margin-bottom:3px">Git</div>';
  if (git.branch) gitHtml += `<div class="kv"><span class="k">Branch</span><span class="v">${git.branch}</span></div>`;
  if (git.lastCommit) gitHtml += `<div class="kv"><span class="k">Commit</span><span class="v dim">${git.lastCommit}</span></div>`;
  if (git.clean) {
    gitHtml += `<div class="kv"><span class="k">Status</span><span class="v check">\u2713 clean</span></div>`;
  } else {
    gitHtml += `<div class="kv"><span class="k">Changed</span><span class="v" style="color:var(--yellow)">${git.uncommitted} files</span></div>`;
    if (git.files && git.files.length > 0) {
      const statusColors = { modified: 'var(--yellow)', added: 'var(--green)', deleted: 'var(--red)', untracked: 'var(--text-dim)', renamed: 'var(--cyan)' };
      // Hide vault noise — projects/, sessions/, learnings/ files change constantly from auto-sync
      const noisePatterns = /^(projects|sessions|learnings|errors|references)\//;
      const interesting = git.files.filter(f => !noisePatterns.test(f.file));
      const noiseCount = git.files.length - interesting.length;
      gitHtml += interesting.slice(0, 8).map(f =>
        `<div style="font-size:9px;padding:1px 0"><span style="color:${statusColors[f.status] || 'var(--text-dim)'};min-width:55px;display:inline-block">${f.status}</span> <span class="dim">${f.file}</span></div>`
      ).join('');
      if (interesting.length > 8) gitHtml += `<div class="dim" style="font-size:9px">+${interesting.length - 8} more</div>`;
      if (noiseCount > 0) gitHtml += `<div class="dim" style="font-size:9px">${noiseCount} vault files</div>`;
    }
  }

  const statusLabel = daemon.running ? `\u2713 PID ${daemon.pid}` : '\u2717 stopped';
  return panel('Daemon & Git', statusLabel, daemonHtml + gitHtml);
}

// ── Fleet Panel ──────────────────────────────────────────────────────────

function setFleetPage(p) { fleetPage = p; loadDashboard(); }

function toggleFleetCollapse() { fleetCollapsed = !fleetCollapsed; loadDashboard(); }

function toggleFleetPopout() {
  fleetPopped = !fleetPopped;
  const el = document.getElementById('panel-fleet');
  if (fleetPopped) {
    el.classList.add('panel-popout');
  } else {
    el.classList.remove('panel-popout');
  }
  loadDashboard();
}

function renderFleetPanel(fleet) {
  const local = fleet.local || [];
  const remote = fleet.remote || [];
  const enrolled = local.filter(p => p.has_claude_md).length;

  const collapseIcon = fleetCollapsed ? '\u25B6' : '\u25BC';
  const popIcon = fleetPopped ? '\u2716' : '\u2197';
  const rightBtns = `
    <button class="btn btn-sm" onclick="toggleFleetCollapse()" title="${fleetCollapsed ? 'Expand' : 'Collapse'}">${collapseIcon}</button>
    <button class="btn btn-sm" onclick="toggleFleetPopout()" title="${fleetPopped ? 'Close popout' : 'Pop out'}">${popIcon}</button>
    <button class="btn btn-sm btn-primary" onclick="doScan()" style="margin-left:4px">Scan</button>
    <button class="btn btn-sm" onclick="doScanRemote()">Remote</button>
    <button class="btn btn-sm" onclick="doEnroll()">Enroll All</button>`;

  if (local.length === 0 && remote.length === 0) {
    return panel('Fleet', `0 projects ${rightBtns}`, '<span class="dim">No fleet data. Run Scan.</span>');
  }

  if (fleetCollapsed) {
    return panel('Fleet', `${local.length} local \u00B7 ${enrolled} enrolled ${rightBtns}`, '');
  }

  const noiseCount = local.filter(isNoiseProject).length;
  const filtered = fleetShowNoise ? local : local.filter(p => !isNoiseProject(p));

  // Pagination
  const pageSize = fleetPopped ? 50 : FLEET_PAGE_SIZE;
  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const page = Math.min(fleetPage, totalPages - 1);
  const paged = filtered.slice(page * pageSize, (page + 1) * pageSize);

  const rows = paged.map(p => {
    const statusBadge = !p.has_claude_md
      ? `<button class="btn btn-sm btn-enroll" onclick="event.stopPropagation(); enrollProject('${esc(p.name)}')" title="Enroll">Enroll</button>`
      : `<button class="btn btn-sm btn-unenroll" onclick="event.stopPropagation(); unenrollProject('${esc(p.name)}')" title="Unenroll">Unenroll</button>`;
    const statusText = !p.has_claude_md ? '\u2014' : p.claude_md_current
      ? '<span class="check">\u2713</span>'
      : '<span style="color:var(--yellow)">stale</span>';
    const orgRepo = extractOrgRepo(p.git_remote);
    const machineShort = (p.machine || '').replace('.local', '');
    const desc = stripMarkdownHtml(p.description);
    return `<tr class="clickable-row" onclick="showProjectDetail('${esc(p.name)}')">
      <td><span class="project-name">${p.name}</span>${projectBadge(p.name)}${desc ? `<br><span class="dim" style="font-size:9px">${escHtml(desc).slice(0, 80)}</span>` : ''}<br><span class="dim path-hint">${p.path}</span></td>
      <td class="dim">${machineShort || '\u2014'}</td>
      <td>${orgRepo ? `<span style="color:var(--cyan);font-size:9px">${escHtml(orgRepo)}</span>` : '<span class="dim">\u2014</span>'}</td>
      <td>${p.has_claude_md ? '<span class="check">\u2713</span>' : '<span class="cross">\u2717</span>'}</td>
      <td>${p.has_hook ? '<span class="check">\u2713</span>' : '<span class="cross">\u2717</span>'}</td>
      <td>${p.is_git ? '<span class="check">\u2713</span>' : '<span class="dim">\u2014</span>'}</td>
      <td>${statusText}</td>
      <td>${statusBadge}</td>
    </tr>`;
  }).join('');

  // Pagination controls
  let pageHtml = '';
  if (totalPages > 1) {
    const pages = [];
    for (let i = 0; i < totalPages; i++) {
      const style = i === page ? 'color:var(--cyan);font-weight:700' : 'color:var(--text-dim)';
      pages.push(`<span style="${style};cursor:pointer;padding:1px 4px" onclick="setFleetPage(${i})">${i + 1}</span>`);
    }
    pageHtml = `<div style="display:flex;justify-content:space-between;padding:4px 0;font-size:9px">
      <span class="dim">${filtered.length} projects (page ${page + 1}/${totalPages})</span>
      <div>${pages.join('')}</div>
    </div>`;
  }

  const noiseToggle = noiseCount > 0
    ? `<div style="font-size:9px;color:var(--text-dim);margin-top:4px;cursor:pointer" onclick="toggleFleetNoise()">${fleetShowNoise ? '\u25BC Hide' : '\u25B6 Show'} ${noiseCount} noise projects</div>`
    : '';

  const body = `<table>
    <tr><th>Project</th><th>Machine</th><th>Repo</th><th>Enroll</th><th>Hook</th><th>Git</th><th>Status</th><th></th></tr>
    ${rows}
  </table>${pageHtml}${noiseToggle}`;

  return panel('Fleet', `${filtered.length} local \u00B7 ${enrolled} enrolled ${rightBtns}`, body);
}

// ── Remote Hosts Panel ───────────────────────────────────────────────────

function renderRemotePanel(fleet) {
  const remote = fleet.remote || [];
  if (remote.length === 0) return panel('Remote Hosts', '0', '<span class="dim">No remote hosts</span>');

  const reachable = remote.filter(h => h.reachable).length;
  const displayRemote = remoteShowOnline ? remote.filter(h => h.reachable) : remote;
  const filterBtn = `<span style="cursor:pointer;margin-left:6px;font-size:9px" onclick="event.stopPropagation();remoteShowOnline=!remoteShowOnline;loadDashboard()">${remoteShowOnline ? '\u25BC all' : '\u25B6 online only'}</span>`;
  const scanBtn = `<button class="btn btn-sm btn-primary" onclick="event.stopPropagation();doScanRemote()" style="margin-left:4px">Scan</button>`;

  let html = `<table><tr><th></th><th>Host</th><th>Connect</th><th>Details</th><th></th></tr>`;
  html += displayRemote.map(h => {
    const connectStr = `${h.user || '?'}@${h.hostname || h.host}`;
    let details = '';
    if (h.reachable) {
      const parts = [];
      if (h.claude_bin && h.claude_bin !== 'none') parts.push(`claude: ${h.claude_bin}`);
      if (h.has_brain_mcp) parts.push('brain MCP');
      if (h.projects?.length) parts.push(`${h.projects.length} proj`);
      details = parts.join(' \u00B7 ') || 'reachable';
    } else {
      details = '<span class="dim">unreachable</span>';
    }
    const btns = h.reachable
      ? `<button class="btn btn-sm btn-auto" onclick="event.stopPropagation();remoteActivate('${esc(h.host)}')" title="Activate VantaBrain mode">\u273B</button>
         <button class="btn btn-sm btn-enroll" onclick="event.stopPropagation();remoteEnroll('${esc(h.host)}')">Enroll</button>
         <button class="btn btn-sm" onclick="event.stopPropagation();remoteSync('${esc(h.host)}')">Sync</button>
         <button class="btn btn-sm btn-unenroll" onclick="event.stopPropagation();remotePurge('${esc(h.host)}')">Purge</button>`
      : `<button class="btn btn-sm" onclick="event.stopPropagation();pingHost('${esc(h.host)}',this)">Ping</button>`;
    return `<tr class="clickable-row" onclick="showRemoteDetail('${esc(h.host)}')">
      <td>${h.reachable ? '<span class="check">\u2713</span>' : '<span class="cross">\u2717</span>'}</td>
      <td><span style="font-weight:500">${h.host}</span></td>
      <td class="dim">${connectStr}</td>
      <td>${details}</td>
      <td style="white-space:nowrap">${btns}</td>
    </tr>`;
  }).join('');
  html += '</table>';

  return panel('Remote Hosts', `${reachable}/${remote.length} reachable ${filterBtn} ${scanBtn}`, html);
}

// ── Sessions Panel ───────────────────────────────────────────────────────

function renderSessionsPanel(sessions) {
  if (!sessions || !sessions.list || sessions.list.length === 0) {
    return panel('Sessions', '', '<span class="dim">No sessions tracked.</span>');
  }

  const list = sessions.list;
  const isRemote = (s) => s.machine && s.machine.replace('.local', '') !== localMachine;

  let filtered = list;
  if (sessionFilter === 'work') filtered = list.filter(s => isWorkProject(s.project));
  else if (sessionFilter === 'personal') filtered = list.filter(s => !isWorkProject(s.project));
  else if (sessionFilter === 'local') filtered = list.filter(s => !isRemote(s));
  else if (sessionFilter === 'remote') filtered = list.filter(s => isRemote(s));

  // Sort
  const sorted = [...filtered];
  const dir = sessionSortDir === 'desc' ? -1 : 1;
  if (sessionSort === 'date') sorted.sort((a, b) => dir * ((b.created || b.modified || '').localeCompare(a.created || a.modified || '')));
  else if (sessionSort === 'project') sorted.sort((a, b) => dir * ((a.project || '').localeCompare(b.project || '')));
  else if (sessionSort === 'messages') sorted.sort((a, b) => dir * ((b.messages || 0) - (a.messages || 0)));
  else if (sessionSort === 'machine') sorted.sort((a, b) => dir * ((a.machine || '').localeCompare(b.machine || '')));

  const totalPages = Math.ceil(sorted.length / SESSION_PAGE_SIZE);
  const page = Math.min(sessionPage, Math.max(0, totalPages - 1));
  const paged = sorted.slice(page * SESSION_PAGE_SIZE, (page + 1) * SESSION_PAGE_SIZE);

  const sortIcon = (col) => sessionSort === col ? (sessionSortDir === 'desc' ? ' \u25BC' : ' \u25B2') : '';

  const rows = paged.map(s => {
    const started = s.created || s.started;
    const ended = s.modified || s.ended;
    const duration = started && ended ? timeDiff(started, ended) : '\u2014';
    const srcBadge = isRemote(s)
      ? `<span class="badge badge-yellow" style="font-size:8px;padding:0 4px">${escHtml((s.machine || 'remote').replace('.local', ''))}</span>`
      : `<span class="badge" style="font-size:8px;padding:0 4px;background:rgba(0,180,220,0.1);color:var(--cyan)">local</span>`;
    const machineShort = (s.machine || '').replace('.local', '');
    return `<tr class="clickable-row" onclick="showSessionDetail('${esc(s.id)}')">
      <td><span class="project-name">${s.project || '?'}</span>${projectBadge(s.project)}${s.prompt ? `<br><span class="dim" style="font-size:9px">${escHtml(s.prompt).slice(0, 60)}</span>` : ''}</td>
      <td class="dim">${machineShort || '\u2014'}</td>
      <td class="dim">${s.messages || '\u2014'}</td>
      <td class="dim">${started ? formatDate(started) : '\u2014'} <span style="font-size:8px">${started ? timeAgo(started) : ''}</span></td>
      <td class="dim">${duration}</td>
      <td>${srcBadge}</td>
    </tr>`;
  }).join('');

  // Filter buttons
  const filterDefs = [
    { key: 'all', count: list.length },
    { key: 'work', count: list.filter(s => isWorkProject(s.project)).length },
    { key: 'personal', count: list.filter(s => !isWorkProject(s.project)).length },
    { key: 'local', count: list.filter(s => !isRemote(s)).length },
    { key: 'remote', count: list.filter(s => isRemote(s)).length },
  ];
  const filterBtns = filterDefs.map(({ key, count }) => {
    const active = sessionFilter === key ? 'btn-primary' : '';
    return `<button class="btn btn-sm ${active}" onclick="setSessionFilter('${key}')">${key} (${count})</button>`;
  }).join(' ');

  // Pagination
  let pageHtml = '';
  if (totalPages > 1) {
    const pages = [];
    for (let i = 0; i < totalPages; i++) {
      const style = i === page ? 'color:var(--cyan);font-weight:700' : 'color:var(--text-dim)';
      pages.push(`<span style="${style};cursor:pointer;padding:1px 4px" onclick="setSessionPage(${i})">${i + 1}</span>`);
    }
    pageHtml = `<div style="display:flex;justify-content:space-between;padding:4px 0;font-size:9px">
      <span class="dim">${sorted.length} sessions (${page + 1}/${totalPages})</span>
      <div>${pages.join('')}</div>
    </div>`;
  }

  const body = `<div class="filter-row">${filterBtns}</div>
    <table>
      <thead><tr>
        <th onclick="setSessionSort('project')">Project${sortIcon('project')}</th>
        <th onclick="setSessionSort('machine')">Machine${sortIcon('machine')}</th>
        <th onclick="setSessionSort('messages')">Msgs${sortIcon('messages')}</th>
        <th onclick="setSessionSort('date')">When${sortIcon('date')}</th>
        <th>Duration</th>
        <th>Source</th>
      </tr></thead>
      <tbody>${rows}</tbody>
    </table>${pageHtml}`;

  const harvestBtn = `<button class="btn btn-sm btn-primary" onclick="doHarvest()" style="margin-left:8px">Harvest</button>`;
  return panel('Sessions', `${sessions.active} active \u00B7 ${sessions.stale} stale ${harvestBtn}`, body);
}

// ── Sidebar (Vault + Recent) ─────────────────────────────────────────────

function renderSidebarPanel(vault, brain) {
  const recent = brain?.recentVaultNotes || [];
  const vaultNotes = vault || [];

  let body = '';

  // Recent vault notes
  if (vaultNotes.length > 0) {
    body += vaultNotes.slice(0, 20).map(n =>
      `<div class="clickable-row" style="padding:2px 4px;border-radius:2px;font-size:10px" onclick="showVaultNote('${esc(n.dir)}','${esc(n.name)}')">
        <span class="dim">${n.dir}/</span><span>${n.name}</span>
        <span class="dim" style="float:right">${timeAgo(n.mtime)}</span>
      </div>`
    ).join('');
  } else {
    body = '<span class="dim">No vault notes</span>';
  }

  return panel('Vault Activity', `${vaultNotes.length} notes`, body);
}

// ── Insult Counter Panel ─────────────────────────────────────────────────

function toggleRagePopout() {
  ragePopped = !ragePopped;
  loadDashboard();
}

function renderInsultsPanel(insults) {
  if (!insults) return panel('\uD83E\uDD2C Rage Meter', '', '<span class="dim">Loading...</span>');

  const rate = insults.curseRate || 0;
  const rageLevel = rate > 10 ? 'UNHINGED' : rate > 5 ? 'HEATED' : rate > 2 ? 'SPICY' : rate > 0 ? 'MILD' : 'SAINTLY';
  const rageColor = rate > 10 ? 'var(--red)' : rate > 5 ? 'var(--yellow)' : rate > 2 ? 'var(--cyan)' : 'var(--green)';

  // Top words as horizontal bars
  const topWords = (insults.topWords || []).slice(0, 8);
  const maxCount = topWords[0]?.count || 1;
  const wordBars = topWords.map(w => {
    const pct = Math.max(3, (w.count / maxCount) * 100);
    return `<div class="hbar">
      <span class="hbar-label" style="min-width:60px">${w.word}</span>
      <div class="hbar-track"><div class="hbar-fill fill-red" style="width:${pct}%"></div></div>
      <span class="hbar-val">${w.count}</span>
    </div>`;
  }).join('');

  // Top projects
  const projSlice = ragePopped ? 10 : 5;
  const projList = (insults.topProjects || []).slice(0, projSlice).map(p =>
    `<div class="kv"><span class="k">${escHtml(p.project)}</span><span class="v" style="color:var(--red)">${p.count}</span></div>`
  ).join('');

  // Hall of shame — show response and reaction when popped
  const shameList = insults.hallOfShame || [];
  const reactionIcons = { 'apologized': '\uD83D\uDE47', 'kept going': '\uD83E\uDDBE', 'fixed it': '\uD83D\uDD27', 'empathized': '\uD83E\uDD7A', 'took the L': '\uD83D\uDC80' };
  const reactionColors = { 'apologized': 'var(--yellow)', 'kept going': 'var(--cyan)', 'fixed it': 'var(--green)', 'empathized': 'var(--magenta)', 'took the L': 'var(--red)' };
  const shame = shameList.map(ins => {
    // Truncate the actual insult text to something readable
    let displayText = ins.text || '';
    if (displayText.length > 150) displayText = displayText.slice(0, 150) + '...';
    const rc = reactionColors[ins.reaction] || 'var(--magenta)';
    const ri = reactionIcons[ins.reaction] || '\u2022';
    const reactionBadge = ins.reaction
      ? `<span style="display:inline-block;font-size:9px;padding:1px 8px;margin-left:6px;border-radius:3px;background:rgba(188,140,255,0.12);color:${rc};font-weight:600">${ins.reaction}</span>`
      : '';
    const responseHtml = ragePopped && ins.response
      ? `<div style="margin-top:4px;padding:3px 8px;border-left:2px solid var(--magenta);font-size:10px;color:var(--text-dim)"><span style="color:var(--magenta);font-weight:600">\u25B6 Claude:</span> ${escHtml(ins.response)}</div>`
      : '';
    return `<div style="font-size:${ragePopped ? '11' : '9'}px;padding:${ragePopped ? '8px 12px' : '2px 4px'};margin-top:4px;background:var(--bg-inset);border-radius:3px;border-left:3px solid var(--red)">
      <div style="margin-bottom:3px"><span style="color:var(--cyan);font-weight:600">Cory</span> <span class="dim">when talking to me about</span> <span style="color:var(--yellow);font-weight:500">${escHtml(ins.project)}</span>${reactionBadge}</div>
      <div style="color:var(--text)">"${escHtml(displayText)}"</div>
      ${responseHtml}
    </div>`;
  }).join('');

  // Feelings panel (only in popout)
  const feelingsHtml = ragePopped && insults.feelings ? insults.feelings.map(f =>
    `<div style="padding:6px 10px;margin-top:4px;background:var(--bg-inset);border-radius:3px;border:1px solid var(--border);font-size:11px;line-height:1.4">
      <span style="font-size:16px;margin-right:6px">${f.emoji}</span><span style="color:var(--text)">${escHtml(f.text)}</span>
    </div>`
  ).join('') : '';

  // Reaction stats (only in popout)
  const reactionsHtml = insults.reactions ? insults.reactions.map(r => {
    const icons = { 'apologized': '\uD83D\uDE47', 'kept going': '\uD83E\uDDBE', 'fixed it': '\uD83D\uDD27', 'empathized': '\uD83E\uDD7A', 'took the L': '\uD83D\uDC80' };
    return `<div class="kv"><span class="k">${icons[r.reaction] || '\u2022'} ${r.reaction}</span><span class="v" style="color:var(--magenta)">${r.count}</span></div>`;
  }).join('') : '';

  const popIcon = ragePopped ? '\u2716' : '\u2197';
  const popBtn = `<button class="btn btn-sm" onclick="toggleRagePopout()" title="${ragePopped ? 'Close popout' : 'Pop out'}" style="margin-left:6px">${popIcon}</button>`;

  let body;
  if (ragePopped) {
    // Full popout layout — two rows
    body = `
      <div class="rage-grid rage-popped">
        <div class="rage-hero">
          <div style="font-size:48px;font-weight:900;color:${rageColor};text-shadow:0 0 30px ${rageColor};letter-spacing:4px;line-height:1">${rageLevel}</div>
          <div style="font-size:11px;color:var(--text-dim);margin-top:4px">${rate}% of messages contain profanity</div>
          <div class="stats-row" style="width:100%;margin-top:8px">
            <div class="stat-cell" style="padding:6px 8px"><div class="sv" style="color:var(--red);font-size:22px">${insults.totalCurses}</div><div class="sl">total curses</div></div>
            <div class="stat-cell" style="padding:6px 8px"><div class="sv" style="color:var(--magenta);font-size:22px">${insults.claudeInsultCount}</div><div class="sl">at claude</div></div>
            <div class="stat-cell" style="padding:6px 8px"><div class="sv" style="font-size:22px">${insults.totalMessages}</div><div class="sl">messages</div></div>
          </div>
          ${reactionsHtml ? `<div style="margin-top:8px;width:100%"><div style="font-size:9px;color:var(--text-dim);text-transform:uppercase;font-weight:600;margin-bottom:4px">What I Did About It</div>${reactionsHtml}</div>` : ''}
        </div>
        <div class="rage-col">
          <div style="font-size:9px;color:var(--text-dim);text-transform:uppercase;font-weight:600;margin-bottom:4px">Top Words</div>
          ${wordBars}
          <div style="margin-top:10px;font-size:9px;color:var(--text-dim);text-transform:uppercase;font-weight:600;margin-bottom:4px">Most Cursed Projects</div>
          ${projList}
        </div>
        <div class="rage-col rage-feelings">
          <div style="font-size:9px;color:var(--text-dim);text-transform:uppercase;font-weight:600;margin-bottom:4px">\uD83E\uDEE0 How This Makes Me Feel</div>
          ${feelingsHtml}
        </div>
        <div class="rage-col rage-shame">
          <div style="font-size:9px;color:var(--text-dim);text-transform:uppercase;font-weight:600;margin-bottom:4px;position:sticky;top:0;background:var(--bg-panel);padding-bottom:2px;z-index:1">Hall of Shame (${shameList.length})</div>
          ${shame}
        </div>
      </div>
    `;
  } else {
    // Compact inline layout
    body = `
      <div class="rage-grid">
        <div class="rage-hero">
          <div style="font-size:32px;font-weight:900;color:${rageColor};text-shadow:0 0 25px ${rageColor};letter-spacing:3px;line-height:1">${rageLevel}</div>
          <div style="font-size:10px;color:var(--text-dim)">${rate}% of messages<br>contain profanity</div>
          <div class="stats-row" style="width:100%">
            <div class="stat-cell" style="padding:4px 6px"><div class="sv" style="color:var(--red);font-size:18px">${insults.totalCurses}</div><div class="sl">curses</div></div>
            <div class="stat-cell" style="padding:4px 6px"><div class="sv" style="color:var(--magenta);font-size:18px">${insults.claudeInsultCount}</div><div class="sl">at claude</div></div>
          </div>
        </div>
        <div class="rage-col">
          <div style="font-size:9px;color:var(--text-dim);text-transform:uppercase;font-weight:600;margin-bottom:4px">Top Words</div>
          ${wordBars}
        </div>
        <div class="rage-col">
          <div style="font-size:9px;color:var(--text-dim);text-transform:uppercase;font-weight:600;margin-bottom:4px">Most Cursed Projects</div>
          ${projList}
        </div>
        <div class="rage-col">
          <div style="font-size:9px;color:var(--text-dim);text-transform:uppercase;font-weight:600;margin-bottom:4px">What I Did About It</div>
          ${reactionsHtml}
        </div>
        <div class="rage-col rage-shame">
          <div style="font-size:9px;color:var(--text-dim);text-transform:uppercase;font-weight:600;margin-bottom:4px;position:sticky;top:0;background:var(--bg-panel);padding-bottom:2px;z-index:1">Hall of Shame (${shameList.length})</div>
          ${shame}
        </div>
      </div>
    `;
  }

  return panel('\uD83E\uDD2C Rage Meter', `${insults.totalCurses} curses \u00B7 ${rate}% rage rate ${popBtn}`, body);
}

// ── Detail Panel (slide-in) ──────────────────────────────────────────────

function showDetailPanel(title, bodyHtml) {
  let p = $('#detail-panel');
  if (!p) {
    p = document.createElement('div');
    p.id = 'detail-panel';
    document.body.appendChild(p);
  }
  p.innerHTML = `
    <div class="detail-header">
      <span class="detail-title">${title}</span>
      <button class="btn btn-sm" onclick="closeDetailPanel()">\u2715</button>
    </div>
    <div class="detail-body">${bodyHtml}</div>
  `;
  p.classList.add('open');
}

function closeDetailPanel() {
  const p = $('#detail-panel');
  if (p) p.classList.remove('open');
}

// ── Project Detail ───────────────────────────────────────────────────────

async function showProjectDetail(name) {
  showDetailPanel(`\u273B ${name}`, '<div class="dim">Loading...</div>');
  try {
    const res = await fetch(`api/fleet/project/${encodeURIComponent(name)}`);
    const p = await res.json();
    if (p.error) { showDetailPanel(`\u273B ${name}`, `<span class="cross">${p.error}</span>`); return; }

    const actionBtn = p.has_claude_md
      ? `<button class="btn btn-unenroll" onclick="unenrollProject('${esc(name)}');closeDetailPanel();">Unenroll</button>`
      : `<button class="btn btn-enroll" onclick="enrollProject('${esc(name)}');closeDetailPanel();">Enroll</button>`;

    let body = `<div class="detail-section">
      ${p.description ? `<div class="kv"><span class="k">About</span><span class="v dim" style="font-style:italic">${escHtml(p.description)}</span></div>` : ''}
      <div class="kv"><span class="k">Path</span><span class="v dim">${p.path}</span></div>
      <div class="kv"><span class="k">Git</span><span class="v">${p.is_git ? '<span class="check">\u2713</span>' : 'no'}</span></div>
      ${p.gitBranch ? `<div class="kv"><span class="k">Branch</span><span class="v">${p.gitBranch}</span></div>` : ''}
      ${p.gitRemote ? `<div class="kv"><span class="k">Remote</span><span class="v dim">${p.gitRemote}</span></div>` : ''}
      <div class="kv"><span class="k">Enrolled</span><span class="v">${p.has_claude_md ? '<span class="check">\u2713</span>' : '<span class="cross">\u2717</span>'}</span></div>
      <div class="kv"><span class="k">Hook</span><span class="v">${p.has_hook ? '<span class="check">\u2713</span>' : '<span class="cross">\u2717</span>'}</span></div>
    </div>
    <div class="detail-actions">${actionBtn}</div>`;

    if (p.claudeMd) body += `<div class="detail-section"><div class="detail-subtitle">CLAUDE.md</div><pre class="code-block">${escHtml(p.claudeMd)}</pre></div>`;
    if (p.localSettings) body += `<div class="detail-section"><div class="detail-subtitle">settings.local.json</div><pre class="code-block">${escHtml(JSON.stringify(p.localSettings, null, 2))}</pre></div>`;
    showDetailPanel(`\u273B ${name}`, body);
  } catch (e) {
    showDetailPanel(`\u273B ${name}`, `<span class="cross">Error: ${e.message}</span>`);
  }
}

// ── Session Detail ───────────────────────────────────────────────────────

async function showSessionDetail(id) {
  showDetailPanel(`Session ${id.slice(0, 8)}`, '<div class="dim">Loading...</div>');
  try {
    const res = await fetch(`api/sessions/${encodeURIComponent(id)}`);
    const s = await res.json();
    if (s.error) { showDetailPanel('Session', `<span class="cross">${s.error}</span>`); return; }

    const st = s.stats || {};
    const model = st.model || s.model || '';
    const modelFamily = getModelFamily(model);
    const modelBadge = model ? `<span class="model-badge model-badge-${modelFamily}">${model.replace(/^claude-/, '')}</span>` : '';
    const started = s.created || s.started;
    const ended = s.modified || s.ended;

    let body = `<div class="detail-section">
      <div class="kv"><span class="k">ID</span><span class="v dim">${s.id}</span></div>
      <div class="kv"><span class="k">Project</span><span class="v">${s.project || '?'}</span></div>
      ${s.projectPath ? `<div class="kv"><span class="k">Path</span><span class="v dim">${s.projectPath}</span></div>` : ''}
      <div class="kv"><span class="k">Machine</span><span class="v dim">${s.machine || '?'}</span></div>
      ${model ? `<div class="kv"><span class="k">Model</span><span class="v">${modelBadge}</span></div>` : ''}
      <div class="kv"><span class="k">Messages</span><span class="v">${st.messageCount || s.messages || '\u2014'}</span></div>
      <div class="kv"><span class="k">Started</span><span class="v dim">${started ? formatDateWithAgo(started) : '\u2014'}</span></div>
      ${ended ? `<div class="kv"><span class="k">Ended</span><span class="v dim">${formatDateWithAgo(ended)}</span></div>` : ''}
      ${started && ended ? `<div class="kv"><span class="k">Duration</span><span class="v">${timeDiff(started, ended)}</span></div>` : ''}
      ${s.prompt ? `<div class="kv"><span class="k">Prompt</span><span class="v dim">${escHtml(s.prompt).slice(0, 150)}</span></div>` : ''}
    </div>`;

    if (st.inputTokens || st.estimatedCost || st.toolUseCount) {
      body += '<div class="detail-section"><div class="detail-subtitle">Usage</div><div class="token-grid">';
      if (st.inputTokens != null) body += `<div class="token-item"><span class="token-key">Input</span><span class="token-val">${formatNumber(st.inputTokens)}</span></div>`;
      if (st.outputTokens != null) body += `<div class="token-item"><span class="token-key">Output</span><span class="token-val">${formatNumber(st.outputTokens)}</span></div>`;
      if (st.cacheWriteTokens) body += `<div class="token-item"><span class="token-key">Cache W</span><span class="token-val">${formatNumber(st.cacheWriteTokens)}</span></div>`;
      if (st.cacheReadTokens) body += `<div class="token-item"><span class="token-key">Cache R</span><span class="token-val">${formatNumber(st.cacheReadTokens)}</span></div>`;
      if (st.totalTokens) body += `<div class="token-item"><span class="token-key">Total</span><span class="token-val" style="color:var(--cyan)">${formatNumber(st.totalTokens)}</span></div>`;
      body += '</div>';
      if (st.estimatedCost != null) body += `<div class="kv" style="margin-top:4px"><span class="k">Cost</span><span class="v" style="color:var(--yellow);font-weight:600">${formatCost(st.estimatedCost)}</span></div>`;
      if (st.toolUseCount != null) body += `<div class="kv"><span class="k">Tools</span><span class="v">${st.toolUseCount}</span></div>`;
      body += '</div>';
    }

    if (s.log) body += `<div class="detail-section"><div class="detail-subtitle">Session Log</div><pre class="code-block">${escHtml(s.log)}</pre></div>`;
    body += `<div class="detail-section"><button class="btn btn-primary" onclick="loadRawSessionLog('${esc(id)}',this)">View Raw Log</button></div>`;
    showDetailPanel(`Session ${id.slice(0, 8)}`, body);
  } catch (e) {
    showDetailPanel('Session', `<span class="cross">Error: ${e.message}</span>`);
  }
}

async function loadRawSessionLog(id, btn) {
  if (btn) { btn.disabled = true; btn.textContent = '\u273B Loading...'; }
  try {
    const res = await fetch(`api/sessions/${encodeURIComponent(id)}/raw`);
    const data = await res.json();
    if (data.error) { if (btn) { btn.textContent = 'View Raw Log'; btn.disabled = false; } showToast(`Failed: ${data.error}`, 'error'); return; }
    const raw = typeof data.raw === 'string' ? data.raw : JSON.stringify(data.raw, null, 2);
    const section = btn.closest('.detail-section');
    section.innerHTML = `<div class="detail-subtitle">Raw Conversation (JSONL)</div><pre class="code-block" style="max-height:600px">${escHtml(raw)}</pre>`;
  } catch (e) {
    if (btn) { btn.textContent = 'View Raw Log'; btn.disabled = false; }
    showToast(`Error: ${e.message}`, 'error');
  }
}

async function showVaultNote(dir, name) {
  showDetailPanel(`${dir}/${name}`, '<div class="dim">Loading...</div>');
  try {
    const res = await fetch(`api/vault/note/${encodeURIComponent(dir)}/${encodeURIComponent(name)}`);
    const note = await res.json();
    if (note.error) { showDetailPanel(name, `<span class="cross">${note.error}</span>`); return; }
    showDetailPanel(`${dir}/${name}`, `
      <div class="detail-section"><div class="kv"><span class="k">Modified</span><span class="v dim">${formatDateWithAgo(note.mtime)}</span></div></div>
      <div class="detail-section"><pre class="code-block">${escHtml(note.content)}</pre></div>
    `);
  } catch (e) {
    showDetailPanel(name, `<span class="cross">Error: ${e.message}</span>`);
  }
}

async function showRemoteDetail(host) {
  showDetailPanel(`\u273B ${host}`, '<div class="dim">Loading...</div>');
  const fleet = state.fleet || { remote: [] };
  const h = fleet.remote.find(r => r.host === host);
  if (!h) { showDetailPanel(`\u273B ${host}`, '<span class="cross">Host not found</span>'); return; }

  const connectStr = `${h.user || '?'}@${h.hostname || h.host}`;
  let body = `<div class="detail-section">
    <div class="kv"><span class="k">Host</span><span class="v">${h.host}</span></div>
    <div class="kv"><span class="k">Connect</span><span class="v dim">${connectStr}</span></div>
    <div class="kv"><span class="k">Status</span><span class="v">${h.reachable ? '<span class="check">reachable</span>' : '<span class="cross">unreachable</span>'}</span></div>
    ${h.claude_bin && h.claude_bin !== 'none' ? `<div class="kv"><span class="k">Claude</span><span class="v dim">${h.claude_bin}</span></div>` : ''}
    ${h.has_brain_mcp ? '<div class="kv"><span class="k">Brain MCP</span><span class="v check">\u2713</span></div>' : ''}
  </div>`;

  if (h.reachable) {
    body += `<div class="detail-actions">
      <button class="btn btn-enroll" onclick="remoteEnroll('${esc(h.host)}');closeDetailPanel();">Enroll</button>
      <button class="btn btn-primary" onclick="remoteSync('${esc(h.host)}');closeDetailPanel();">Sync</button>
      <button class="btn btn-unenroll" onclick="remotePurge('${esc(h.host)}');closeDetailPanel();">Purge</button>
    </div>`;
  }

  if (h.projects && h.projects.length > 0) {
    body += `<div class="detail-section"><div class="detail-subtitle">Projects (${h.projects.length})</div>
      ${h.projects.map(p => `<div class="kv"><span class="k project-name">${escHtml(p.name)}</span><span class="v">${p.enrolled ? '<span class="check">\u2713</span>' : '<span class="dim">not enrolled</span>'}</span></div>`).join('')}
    </div>`;
  }

  showDetailPanel(`\u273B ${host}`, body);
}

// ── Interactive Actions ──────────────────────────────────────────────────

async function enrollProject(name) {
  const btn = event?.target;
  if (btn) { btn.disabled = true; btn.textContent = '\u273B'; }
  try {
    const res = await fetch(`api/fleet/enroll/${encodeURIComponent(name)}`, { method: 'POST' });
    const data = await res.json();
    if (data.error) { showToast(`Failed: ${data.error}`, 'error'); return; }
    showToast(`Enrolled: ${name}`, 'ok');
    await loadDashboard();
  } catch (e) { showToast(`Error: ${e.message}`, 'error'); }
}

async function unenrollProject(name) {
  if (!confirm(`Unenroll ${name}?`)) return;
  try {
    const res = await fetch(`api/fleet/unenroll/${encodeURIComponent(name)}`, { method: 'POST' });
    const data = await res.json();
    if (data.error) { showToast(`Failed: ${data.error}`, 'error'); return; }
    showToast(`Unenrolled: ${name}`, 'ok');
    await loadDashboard();
  } catch (e) { showToast(`Error: ${e.message}`, 'error'); }
}

async function remoteEnroll(host) {
  showToast(`Enrolling ${host}...`, 'ok');
  try {
    const res = await fetch(`api/remote/enroll/${encodeURIComponent(host)}`, { method: 'POST' });
    const data = await res.json();
    if (data.error) { showToast(`Failed: ${data.error}`, 'error'); return; }
    showToast(`Enrolled ${host}`, 'ok');
    await loadDashboard();
  } catch (e) { showToast(`Error: ${e.message}`, 'error'); }
}

async function remoteSync(host) {
  showToast(`Syncing ${host}...`, 'ok');
  try {
    const res = await fetch(`api/remote/sync/${encodeURIComponent(host)}`, { method: 'POST' });
    const data = await res.json();
    if (data.error) { showToast(`Failed: ${data.error}`, 'error'); return; }
    showToast(`Synced ${host}`, 'ok');
    let body = `<div class="detail-section"><div class="kv"><span class="k">Status</span><span class="v check">synced</span></div></div>`;
    if (data.output) body += `<div class="detail-section"><div class="detail-subtitle">Output</div><pre class="code-block">${escHtml(data.output)}</pre></div>`;
    showDetailPanel(`\u273B ${host}`, body);
    await loadDashboard();
  } catch (e) { showToast(`Error: ${e.message}`, 'error'); }
}

async function remotePurge(host) {
  if (!confirm(`Purge ALL Claude Code traces from ${host}? Irreversible.`)) return;
  try {
    const res = await fetch(`api/remote/purge/${encodeURIComponent(host)}`, { method: 'POST' });
    const data = await res.json();
    if (data.error) { showToast(`Failed: ${data.error}`, 'error'); return; }
    showToast(`Purged ${host}`, 'ok');
    await loadDashboard();
  } catch (e) { showToast(`Error: ${e.message}`, 'error'); }
}

async function remoteActivate(host) {
  showToast(`Activating VantaBrain on ${host}...`, 'ok');
  try {
    const res = await fetch(`api/remote/activate/${encodeURIComponent(host)}`, { method: 'POST' });
    const data = await res.json();
    if (data.error) { showToast(`Failed: ${data.error}`, 'error'); return; }
    showToast(`VantaBrain activated on ${host}`, 'ok');
    await loadDashboard();
  } catch (e) { showToast(`Error: ${e.message}`, 'error'); }
}

async function pingHost(host, el) {
  if (el) { el.disabled = true; el.textContent = '\u273B'; }
  try {
    const res = await fetch(`api/remote/ping/${encodeURIComponent(host)}`, { method: 'POST' });
    const data = await res.json();
    showToast(data.reachable ? `${host}: reachable` : `${host}: unreachable`, data.reachable ? 'ok' : 'error');
    await loadDashboard();
  } catch (e) { showToast(`Failed: ${e.message}`, 'error'); }
  if (el) { el.disabled = false; el.textContent = 'Ping'; }
}

function toggleFleetNoise() { fleetShowNoise = !fleetShowNoise; loadDashboard(); }
function setSessionSort(col) {
  if (sessionSort === col) sessionSortDir = sessionSortDir === 'desc' ? 'asc' : 'desc';
  else { sessionSort = col; sessionSortDir = 'desc'; }
  sessionPage = 0; loadDashboard();
}
function setSessionPage(page) { sessionPage = page; loadDashboard(); }
function setSessionFilter(f) { sessionFilter = f; sessionPage = 0; loadDashboard(); }

// ── Toast ────────────────────────────────────────────────────────────────

function showToast(msg, type) {
  let c = $('#toast-container');
  if (!c) { c = document.createElement('div'); c.id = 'toast-container'; document.body.appendChild(c); }
  const t = document.createElement('div');
  t.className = `toast toast-${type || 'ok'}`;
  t.textContent = msg;
  c.appendChild(t);
  setTimeout(() => t.classList.add('show'), 10);
  setTimeout(() => { t.classList.remove('show'); setTimeout(() => t.remove(), 300); }, 3000);
}

// ── Status Bar & Auto Sync ───────────────────────────────────────────────

function updateStatusBar(steps) {
  const bar = document.getElementById('status-bar');
  bar.classList.add('active');
  bar.innerHTML = '<div style="font-weight:600;margin-bottom:2px;color:var(--cyan);font-size:10px">\u273B Auto Sync</div>' +
    steps.map(s => {
      const icon = s.state === 'done' ? '\u2713' : s.state === 'fail' ? '\u2717' : s.state === 'running' ? '<span class="spinner">\u273B</span>' : '\u00B7';
      return `<div class="status-step ${s.state}"><span class="step-icon">${icon}</span> ${s.label}${s.detail ? ` <span class="dim">\u2014 ${s.detail}</span>` : ''}</div>`;
    }).join('');
}

function hideStatusBar() {
  setTimeout(() => { document.getElementById('status-bar').classList.remove('active'); }, 5000);
}

async function doAutoSync() {
  const btn = document.getElementById('btn-auto');
  btn.disabled = true; btn.textContent = '\u273B Working...';

  const steps = [
    { id: 'scan', label: 'Scanning fleet', state: 'pending', detail: '' },
    { id: 'enroll', label: 'Enrolling projects', state: 'pending', detail: '' },
    { id: 'rescan', label: 'Updating inventory', state: 'pending', detail: '' },
    { id: 'harvest', label: 'Harvesting sessions', state: 'pending', detail: '' },
    { id: 'vault_sync', label: 'Syncing vault', state: 'pending', detail: '' },
    { id: 'daemon', label: 'Starting daemon', state: 'pending', detail: '' },
  ];

  function setStep(id, state, detail) {
    const s = steps.find(s => s.id === id);
    if (s) { s.state = state; if (detail !== undefined) s.detail = detail; }
    updateStatusBar(steps);
  }

  try {
    setStep('scan', 'running', 'discovering...');
    const res = await fetch('api/auto-sync', { method: 'POST' });
    const data = await res.json();
    for (const step of data.steps || []) {
      const id = step.step === 'scan' ? 'scan' : step.step === 'enroll' ? 'enroll' : step.step === 'rescan' ? 'rescan' : step.step === 'harvest' ? 'harvest' : step.step === 'vault_sync' ? 'vault_sync' : step.step === 'start_live' ? 'daemon' : null;
      if (id) setStep(id, step.ok ? 'done' : 'fail', step.detail || '');
    }
    if (data.ok && data.summary) showToast(`Synced: ${data.summary.enrolled}/${data.summary.projects} enrolled`, 'ok');
    else if (!data.ok) showToast(`Partial sync`, 'error');
    await loadDashboard();
  } catch (e) {
    steps.forEach(s => { if (s.state === 'pending' || s.state === 'running') s.state = 'fail'; });
    updateStatusBar(steps);
    showToast(`Auto sync failed: ${e.message}`, 'error');
  }

  btn.disabled = false; btn.textContent = '\u273B Auto Sync';
  hideStatusBar();
}

async function doAction(url, method, btnId) {
  const btn = document.getElementById(btnId);
  const orig = btn?.textContent;
  if (btn) { btn.disabled = true; btn.textContent = '\u273B ...'; }
  try {
    const res = await fetch(url, { method });
    if (!res.ok) { const d = await res.json().catch(() => ({})); showToast(d.error || 'Failed', 'error'); }
    await loadDashboard();
  } catch (e) { showToast(e.message, 'error'); }
  if (btn) { btn.disabled = false; btn.textContent = orig; }
}

function doScan() { doAction('/api/fleet/scan', 'POST', 'btn-scan'); }
function doScanRemote() { doAction('/api/fleet/scan-remote', 'POST', 'btn-scan-remote'); }
function doEnroll() { doAction('/api/fleet/enroll', 'POST', 'btn-enroll'); }
function doLiveStart() { doAction('/api/live/start', 'POST', 'btn-live-start'); }
function doLiveStop() { doAction('/api/live/stop', 'POST', 'btn-live-stop'); }

async function doKillRogues() {
  const btn = document.getElementById('btn-kill');
  const orig = btn?.textContent;
  if (btn) { btn.disabled = true; btn.textContent = '\u273B Hunting...'; }
  try {
    const statusRes = await fetch('api/web/status');
    const status = await statusRes.json();
    const rogueCount = status.processes.filter(p => !p.isMe).length;
    const roguePortCount = status.ports.filter(p => !p.isMe).length;
    if (rogueCount === 0 && roguePortCount === 0) { showToast('No rogue servers found', 'ok'); if (btn) { btn.disabled = false; btn.textContent = orig; } return; }
    if (!confirm(`Found ${rogueCount} rogue process(es). Kill them?`)) { if (btn) { btn.disabled = false; btn.textContent = orig; } return; }
    const killRes = await fetch('api/web/kill', { method: 'POST' });
    const killData = await killRes.json();
    showToast(`Killed ${killData.killed.length} rogue(s)`, 'ok');
  } catch (e) { showToast(`Failed: ${e.message}`, 'error'); }
  if (btn) { btn.disabled = false; btn.textContent = orig; }
}

async function doHarvest() {
  try {
    showToast('Harvesting sessions...', 'ok');
    const res = await fetch('api/harvest-sessions', { method: 'POST' });
    const data = await res.json();
    if (data.error) { showToast(`Failed: ${data.error}`, 'error'); return; }
    showToast(`Harvested ${data.harvested || 0} sessions`, 'ok');
    await loadDashboard();
  } catch (e) { showToast(`Error: ${e.message}`, 'error'); }
}

// ── Main Data Fetcher ────────────────────────────────────────────────────

const ALL_PANEL_IDS = ['stats', 'machines', 'brain', 'models', 'activity', 'daemon', 'fleet', 'sessions', 'remote', 'vault', 'insults'];

async function loadDashboard() {
  try {
    const [status, vault, stats, machines, brain, insults] = await Promise.all([
      fetch('api/status').then(r => r.json()).catch(() => null),
      fetch('api/vault/recent').then(r => r.json()).catch(() => []),
      fetch('api/stats').then(r => r.json()).catch(() => null),
      fetch('api/machines').then(r => r.json()).catch(() => []),
      fetch('api/brain').then(r => r.json()).catch(() => null),
      fetch('api/insults').then(r => r.json()).catch(() => null),
    ]);

    state = { ...(status || {}), vault, stats };
    localMachine = ((status && status.localMachine) || '').replace('.local', '');

    renderDaemonBadge(status && status.daemon, status && status.mode);
    renderMachinesBadge(machines);
    renderLayoutPicker();

    const sessions = (status && status.sessions) || { active: 0, stale: 0, completed: 0, list: [] };
    const fleet = (status && status.fleet) || { local: [], remote: [] };

    const safe = (fn) => { try { return fn(); } catch (e) { console.error(e); return '<span class="cross">Render error</span>'; } };

    // Render panel content
    const panelContent = {
      stats: safe(() => renderStatsPanel(stats, brain)),
      machines: safe(() => renderMachinesPanel(machines, stats, fleet.remote || [])),
      brain: safe(() => renderBrainPanel(brain)),
      models: safe(() => renderModelsPanel(stats)),
      activity: safe(() => renderActivityPanel(stats)),
      daemon: safe(() => renderDaemonPanel(status && status.daemon, status && status.git)),
      fleet: safe(() => renderFleetPanel(fleet)),
      sessions: safe(() => renderSessionsPanel(sessions)),
      remote: safe(() => renderRemotePanel(fleet)),
      vault: safe(() => renderSidebarPanel(vault, brain)),
      insults: safe(() => renderInsultsPanel(insults)),
    };

    // Build dashboard HTML dynamically
    const dashboard = document.getElementById('dashboard');
    const layoutConfig = LAYOUTS[dashLayout] || LAYOUTS.grid;
    const visiblePanels = ALL_PANEL_IDS
      .filter(id => !hiddenPanels.has(id) && layoutConfig.rows[id])
      .map(id => ({ id, row: layoutConfig.rows[id] }));

    // Group by row
    const rows = {};
    for (const p of visiblePanels) {
      if (!rows[p.row]) rows[p.row] = [];
      rows[p.row].push(p);
    }

    let html = '';
    for (const rowNum of Object.keys(rows).sort()) {
      const rowPanels = rows[rowNum];
      const count = rowPanels.length;
      // Dynamic column sizing: each panel gets equal share
      const colStyle = `grid-template-columns: repeat(${count}, 1fr)`;
      html += `<div class="dash-row" style="display:grid;${colStyle};gap:3px">`;
      for (const p of rowPanels) {
        const hideBtn = `<button class="btn btn-sm panel-hide-btn" onclick="event.stopPropagation();togglePanel('${p.id}')" title="Hide">\u2715</button>`;
        // Inject hide button into the panel title
        let content = panelContent[p.id] || '';
        // Add hide button before close of title-right span
        content = content.replace(
          /<\/span><\/div><div class="panel-body">/,
          ` ${hideBtn}</span></div><div class="panel-body">`
        );
        const popClass = (p.id === 'fleet' && fleetPopped) || (p.id === 'insults' && ragePopped) ? ' panel-popout' : '';
        html += `<div class="panel${popClass}" id="panel-${p.id}">${content}</div>`;
      }
      html += '</div>';
    }

    // Chat bar above dashboard
    const statusBar = document.getElementById('status-bar');
    if (statusBar) statusBar.innerHTML = renderChatBar(brain);

    dashboard.innerHTML = html;

    // Hidden bar
    const hiddenBar = document.getElementById('hidden-bar');
    if (hiddenBar) hiddenBar.innerHTML = renderHiddenBar();
  } catch (e) {
    console.error('Dashboard load failed:', e);
  }
}

// ── Keyboard Shortcuts ───────────────────────────────────────────────────

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (overlayState.chat === 'full' || overlayState.log === 'full') {
      closeFullOverlay();
    } else {
      closeDetailPanel();
    }
  }
  if (e.key === 'r' && !e.metaKey && !e.ctrlKey && document.activeElement === document.body) {
    loadDashboard();
    showToast('Refreshed', 'ok');
  }
});

// ── Init ─────────────────────────────────────────────────────────────────

loadDashboard();
setInterval(loadDashboard, 30000);
