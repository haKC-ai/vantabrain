import * as vscode from 'vscode';
import * as api from '../api';

type Node = vscode.TreeItem & { children?: Node[] };

export class PluginsTreeProvider implements vscode.TreeDataProvider<Node> {
  private _onDidChange = new vscode.EventEmitter<Node | undefined | void>();
  readonly onDidChangeTreeData = this._onDidChange.event;

  refresh(): void {
    this._onDidChange.fire();
  }

  getTreeItem(el: Node): vscode.TreeItem {
    return el;
  }

  async getChildren(parent?: Node): Promise<Node[]> {
    if (parent) { return parent.children || []; }

    let payload: any;
    try {
      payload = await api.getPlugins();
    } catch (e: any) {
      const err = new vscode.TreeItem('Plugins API error', vscode.TreeItemCollapsibleState.None);
      err.description = e.message;
      err.iconPath = new vscode.ThemeIcon('error');
      return [err];
    }

    if (!payload || !payload.ok) {
      const err = new vscode.TreeItem('No plugin data', vscode.TreeItemCollapsibleState.None);
      err.iconPath = new vscode.ThemeIcon('warning');
      return [err];
    }

    const { catalog, stats } = payload;
    const enabled = catalog.filter((p: any) => p.enabled);
    const installed = catalog.filter((p: any) => p.installed && !p.enabled);
    const available = catalog.filter((p: any) => !p.installed);

    const fmt = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(0)}k` : `${n}`);

    const buildPluginNode = (p: any): Node => {
      const item: Node = new vscode.TreeItem(p.name, vscode.TreeItemCollapsibleState.Collapsed);
      item.description = `${p.marketplace} · ${fmt(p.installs)} installs`;
      if (p.enabled) {
        item.iconPath = new vscode.ThemeIcon('pass-filled', new vscode.ThemeColor('charts.green'));
        item.contextValue = 'pluginEnabled';
      } else if (p.installed) {
        item.iconPath = new vscode.ThemeIcon('circle-outline', new vscode.ThemeColor('charts.yellow'));
        item.contextValue = 'pluginInstalled';
      } else {
        item.iconPath = new vscode.ThemeIcon('circle-large-outline');
        item.contextValue = 'pluginAvailable';
      }
      const children: Node[] = [];
      if (p.description) {
        const d = new vscode.TreeItem(p.description, vscode.TreeItemCollapsibleState.None);
        d.iconPath = new vscode.ThemeIcon('info');
        children.push(d);
      }
      const idItem = new vscode.TreeItem(`id: ${p.id}`, vscode.TreeItemCollapsibleState.None);
      idItem.iconPath = new vscode.ThemeIcon('symbol-key');
      children.push(idItem);
      const installsItem = new vscode.TreeItem(`installs: ${p.installs.toLocaleString()}`, vscode.TreeItemCollapsibleState.None);
      installsItem.iconPath = new vscode.ThemeIcon('cloud-download');
      children.push(installsItem);

      if (p.enabled) {
        const action = new vscode.TreeItem('disable', vscode.TreeItemCollapsibleState.None);
        action.iconPath = new vscode.ThemeIcon('debug-stop');
        action.command = { command: 'vantabrain.togglePlugin', title: 'Disable', arguments: [p.id, false] };
        children.push(action);
      } else if (p.installed) {
        const action = new vscode.TreeItem('enable', vscode.TreeItemCollapsibleState.None);
        action.iconPath = new vscode.ThemeIcon('play');
        action.command = { command: 'vantabrain.togglePlugin', title: 'Enable', arguments: [p.id, true] };
        children.push(action);
      } else {
        const action = new vscode.TreeItem('install', vscode.TreeItemCollapsibleState.None);
        action.iconPath = new vscode.ThemeIcon('cloud-download');
        action.command = { command: 'vantabrain.installPlugin', title: 'Install', arguments: [p.id] };
        children.push(action);
      }
      item.children = children;
      return item;
    };

    const summary = new vscode.TreeItem(
      `${stats.enabledCount} enabled · ${stats.installedCount} installed · ${stats.totalInMarketplaces} available`,
      vscode.TreeItemCollapsibleState.None,
    );
    summary.iconPath = new vscode.ThemeIcon('extensions');
    summary.tooltip = `Marketplaces: ${stats.marketplaceCount}`;

    const enabledHeader: Node = new vscode.TreeItem(
      `Enabled (${enabled.length})`,
      vscode.TreeItemCollapsibleState.Expanded,
    );
    enabledHeader.iconPath = new vscode.ThemeIcon('check-all', new vscode.ThemeColor('charts.green'));
    enabledHeader.children = enabled.map(buildPluginNode);

    const installedHeader: Node = new vscode.TreeItem(
      `Installed but disabled (${installed.length})`,
      vscode.TreeItemCollapsibleState.Collapsed,
    );
    installedHeader.iconPath = new vscode.ThemeIcon('circle-outline');
    installedHeader.children = installed.map(buildPluginNode);

    // Top 20 not-installed by popularity
    const topAvailable = available.slice(0, 20);
    const availableHeader: Node = new vscode.TreeItem(
      `Top available (${topAvailable.length} of ${available.length})`,
      vscode.TreeItemCollapsibleState.Collapsed,
    );
    availableHeader.iconPath = new vscode.ThemeIcon('cloud');
    availableHeader.children = topAvailable.map(buildPluginNode);

    return [summary, enabledHeader, installedHeader, availableHeader];
  }
}
