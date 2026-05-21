import * as vscode from 'vscode';
import * as api from '../api';

export class FleetTreeProvider implements vscode.TreeDataProvider<FleetItem> {
  private _onDidChange = new vscode.EventEmitter<FleetItem | undefined>();
  readonly onDidChangeTreeData = this._onDidChange.event;

  refresh() { this._onDidChange.fire(undefined); }

  getTreeItem(el: FleetItem) { return el; }

  async getChildren(element?: FleetItem): Promise<FleetItem[]> {
    try {
      if (element) { return element.children || []; }

      const online = await api.ping();
      if (!online) {
        return [new FleetItem('Dashboard Offline', 'Start the web server', 'circle-slash', 'error')];
      }

      const [machines, fleet, stats] = await Promise.all([
        api.getMachines().catch(() => []),
        api.getFleet().catch(() => null),
        api.getStats().catch(() => null),
      ]);

      const items: FleetItem[] = [];

      // Session counts per machine from stats
      const machineSessionMap: Record<string, string> = {};
      if (stats?.machines) {
        for (const m of stats.machines) {
          machineSessionMap[m.name] = m.sessions;
        }
      }

      // Machines section
      if (machines.length > 0) {
        const machineChildren = machines.map((m: any) => {
          const age = m.last_seen ? timeAgo(m.last_seen) : 'never';
          const platform = m.platform || '';
          const mem = m.total_mem || '';
          const sessions = machineSessionMap[m.id] || machineSessionMap[m.hostname] || '0';
          return new FleetItem(
            `${m.hostname || m.id}${m.is_local ? ' *' : ''}`,
            `${platform}/${m.arch || '?'} · ${m.cpus || '?'}c · ${mem} · ${sessions} sessions · ${age}`,
            m.is_local ? 'home' : 'server-process',
            'ok'
          );
        });
        items.push(new FleetItem(
          `${machines.length} Machines`,
          '',
          'server-environment',
          undefined,
          machineChildren
        ));
      }

      // Projects from fleet.local
      // Enrollment is defined by presence of CLAUDE.md — not git pre-commit hook.
      // A project can be enrolled without a hook (no git repo), and a project can
      // have a hook without being enrolled (legacy repos).
      const projects = fleet?.local || [];
      if (Array.isArray(projects) && projects.length > 0) {
        const enrolled = projects.filter((p: any) => p.has_claude_md);
        const unenrolled = projects.filter((p: any) => !p.has_claude_md);
        const stale = enrolled.filter((p: any) => p.claude_md_current === false);
        const missingHook = enrolled.filter((p: any) => p.is_git && !p.has_hook);

        if (enrolled.length > 0) {
          const enrolledChildren = enrolled.map((p: any) => {
            const extras: string[] = [];
            if (p.claude_md_current === false) { extras.push('stale'); }
            if (p.is_git) { extras.push(p.has_hook ? 'hook' : 'no hook'); }
            if (p.has_agents) { extras.push('agents'); }
            if (p.has_local_settings) { extras.push('local-settings'); }
            if (p.git_remote) { extras.push(shortRemote(p.git_remote)); }
            const color = p.claude_md_current === false ? 'warning' : 'ok';
            const item = new FleetItem(
              p.name,
              extras.join(' \u00b7 '),
              p.claude_md_current === false ? 'warning' : 'check',
              color,
            );
            item.contextValue = p.claude_md_current === false ? 'projectStale' : 'projectEnrolled';
            item.tooltip = p.path;
            // Click stale projects to refresh the stub
            if (p.claude_md_current === false) {
              item.command = {
                command: 'vantabrain.refreshStub',
                title: 'Refresh CLAUDE.md stub',
                arguments: [p.path, p.name],
              };
            }
            return item;
          });
          // Bulk-refresh entry at the top of the enrolled bucket when anything is stale
          if (stale.length > 0) {
            const refreshAll = new FleetItem(
              `Refresh all stale (${stale.length})`,
              'click to rewrite all stale CLAUDE.md stubs',
              'sync',
              'warning',
            );
            refreshAll.contextValue = 'refreshAllStubs';
            refreshAll.command = {
              command: 'vantabrain.refreshAllStubs',
              title: 'Refresh all stale stubs',
            };
            enrolledChildren.unshift(refreshAll);
          }
          items.push(new FleetItem(
            `${enrolled.length} Enrolled`,
            stale.length > 0 ? `${stale.length} stale` : '',
            'checklist',
            stale.length > 0 ? 'warning' : undefined,
            enrolledChildren,
          ));
        }

        if (unenrolled.length > 0) {
          const unenrolledChildren = unenrolled.map((p: any) => {
            const extras: string[] = [];
            if (p.is_git) { extras.push('git'); }
            if (p.has_settings) { extras.push('.claude'); }
            if (p.git_remote) { extras.push(shortRemote(p.git_remote)); }
            if (extras.length === 0) { extras.push('candidate'); }
            const item = new FleetItem(
              p.name,
              extras.join(' \u00b7 '),
              'circle-outline',
              'warning',
            );
            item.contextValue = 'projectUnenrolled';
            item.tooltip = p.path;
            item.command = {
              command: 'vantabrain.enrollProjectByName',
              title: 'Enroll this project',
              arguments: [p.name, p.path],
            };
            return item;
          });
          items.push(new FleetItem(
            `${unenrolled.length} Unenrolled`,
            'click to enroll',
            'circle-outline',
            'warning',
            unenrolledChildren,
          ));
        }

        if (missingHook.length > 0) {
          const hookChildren = missingHook.map((p: any) =>
            new FleetItem(p.name, p.path || '', 'git-commit', 'warning'),
          );
          items.push(new FleetItem(
            `${missingHook.length} Missing git hook`,
            'enrolled but no pre-commit',
            'git-commit',
            'warning',
            hookChildren,
          ));
        }
      } else {
        items.push(new FleetItem('No projects found', 'Run a fleet scan', 'info'));
      }

      // Last scan
      if (fleet?.last_scan) {
        items.push(new FleetItem(
          `Last Scan: ${timeAgo(fleet.last_scan)}`,
          `${fleet.machine || ''}`,
          'search'
        ));
      }

      return items;
    } catch (e: any) {
      return [new FleetItem('Error', e.message, 'error', 'error')];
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

function shortRemote(url: string): string {
  return url.replace(/^https?:\/\/(github\.com\/)?/, '').replace(/\.git$/, '');
}

class FleetItem extends vscode.TreeItem {
  children?: FleetItem[];

  constructor(label: string, detail: string, icon: string, color?: string, children?: FleetItem[]) {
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
