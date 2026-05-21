import * as vscode from 'vscode';
import * as api from '../api';

export class LearningsTreeProvider implements vscode.TreeDataProvider<LearningItem> {
  private _onDidChange = new vscode.EventEmitter<LearningItem | undefined>();
  readonly onDidChangeTreeData = this._onDidChange.event;

  refresh() { this._onDidChange.fire(undefined); }

  getTreeItem(el: LearningItem) { return el; }

  async getChildren(element?: LearningItem): Promise<LearningItem[]> {
    try {
      if (element) { return element.children || []; }

      const online = await api.ping();
      if (!online) {
        return [new LearningItem('Dashboard Offline', '', 'circle-slash', 'error')];
      }

      const [brain, activity] = await Promise.all([
        api.getBrain().catch(() => null),
        api.getActivityLog().catch(() => []),
      ]);

      const items: LearningItem[] = [];

      // Vault breakdown
      const vault = brain?.vault;
      if (vault) {
        const total = Object.values(vault as Record<string, number>).reduce((a, b) => a + b, 0);
        const vaultChildren = Object.entries(vault).map(([category, count]) => {
          const icons: Record<string, string> = {
            sessions: 'history', learnings: 'lightbulb', projects: 'folder',
            errors: 'bug', references: 'book',
          };
          return new LearningItem(
            `${count} ${category}`,
            '',
            icons[category] || 'file'
          );
        });
        items.push(new LearningItem(
          `${total} Vault Notes`,
          '',
          'notebook',
          undefined,
          vaultChildren
        ));
      }

      // Learning loop stats
      const loop = brain?.learningLoop;
      if (loop) {
        items.push(new LearningItem(
          `${loop.globalLearnings || 0} Global Learnings`,
          loop.globalUpdated ? `updated ${timeAgo(loop.globalUpdated)}` : '',
          'mortar-board'
        ));
        items.push(new LearningItem(
          `${loop.registrySessions || 0} Registry Sessions`,
          '',
          'database'
        ));
      }

      // Kernel info
      const kernel = brain?.kernel;
      if (kernel) {
        items.push(new LearningItem(
          `${kernel.patterns || 0} Patterns`,
          kernel.rulesUpdated ? `rules updated ${timeAgo(kernel.rulesUpdated)}` : '',
          'symbol-event'
        ));
      }

      // Recent vault notes
      const notes = brain?.recentVaultNotes || [];
      if (notes.length > 0) {
        const noteChildren = notes.slice(0, 15).map((n: any) => {
          const ago = n.modified ? timeAgo(n.modified) : '';
          const name = n.name?.replace(/\.md$/, '') || 'untitled';
          const icon = name.startsWith('2026-') ? 'history'
            : name.includes('error') ? 'bug'
            : 'file-text';
          return new LearningItem(name, ago, icon);
        });
        items.push(new LearningItem(
          'Recent Notes',
          `${notes.length} latest`,
          'files',
          undefined,
          noteChildren
        ));
      }

      // Recent activity
      const activityEntries = Array.isArray(activity) ? activity : (activity as any)?.entries || [];
      if (activityEntries.length > 0) {
        const actChildren = activityEntries.slice(0, 15).map((a: any) => {
          const ago = a.time ? timeAgo(a.time) : '';
          const icons: Record<string, string> = {
            git: 'git-commit', sync: 'cloud-upload', live: 'pulse',
            session: 'terminal', harvest: 'package',
          };
          return new LearningItem(
            `${a.action || a.type}`,
            `${a.detail || ''} · ${a.machine || ''} · ${ago}`.trim(),
            icons[a.type] || 'circle-outline'
          );
        });
        items.push(new LearningItem(
          'Recent Activity',
          `${activityEntries.length} entries`,
          'timeline-open',
          undefined,
          actChildren
        ));
      }

      return items;
    } catch (e: any) {
      return [new LearningItem('Error', e.message, 'error', 'error')];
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

class LearningItem extends vscode.TreeItem {
  children?: LearningItem[];

  constructor(label: string, detail: string, icon: string, color?: string, children?: LearningItem[]) {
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
