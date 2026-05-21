import * as vscode from 'vscode';
import * as api from '../api';

export class SettingsTreeProvider implements vscode.TreeDataProvider<SettingsItem> {
  private _onDidChange = new vscode.EventEmitter<SettingsItem | undefined>();
  readonly onDidChangeTreeData = this._onDidChange.event;

  refresh() { this._onDidChange.fire(undefined); }

  getTreeItem(el: SettingsItem) { return el; }

  async getChildren(element?: SettingsItem): Promise<SettingsItem[]> {
    try {
      if (element) { return element.children || []; }

      const online = await api.ping();
      if (!online) {
        return [new SettingsItem('Dashboard Offline', 'Start the web server', 'circle-slash', 'error')];
      }

      const settings = await api.getSettings().catch(() => null);
      if (!settings) {
        return [new SettingsItem('No settings', 'Could not load settings', 'info')];
      }

      const items: SettingsItem[] = [];

      // Model settings
      const model = settings.model || settings.settings?.model;
      if (model) {
        items.push(new SettingsItem('Model', String(model), 'symbol-parameter'));
      }

      // Effort level
      const effort = settings.effortLevel || settings.settings?.effortLevel;
      if (effort) {
        items.push(new SettingsItem('Effort Level', String(effort), 'flame'));
      }

      // Permissions
      const perms = settings.permissions || settings.settings?.permissions;
      if (perms) {
        const permChildren: SettingsItem[] = [];
        if (perms.allow) {
          const allows = Array.isArray(perms.allow) ? perms.allow : Object.entries(perms.allow).flat();
          permChildren.push(new SettingsItem(
            `${allows.length} Allow Rules`,
            allows.slice(0, 5).join(', '),
            'check'
          ));
        }
        if (perms.deny) {
          const denies = Array.isArray(perms.deny) ? perms.deny : Object.entries(perms.deny).flat();
          permChildren.push(new SettingsItem(
            `${denies.length} Deny Rules`,
            denies.slice(0, 5).join(', '),
            'close'
          ));
        }
        items.push(new SettingsItem(
          'Permissions',
          `${permChildren.length} rule groups`,
          'shield',
          undefined,
          permChildren
        ));
      }

      // MCP servers
      const mcpServers = settings.mcpServers || settings.settings?.mcpServers;
      if (mcpServers && typeof mcpServers === 'object') {
        const serverNames = Object.keys(mcpServers);
        const serverChildren = serverNames.map(name => {
          const srv = mcpServers[name];
          const cmd = srv.command || '';
          return new SettingsItem(name, cmd, 'plug');
        });
        items.push(new SettingsItem(
          `${serverNames.length} MCP Servers`,
          serverNames.join(', '),
          'extensions',
          undefined,
          serverChildren
        ));
      }

      // Hooks
      const hooks = settings.hooks || settings.settings?.hooks;
      if (hooks && typeof hooks === 'object') {
        const hookNames = Object.keys(hooks);
        const hookChildren = hookNames.map(name => {
          const h = hooks[name];
          const count = Array.isArray(h) ? h.length : 1;
          return new SettingsItem(name, `${count} handler${count > 1 ? 's' : ''}`, 'zap');
        });
        items.push(new SettingsItem(
          `${hookNames.length} Hooks`,
          hookNames.join(', '),
          'zap',
          undefined,
          hookChildren
        ));
      }

      // Env
      const env = settings.env || settings.settings?.env;
      if (env && typeof env === 'object') {
        const envKeys = Object.keys(env);
        const envChildren = envKeys.map(key => {
          const val = String(env[key]);
          const masked = val.length > 30 ? val.slice(0, 27) + '...' : val;
          return new SettingsItem(key, masked, 'symbol-key');
        });
        items.push(new SettingsItem(
          `${envKeys.length} Env Vars`,
          envKeys.join(', '),
          'symbol-namespace',
          undefined,
          envChildren
        ));
      }

      if (items.length === 0) {
        items.push(new SettingsItem('No settings loaded', 'Check dashboard connection', 'info'));
      }

      return items;
    } catch (e: any) {
      return [new SettingsItem('Error', e.message, 'error', 'error')];
    }
  }
}

class SettingsItem extends vscode.TreeItem {
  children?: SettingsItem[];

  constructor(label: string, detail: string, icon: string, color?: string, children?: SettingsItem[]) {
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
