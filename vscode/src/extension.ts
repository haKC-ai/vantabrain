import * as vscode from 'vscode';
import * as api from './api';
import { createStatusBar, refresh as refreshStatusBar } from './statusBar';
import { StatusTreeProvider } from './trees/statusTree';
import { FleetTreeProvider } from './trees/fleetTree';
import { SessionsTreeProvider } from './trees/sessionsTree';
import { SettingsTreeProvider } from './trees/settingsTree';
import { LearningsTreeProvider } from './trees/learningsTree';
import { PluginsTreeProvider } from './trees/pluginsTree';
import { openHud } from './hud';
import { EnrollmentDecorationProvider } from './decorations';
// router status bar removed — consolidated into single VantaBrain item
import { registerRouterPanel } from './router-panel';

export function activate(context: vscode.ExtensionContext) {
  // Tree providers
  const statusTree = new StatusTreeProvider();
  const fleetTree = new FleetTreeProvider();
  const sessionsTree = new SessionsTreeProvider();
  const settingsTree = new SettingsTreeProvider();
  const learningsTree = new LearningsTreeProvider();
  const pluginsTree = new PluginsTreeProvider();

  context.subscriptions.push(
    vscode.window.registerTreeDataProvider('vantabrain.status', statusTree),
    vscode.window.registerTreeDataProvider('vantabrain.fleet', fleetTree),
    vscode.window.registerTreeDataProvider('vantabrain.sessions', sessionsTree),
    vscode.window.registerTreeDataProvider('vantabrain.settings', settingsTree),
    vscode.window.registerTreeDataProvider('vantabrain.learnings', learningsTree),
    vscode.window.registerTreeDataProvider('vantabrain.plugins', pluginsTree),
  );

  // File decorations — workspace folders show enrollment state
  const decorations = new EnrollmentDecorationProvider();
  context.subscriptions.push(
    vscode.window.registerFileDecorationProvider(decorations),
    { dispose: () => decorations.dispose() },
  );

  // Status bar
  createStatusBar(context);

  // Router — side-panel webview only (status bar consolidated)
  registerRouterPanel(context);

  // Commands
  context.subscriptions.push(
    vscode.commands.registerCommand('vantabrain.refresh', () => {
      statusTree.refresh();
      fleetTree.refresh();
      sessionsTree.refresh();
      settingsTree.refresh();
      learningsTree.refresh();
      pluginsTree.refresh();
      decorations.refresh();
      refreshStatusBar();
      vscode.window.setStatusBarMessage('VantaBrain refreshed', 2000);
    }),

    vscode.commands.registerCommand('vantabrain.openHud', () => {
      openHud(context);
    }),

    vscode.commands.registerCommand('vantabrain.togglePlugin', async (plugin: string, enable: boolean) => {
      try {
        await api.togglePlugin(plugin, enable);
        pluginsTree.refresh();
        refreshStatusBar();
        vscode.window.showInformationMessage(`${enable ? 'Enabled' : 'Disabled'} ${plugin.split('@')[0]}`);
      } catch (e: any) {
        vscode.window.showErrorMessage(`Toggle failed: ${e.message}`);
      }
    }),

    vscode.commands.registerCommand('vantabrain.installPlugin', async (plugin: string) => {
      try {
        await vscode.window.withProgress(
          { location: vscode.ProgressLocation.Notification, title: `Installing ${plugin.split('@')[0]}...` },
          async () => {
            await api.togglePlugin(plugin, true); // ensure enabled after install
          },
        );
        pluginsTree.refresh();
        refreshStatusBar();
      } catch (e: any) {
        vscode.window.showErrorMessage(`Install failed: ${e.message}`);
      }
    }),

    vscode.commands.registerCommand('vantabrain.showBrainContext', async () => {
      const cwd = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
      if (!cwd) {
        vscode.window.showWarningMessage('No workspace folder open');
        return;
      }
      try {
        const prep = await api.sessionPrepCheck(cwd);
        if (!prep || !prep.ok) {
          vscode.window.showErrorMessage('Brain context unavailable');
          return;
        }
        const doc = await vscode.workspace.openTextDocument({
          content: prep.additionalContext,
          language: 'markdown',
        });
        await vscode.window.showTextDocument(doc, { preview: true });
      } catch (e: any) {
        vscode.window.showErrorMessage(`Brain context error: ${e.message}`);
      }
    }),

    vscode.commands.registerCommand('vantabrain.openDashboard', () => {
      const url = vscode.workspace.getConfiguration('vantabrain').get('dashboardUrl', 'http://localhost:3300');
      vscode.env.openExternal(vscode.Uri.parse(url));
    }),

    vscode.commands.registerCommand('vantabrain.autoSync', async () => {
      try {
        vscode.window.withProgress(
          { location: vscode.ProgressLocation.Notification, title: 'VantaBrain: Syncing...' },
          async () => {
            await api.autoSync();
            statusTree.refresh();
            fleetTree.refresh();
            sessionsTree.refresh();
            settingsTree.refresh();
            learningsTree.refresh();
            decorations.refresh();
            refreshStatusBar();
          }
        );
      } catch (e: any) {
        vscode.window.showErrorMessage(`Sync failed: ${e.message}`);
      }
    }),

    vscode.commands.registerCommand('vantabrain.scanFleet', async () => {
      try {
        await vscode.window.withProgress(
          { location: vscode.ProgressLocation.Notification, title: 'VantaBrain: Scanning fleet...' },
          async () => {
            await api.scanFleet();
            fleetTree.refresh();
            decorations.refresh();
          }
        );
        vscode.window.showInformationMessage('Fleet scan complete');
      } catch (e: any) {
        vscode.window.showErrorMessage(`Scan failed: ${e.message}`);
      }
    }),

    vscode.commands.registerCommand('vantabrain.enrollProject', async () => {
      const folders = vscode.workspace.workspaceFolders;
      if (!folders || folders.length === 0) {
        vscode.window.showWarningMessage('No workspace folder open');
        return;
      }
      const name = folders[0].name;
      try {
        await api.enrollProject(name);
        fleetTree.refresh();
        decorations.refresh();
        vscode.window.showInformationMessage(`Enrolled: ${name}`);
      } catch (e: any) {
        vscode.window.showErrorMessage(`Enroll failed: ${e.message}`);
      }
    }),

    vscode.commands.registerCommand('vantabrain.enrollProjectByName', async (name: string, projPath?: string) => {
      const pick = await vscode.window.showInformationMessage(
        `Enroll ${name}?${projPath ? `\n${projPath}` : ''}`,
        { modal: false },
        'Enroll',
        'Open Folder',
        'Cancel',
      );
      if (pick === 'Cancel' || !pick) { return; }
      if (pick === 'Open Folder' && projPath) {
        await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(projPath), true);
        return;
      }
      try {
        await api.enrollProject(name);
        fleetTree.refresh();
        decorations.refresh();
        vscode.window.showInformationMessage(`Enrolled: ${name}`);
      } catch (e: any) {
        vscode.window.showErrorMessage(`Enroll failed: ${e.message}`);
      }
    }),

    vscode.commands.registerCommand('vantabrain.pushSettings', async () => {
      try {
        await vscode.window.withProgress(
          { location: vscode.ProgressLocation.Notification, title: 'VantaBrain: Pushing settings...' },
          async () => {
            const settings = await api.getSettings();
            await api.pushSettingsToDb(settings);
            settingsTree.refresh();
          }
        );
        vscode.window.showInformationMessage('Settings pushed to DB');
      } catch (e: any) {
        vscode.window.showErrorMessage(`Push failed: ${e.message}`);
      }
    }),

    vscode.commands.registerCommand('vantabrain.refreshStub', async (projPath: string, name?: string) => {
      const display = name || projPath;
      const confirm = await vscode.window.showWarningMessage(
        `Refresh CLAUDE.md stub for ${display}?`,
        { modal: false, detail: 'The current file will be backed up. Content below "## Project context" is preserved.' },
        'Refresh',
        'Cancel',
      );
      if (confirm !== 'Refresh') { return; }
      try {
        await vscode.window.withProgress(
          { location: vscode.ProgressLocation.Notification, title: `Refreshing ${display}...` },
          async () => {
            await api.refreshStubByPath(projPath);
            fleetTree.refresh();
            decorations.refresh();
            refreshStatusBar();
          },
        );
        vscode.window.showInformationMessage(`Refreshed stub: ${display}`);
      } catch (e: any) {
        vscode.window.showErrorMessage(`Refresh failed: ${e.message}`);
      }
    }),

    vscode.commands.registerCommand('vantabrain.refreshAllStubs', async () => {
      const confirm = await vscode.window.showWarningMessage(
        'Refresh ALL stale CLAUDE.md stubs across the fleet?',
        {
          modal: true,
          detail: 'Every stale project will have its CLAUDE.md rewritten as a vb-stub v1. Existing files are backed up. Content below "## Project context" is preserved in each.',
        },
        'Refresh All',
      );
      if (confirm !== 'Refresh All') { return; }
      try {
        await vscode.window.withProgress(
          { location: vscode.ProgressLocation.Notification, title: 'Refreshing all stale stubs...' },
          async () => {
            await api.refreshAllStubs();
            fleetTree.refresh();
            decorations.refresh();
            refreshStatusBar();
          },
        );
        vscode.window.showInformationMessage('All stale stubs refreshed');
      } catch (e: any) {
        vscode.window.showErrorMessage(`Bulk refresh failed: ${e.message}`);
      }
    }),

    vscode.commands.registerCommand('vantabrain.toggleSetting', async () => {
      const key = await vscode.window.showQuickPick(
        ['effortLevel', 'model'],
        { placeHolder: 'Select setting to change' }
      );
      if (!key) { return; }

      let options: string[];
      if (key === 'effortLevel') {
        options = ['low', 'medium', 'high'];
      } else if (key === 'model') {
        options = ['claude-opus-4-6', 'claude-sonnet-4-6', 'claude-haiku-4-5-20251001'];
      } else {
        return;
      }

      const value = await vscode.window.showQuickPick(options, { placeHolder: `Set ${key}` });
      if (!value) { return; }

      try {
        await api.setSingleKey(key, value);
        settingsTree.refresh();
        vscode.window.showInformationMessage(`${key} → ${value}`);
      } catch (e: any) {
        vscode.window.showErrorMessage(`Failed: ${e.message}`);
      }
    }),
  );
}

export function deactivate() {}
