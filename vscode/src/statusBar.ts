import * as vscode from 'vscode';
import * as api from './api';

let statusItem: vscode.StatusBarItem;
let interval: NodeJS.Timeout | undefined;

let prepCache: { cwd: string; data: any; ts: number } | null = null;
const PREP_TTL_MS = 5 * 60 * 1000;

export function createStatusBar(context: vscode.ExtensionContext): vscode.StatusBarItem {
  statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
  statusItem.command = 'vantabrain.openDashboard';
  context.subscriptions.push(statusItem);
  statusItem.show();

  update();

  const refreshSec = vscode.workspace.getConfiguration('vantabrain').get('refreshInterval', 30);
  interval = setInterval(update, refreshSec * 1000);
  context.subscriptions.push({ dispose: () => { if (interval) { clearInterval(interval); } } });

  return statusItem;
}

async function update() {
  try {
    const online = await api.ping();
    if (!online) {
      statusItem.text = '⬡ VantaBrain';
      statusItem.color = '#666666';
      statusItem.backgroundColor = undefined;
      statusItem.tooltip = 'VantaBrain — offline\nStart: vantabrain web start';
      return;
    }

    const cwd = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '';

    let prep: any = null;
    const now = Date.now();
    if (cwd) {
      if (prepCache && prepCache.cwd === cwd && now - prepCache.ts < PREP_TTL_MS) {
        prep = prepCache.data;
      } else {
        prep = await api.sessionPrepCheck(cwd).catch(() => null);
        if (prep) { prepCache = { cwd, data: prep, ts: now }; }
      }
    }

    const [machines, stats, brain, plugins] = await Promise.all([
      api.getMachines().catch(() => []),
      api.getStats().catch(() => null),
      api.getBrain().catch(() => null),
      api.getPlugins().catch(() => null),
    ]);

    // ── Single clean label ──────────────────────────────────
    statusItem.text = '⬢ VantaBrain';
    statusItem.color = '#88ffaa';
    statusItem.backgroundColor = undefined;

    // ── Rich tooltip with all the detail ────────────────────
    const machineCount = machines.length;
    const activeSessions = brain?.activeSessions?.length || 0;
    const totalSessions = stats?.totalSessions || 0;
    const cost = stats?.totalEstimatedCost ? `$${Number(stats.totalEstimatedCost).toFixed(0)}` : '';
    const wsName = vscode.workspace.workspaceFolders?.[0]?.name || '';

    const enabledPlugins: string[] = plugins?.enabled
      ? Object.entries(plugins.enabled).filter(([, v]) => v).map(([k]) => k.split('@')[0])
      : [];
    const pluginCount = enabledPlugins.length;
    const prepBytes = prep?.stats?.contextBytes || 0;
    const prepOk = prep?.ok && prepBytes > 0;
    const hasNote = prep?.stats?.hasProjectNote ? '\\u2713' : '\\u2717';
    const recentSessions = prep?.stats?.recentSessions || 0;

    const lines: string[] = [
      '### ⬢ VantaBrain — Online',
      '',
      `| | |`,
      `|---|---|`,
      `| Machines | ${machineCount} |`,
      `| Active sessions | ${activeSessions} |`,
      `| Total sessions | ${totalSessions} |`,
    ];
    if (cost) { lines.push(`| Estimated cost | ${cost} |`); }
    if (wsName) { lines.push(`| Workspace | ${wsName} |`); }

    if (brain?.vault) {
      const total = Object.values(brain.vault as Record<string, number>).reduce((a, b) => a + b, 0);
      lines.push(`| Vault notes | ${total} |`);
    }
    if (brain?.learningLoop?.lastSync?.synced_at) {
      lines.push(`| Last sync | ${timeAgo(brain.learningLoop.lastSync.synced_at)} |`);
    }

    lines.push('', '---', '');

    if (prepOk) {
      lines.push(`**Brain context**: ${(prepBytes / 1024).toFixed(1)}kb · ${recentSessions} recent sessions`);
    } else {
      lines.push('**Brain context**: unavailable');
    }
    lines.push(`**Plugins**: ${pluginCount} active`);

    lines.push('', '---', '', '*Click to open dashboard*');

    const tip = new vscode.MarkdownString(lines.join('\n'));
    tip.isTrusted = true;
    tip.supportThemeIcons = true;
    statusItem.tooltip = tip;
  } catch {
    statusItem.text = '⬡ VantaBrain';
    statusItem.color = '#666666';
    statusItem.backgroundColor = undefined;
    statusItem.tooltip = 'VantaBrain — error reaching dashboard';
  }
}

function timeAgo(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) { return 'just now'; }
  if (mins < 60) { return `${mins}m ago`; }
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) { return `${hrs}h ago`; }
  return `${Math.floor(hrs / 24)}d ago`;
}

export function refresh() {
  update();
}
