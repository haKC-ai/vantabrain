import * as vscode from 'vscode';
import * as api from '../api';

export class StatusTreeProvider implements vscode.TreeDataProvider<StatusItem> {
  private _onDidChange = new vscode.EventEmitter<StatusItem | undefined>();
  readonly onDidChangeTreeData = this._onDidChange.event;

  refresh() { this._onDidChange.fire(undefined); }

  getTreeItem(el: StatusItem) { return el; }

  async getChildren(): Promise<StatusItem[]> {
    try {
      const online = await api.ping();
      if (!online) {
        return [new StatusItem('Dashboard Offline', 'Start the web server: vantabrain web start', 'circle-slash', 'error')];
      }

      const [stats, brain, machines] = await Promise.all([
        api.getStats().catch(() => null),
        api.getBrain().catch(() => null),
        api.getMachines().catch(() => []),
      ]);

      const items: StatusItem[] = [];

      // Connection
      items.push(new StatusItem(
        `Connected`,
        vscode.workspace.getConfiguration('vantabrain').get('dashboardUrl', 'http://localhost:3300'),
        'pass-filled', 'ok'
      ));

      // Machines
      items.push(new StatusItem(
        `${machines.length} Machines`,
        machines.map((m: any) => m.id).join(', '),
        'server-process'
      ));

      // Active sessions
      const active = brain?.activeSessions?.length || 0;
      items.push(new StatusItem(
        `${active} Active Sessions`,
        active > 0 ? brain.activeSessions.map((s: any) => s.project).join(', ') : 'No live sessions',
        active > 0 ? 'pulse' : 'circle-outline',
        active > 0 ? 'warning' : undefined
      ));

      // Totals
      items.push(new StatusItem(
        `${stats?.totalSessions || 0} Total Sessions`,
        `${stats?.totalProjects || 0} projects tracked`,
        'history'
      ));

      // Cost
      const cost = stats?.totalEstimatedCost;
      if (cost) {
        items.push(new StatusItem(
          `$${Number(cost).toFixed(2)} Estimated Cost`,
          'Total across all sessions',
          'credit-card'
        ));
      }

      // Vault
      const vault = brain?.vault;
      if (vault) {
        const total = Object.values(vault as Record<string, number>).reduce((a, b) => a + b, 0);
        items.push(new StatusItem(
          `${total} Vault Notes`,
          Object.entries(vault).map(([k, v]) => `${k}: ${v}`).join(', '),
          'notebook'
        ));
      }

      // Last sync
      const lastSync = brain?.lastSync;
      if (lastSync?.synced_at) {
        const ago = timeAgo(lastSync.synced_at);
        items.push(new StatusItem(
          `Last Sync: ${ago}`,
          `${lastSync.action || ''} — ${lastSync.detail || ''}`,
          'cloud-upload'
        ));
      }

      return items;
    } catch (e: any) {
      return [new StatusItem('Error', e.message, 'error', 'error')];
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

class StatusItem extends vscode.TreeItem {
  constructor(label: string, detail: string, icon: string, color?: string) {
    super(label, vscode.TreeItemCollapsibleState.None);
    this.description = detail;
    this.iconPath = new vscode.ThemeIcon(icon,
      color === 'ok' ? new vscode.ThemeColor('charts.green')
      : color === 'error' ? new vscode.ThemeColor('charts.red')
      : color === 'warning' ? new vscode.ThemeColor('charts.blue')
      : undefined
    );
  }
}
