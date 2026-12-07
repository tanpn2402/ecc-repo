import { Inject, Injectable, OnModuleDestroy } from '@nestjs/common';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { APP_CONFIG } from '../config/config.module';
import type { AppConfig } from '../config/configuration';
import { AnalysisRepository } from '../analysis/analysis.repository';
import { FsDirsService } from '../analysis/fs-dirs.service';
import { FsWatchHub, type FsChange } from './fs-watch-hub';
import * as gitOps from './git-ops';
import { gitFiles, gitHeadContent, gitIgnored, gitStatus, type GitHeadContent } from './git-info';
import { WorkspaceFs, WsFsError, type FsEntry } from './workspace-fs';

export type TreeEntry = FsEntry & { ignored?: boolean };

/**
 * Code editor backend (docs/epics/EPIC-002-code-editor.md): builds a
 * WorkspaceFs for a workspace (+ thread) and owns the watch hub. The roots
 * are the workspace folder, and with a thread its cwd and extra folders,
 * each also required to be inside ANALYSIS_ROOTS.
 */
@Injectable()
export class WorkspaceFsService implements OnModuleDestroy {
  readonly hub: FsWatchHub;
  private sink: (clientIds: string[], change: FsChange) => void = () => undefined;
  private readonly trashDir: string;

  constructor(
    @Inject(APP_CONFIG) config: AppConfig,
    private readonly repo: AnalysisRepository,
    private readonly fsDirs: FsDirsService,
  ) {
    this.trashDir = path.join(config.analysis.eccHome, 'trash');
    this.hub = new FsWatchHub((ids, change) => this.sink(ids, change));
  }

  /** The gateway delivers watch events to its sockets. */
  setSink(fn: (clientIds: string[], change: FsChange) => void): void {
    this.sink = fn;
  }

  onModuleDestroy(): void {
    this.hub.close();
  }

  forWorkspace(workspaceId: number, sid?: string | null): WorkspaceFs {
    const ws = this.repo.getWorkspace(Number(workspaceId));
    if (!ws) throw new WsFsError(`No workspace ${workspaceId}`, 'not_found', 404);
    const roots = [ws.path];
    if (sid) {
      const t = this.repo.getThread(String(sid));
      if (!t || t.workspaceId !== ws.id) throw new WsFsError(`No thread ${sid} in this workspace`, 'not_found', 404);
      roots.unshift(t.cwd);
      roots.push(...(JSON.parse(t.addDirsJson || '[]') as string[]));
    }
    const allowed = roots.filter((r) => {
      try {
        return this.fsDirs.inside(fs.realpathSync(r));
      } catch {
        return false;
      }
    });
    return new WorkspaceFs(allowed, this.trashDir);
  }

  /** One folder level; no path = the roots. Entries git ignores are flagged, not hidden. */
  async tree(workspaceId: number, sid: string | null, dir?: string) {
    const wfs = this.forWorkspace(workspaceId, sid);
    if (!dir) {
      return {
        path: null,
        roots: wfs.roots,
        entries: wfs.roots.map((r) => ({ name: path.basename(r), path: r, type: 'dir' as const, size: 0, mtime: 0 })),
        truncated: false,
      };
    }
    const listing = wfs.list(dir);
    const ignored = await gitIgnored(listing.path, listing.entries.map((e) => e.path));
    const entries: TreeEntry[] = listing.entries.map((e) => (ignored.has(e.path) ? { ...e, ignored: true } : e));
    return { ...listing, roots: wfs.roots, entries };
  }

  async gitStatus(workspaceId: number, sid: string | null): Promise<Record<string, string>> {
    const wfs = this.forWorkspace(workspaceId, sid);
    const all = await Promise.all(wfs.roots.map((r) => gitStatus(r)));
    const out: Record<string, string> = {};
    for (const status of all) Object.assign(out, status);
    return out;
  }

  /** Repositories of the workspace with branch, staged and unstaged changes. */
  gitRepos(workspaceId: number, sid: string | null) {
    return gitOps.reposState(this.forWorkspace(workspaceId, sid).roots);
  }

  /** Runs one source-control command on a repository of the workspace. */
  async gitOp(workspaceId: number, sid: string | null, op: string, body: Record<string, unknown>) {
    const str = (v: unknown) => (typeof v === 'string' ? v : '');
    const root = await gitOps.checkRepo(this.forWorkspace(workspaceId, sid).roots, str(body.repo));
    const paths = Array.isArray(body.paths) ? body.paths.map(String) : [];
    switch (op) {
      case 'stage':
        await gitOps.stage(root, paths);
        return gitOps.repoState(root);
      case 'unstage':
        await gitOps.unstage(root, paths);
        return gitOps.repoState(root);
      case 'commit':
        return gitOps.commit(root, str(body.message), body.all === true);
      case 'pull':
        return gitOps.pull(root);
      case 'push':
        return gitOps.push(root);
      case 'checkout':
        return gitOps.checkout(root, str(body.branch), body.create === true);
      default:
        throw new WsFsError(`Unknown git command ${op}`, 'not_found', 404);
    }
  }

  async gitBranches(workspaceId: number, sid: string | null, repo: string) {
    return gitOps.branches(await gitOps.checkRepo(this.forWorkspace(workspaceId, sid).roots, repo));
  }

  /** The HEAD version of a file of the workspace (the diff view's left side). */
  gitHead(workspaceId: number, sid: string | null, p: string): Promise<GitHeadContent> {
    return gitHeadContent(this.forWorkspace(workspaceId, sid).resolve(p));
  }

  /**
   * Resolves code references from the chat (`src/a.ts`, `AdvanceDayStartSDAO.java`):
   * a path that exists as given wins; otherwise a file of the repository whose
   * path ends with it (`matches` > 1 = ambiguous, the first is used).
   */
  async resolveRefs(workspaceId: number, sid: string | null, refs: string[]) {
    const wfs = this.forWorkspace(workspaceId, sid);
    const direct = wfs.stat(refs);
    const out: Record<string, { path: string; type: 'file' | 'dir'; matches?: number } | null> = { ...direct };
    const missing = Object.keys(direct).filter((r) => !direct[r] && !r.startsWith('/') && !r.split('/').includes('..'));
    if (!missing.length) return out;
    const files = (await Promise.all(wfs.roots.map((r) => gitFiles(r)))).flat();
    for (const ref of missing) {
      const suffix = '/' + ref.replace(/^\.\//, '');
      const hits = files.filter((f) => f.endsWith(suffix));
      if (hits.length) out[ref] = { path: hits[0], type: 'file', matches: hits.length };
    }
    return out;
  }

  /** Validates and registers paths a socket wants change events for. */
  watch(clientId: string, workspaceId: number, sid: string | null, paths: string[]): string[] {
    const wfs = this.forWorkspace(workspaceId, sid);
    const entries: Array<{ path: string; dir: boolean }> = [];
    for (const p of (paths ?? []).slice(0, 500)) {
      try {
        const abs = wfs.resolve(p);
        let dir = false;
        try {
          dir = fs.statSync(abs).isDirectory();
        } catch {
          /* missing file: watch its folder for it to come back */
        }
        entries.push({ path: abs, dir });
      } catch {
        /* outside the roots: ignore */
      }
    }
    this.hub.watch(clientId, entries);
    return entries.map((e) => e.path);
  }
}
