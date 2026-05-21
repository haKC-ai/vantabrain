import * as vscode from 'vscode';
import * as api from './api';

type Status = 'enrolled' | 'stale' | 'unenrolled' | 'unknown';

export class EnrollmentDecorationProvider implements vscode.FileDecorationProvider {
  private _onDidChange = new vscode.EventEmitter<vscode.Uri | vscode.Uri[] | undefined>();
  readonly onDidChangeFileDecorations = this._onDidChange.event;

  // Cache project path → status, refreshed on a fixed cadence
  private cache: Map<string, Status> = new Map();
  private interval: NodeJS.Timeout | undefined;

  constructor() {
    this.refresh();
    this.interval = setInterval(() => this.refresh(), 60_000);
  }

  dispose() {
    if (this.interval) { clearInterval(this.interval); }
    this._onDidChange.dispose();
  }

  async refresh() {
    if (!vscode.workspace.getConfiguration('vantabrain').get('fileDecorations', true)) {
      this.cache.clear();
      this._onDidChange.fire(undefined);
      return;
    }
    try {
      const fleet: any = await api.getFleet();
      const projects = fleet?.local || [];
      this.cache.clear();
      for (const p of projects) {
        if (!p?.path) { continue; }
        let status: Status = 'unenrolled';
        if (p.has_claude_md) {
          status = p.claude_md_current === false ? 'stale' : 'enrolled';
        }
        // Normalize trailing slash so URI lookups match
        const norm = p.path.replace(/\/$/, '');
        this.cache.set(norm, status);
      }
      this._onDidChange.fire(undefined);
    } catch {
      // Dashboard offline — clear cache so badges go away
      this.cache.clear();
      this._onDidChange.fire(undefined);
    }
  }

  provideFileDecoration(uri: vscode.Uri): vscode.FileDecoration | undefined {
    if (uri.scheme !== 'file') { return undefined; }
    const status = this.cache.get(uri.fsPath.replace(/\/$/, ''));
    if (!status) { return undefined; }
    if (status === 'enrolled') {
      return new vscode.FileDecoration(
        '●',
        'VantaBrain — enrolled',
        new vscode.ThemeColor('charts.green'),
      );
    }
    if (status === 'stale') {
      return new vscode.FileDecoration(
        '◐',
        'VantaBrain — stale CLAUDE.md (refresh stub)',
        new vscode.ThemeColor('charts.yellow'),
      );
    }
    if (status === 'unenrolled') {
      return new vscode.FileDecoration(
        '○',
        'VantaBrain — not enrolled',
        new vscode.ThemeColor('charts.foreground'),
      );
    }
    return undefined;
  }
}
