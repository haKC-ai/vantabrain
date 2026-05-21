import * as vscode from 'vscode';
import * as api from '../api';

export class SessionsTreeProvider implements vscode.TreeDataProvider<SessionItem> {
  private _onDidChange = new vscode.EventEmitter<SessionItem | undefined>();
  readonly onDidChangeTreeData = this._onDidChange.event;

  refresh() { this._onDidChange.fire(undefined); }

  getTreeItem(el: SessionItem) { return el; }

  async getChildren(element?: SessionItem): Promise<SessionItem[]> {
    try {
      if (element) { return element.children || []; }

      const online = await api.ping();
      if (!online) {
        return [new SessionItem('Dashboard Offline', 'Start the web server', 'circle-slash', 'error')];
      }

      const [sessionsResp, brain, stats] = await Promise.all([
        api.getSessions().catch(() => []),
        api.getBrain().catch(() => null),
        api.getStats().catch(() => null),
      ]);

      const sessions: any[] = Array.isArray(sessionsResp)
        ? sessionsResp
        : (sessionsResp as any)?.sessions || [];

      const items: SessionItem[] = [];

      // Active sessions from brain — rich detail
      const active = brain?.activeSessions || [];
      if (active.length > 0) {
        const activeChildren = active.map((s: any) => {
          const ago = s.modified ? timeAgo(s.modified) : '';
          const size = s.size ? formatSize(s.size) : '';
          const children: SessionItem[] = [];
          if (s.lastHuman) {
            children.push(new SessionItem(
              'Last prompt',
              truncate(s.lastHuman, 80),
              'comment'
            ));
          }
          if (s.lastAssistant) {
            children.push(new SessionItem(
              'Last response',
              truncate(s.lastAssistant, 80),
              'comment-discussion'
            ));
          }
          return new SessionItem(
            s.project || s.id || 'unknown',
            `${ago}${size ? ' · ' + size : ''}`,
            'pulse',
            'warning',
            children.length > 0 ? children : undefined
          );
        });
        items.push(new SessionItem(
          `${active.length} Active`,
          'Currently running sessions',
          'pulse',
          'warning',
          activeChildren
        ));
      }

      // All sessions with rich detail
      if (sessions.length > 0) {
        const recent = sessions.slice(0, 30);
        const recentChildren = recent.map((s: any) => {
          const date = s.created || s.started || s.modified || '';
          const ago = date ? timeAgo(date) : '';
          const parts: string[] = [];
          if (ago) { parts.push(ago); }
          if (s.machine) { parts.push(s.machine); }
          if (s.messages) { parts.push(`${s.messages} msgs`); }
          if (s.fileSize) { parts.push(formatSize(s.fileSize)); }
          if (s.source) { parts.push(`[${s.source}]`); }
          return new SessionItem(
            s.project || s.id || 'session',
            parts.join(' · '),
            s.status === 'active' ? 'pulse' : 'history'
          );
        });
        items.push(new SessionItem(
          `${sessions.length} Total Sessions`,
          `Showing latest ${recent.length}`,
          'history',
          undefined,
          recentChildren
        ));
      } else {
        items.push(new SessionItem('No sessions', 'No sessions recorded yet', 'info'));
      }

      // Cost breakdown by model
      const tokensByModel = stats?.tokensByModel;
      if (tokensByModel && typeof tokensByModel === 'object') {
        const costChildren = Object.entries(tokensByModel).map(([model, data]: [string, any]) => {
          const cost = data.estimatedCost ? `$${Number(data.estimatedCost).toFixed(2)}` : '$0';
          const sessCount = data.sessions || 0;
          const tokens = data.totalTokens ? formatTokens(data.totalTokens) : '0';
          return new SessionItem(
            model.replace('claude-', ''),
            `${cost} · ${sessCount} sessions · ${tokens} tokens`,
            'symbol-number'
          );
        });
        const totalCost = stats.totalEstimatedCost ? `$${Number(stats.totalEstimatedCost).toFixed(2)}` : '$0';
        items.push(new SessionItem(
          `Cost: ${totalCost}`,
          `${stats.totalProjects || 0} projects · ${stats.analyzedSessions || 0} analyzed`,
          'credit-card',
          undefined,
          costChildren
        ));
      }

      // Top projects
      const topProjects = stats?.mostActiveProjects;
      if (Array.isArray(topProjects) && topProjects.length > 0) {
        const projChildren = topProjects.slice(0, 10).map((p: any) =>
          new SessionItem(p.name, `${p.sessions} sessions`, 'folder')
        );
        items.push(new SessionItem(
          'Most Active Projects',
          `Top ${projChildren.length}`,
          'graph',
          undefined,
          projChildren
        ));
      }

      return items;
    } catch (e: any) {
      return [new SessionItem('Error', e.message, 'error', 'error')];
    }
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

function formatSize(bytes: number): string {
  if (bytes < 1024) { return `${bytes}B`; }
  if (bytes < 1048576) { return `${(bytes / 1024).toFixed(0)}KB`; }
  return `${(bytes / 1048576).toFixed(1)}MB`;
}

function formatTokens(n: number): string {
  if (n < 1000) { return String(n); }
  if (n < 1000000) { return `${(n / 1000).toFixed(0)}K`; }
  if (n < 1000000000) { return `${(n / 1000000).toFixed(1)}M`; }
  return `${(n / 1000000000).toFixed(1)}B`;
}

function truncate(s: string, max: number): string {
  if (!s) { return ''; }
  const clean = s.replace(/\n/g, ' ').trim();
  return clean.length > max ? clean.slice(0, max) + '...' : clean;
}

class SessionItem extends vscode.TreeItem {
  children?: SessionItem[];

  constructor(label: string, detail: string, icon: string, color?: string, children?: SessionItem[]) {
    super(label, children && children.length > 0
      ? vscode.TreeItemCollapsibleState.Collapsed
      : vscode.TreeItemCollapsibleState.None
    );
    this.description = detail;
    this.children = children;
    this.iconPath = new vscode.ThemeIcon(icon,
      color === 'ok' ? new vscode.ThemeColor('charts.green')
      : color === 'error' ? new vscode.ThemeColor('charts.red')
      : color === 'warning' ? new vscode.ThemeColor('charts.blue')
      : undefined
    );
  }
}
