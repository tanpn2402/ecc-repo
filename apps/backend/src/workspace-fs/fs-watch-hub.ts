import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileStamp } from './workspace-fs';

/** Sent to the web as `fs:changed`. */
export interface FsChange {
  path: string;
  /** Folder that holds `path` (tree nodes refresh on it). */
  dir: string;
  exists: boolean;
  type: 'file' | 'dir' | null;
  /** sha1 of a file (null for folders, missing or large files). */
  hash: string | null;
  mtime: number | null;
}

const DEBOUNCE_MS = 150;
const TEMP_RE = /\.ecc-[0-9a-f]{8}\.tmp$/;

/**
 * Watches what clients have open, not whole repositories: each watched path
 * (an open file, an expanded folder) watches its folder with a
 * non-recursive fs.watch, shared and ref-counted across clients. Watching the
 * folder rather than the file survives atomic saves (write temp + rename),
 * which replace the file's inode.
 */
export class FsWatchHub {
  /** client id -> watched path -> folder watched for it */
  private readonly subs = new Map<string, Map<string, string>>();
  private readonly dirs = new Map<string, { watcher: fs.FSWatcher; refs: number }>();
  private readonly timers = new Map<string, NodeJS.Timeout>();

  constructor(private readonly send: (clientIds: string[], change: FsChange) => void) {}

  watch(clientId: string, entries: Array<{ path: string; dir: boolean }>): void {
    let mine = this.subs.get(clientId);
    if (!mine) this.subs.set(clientId, (mine = new Map<string, string>()));
    for (const e of entries) {
      if (mine.has(e.path)) continue;
      const dir = e.dir ? e.path : path.dirname(e.path);
      if (!this.retain(dir)) continue;
      mine.set(e.path, dir);
    }
  }

  unwatch(clientId: string, paths: string[]): void {
    const mine = this.subs.get(clientId);
    if (!mine) return;
    for (const p of paths) {
      const dir = mine.get(p);
      if (dir === undefined) continue;
      mine.delete(p);
      this.release(dir);
    }
  }

  drop(clientId: string): void {
    const mine = this.subs.get(clientId);
    if (!mine) return;
    this.unwatch(clientId, [...mine.keys()]);
    this.subs.delete(clientId);
  }

  /** Re-checks `abs` soon (e.g. after the agent's Edit tool) even if no fs event arrives. */
  poke(abs: string): void {
    const old = this.timers.get(abs);
    if (old) clearTimeout(old);
    this.timers.set(
      abs,
      setTimeout(() => {
        this.timers.delete(abs);
        this.check(abs);
      }, DEBOUNCE_MS),
    );
  }

  close(): void {
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    for (const d of this.dirs.values()) d.watcher.close();
    this.dirs.clear();
    this.subs.clear();
  }

  /** Number of folders watched (tests, status). */
  get watchedDirs(): number {
    return this.dirs.size;
  }

  private retain(dir: string): boolean {
    const cur = this.dirs.get(dir);
    if (cur) {
      cur.refs++;
      return true;
    }
    try {
      const watcher = fs.watch(dir, { persistent: false }, (_type, name) => {
        if (name && TEMP_RE.test(name.toString())) return; // our own atomic-save temp file
        this.poke(name ? path.join(dir, name.toString()) : dir);
      });
      watcher.on('error', () => {
        watcher.close();
        this.poke(dir);
      });
      this.dirs.set(dir, { watcher, refs: 1 });
      return true;
    } catch {
      return false; // folder missing or not readable
    }
  }

  private release(dir: string): void {
    const cur = this.dirs.get(dir);
    if (!cur) return;
    if (--cur.refs > 0) return;
    cur.watcher.close();
    this.dirs.delete(dir);
  }

  private check(abs: string): void {
    const dir = path.dirname(abs);
    const to: string[] = [];
    for (const [client, mine] of this.subs) {
      if (mine.has(abs) || mine.has(dir)) to.push(client);
    }
    if (!to.length) return;
    let type: 'file' | 'dir' | null = null;
    let mtime: number | null = null;
    try {
      const st = fs.statSync(abs);
      type = st.isDirectory() ? 'dir' : st.isFile() ? 'file' : null;
      mtime = st.mtimeMs;
    } catch {
      /* gone */
    }
    const stamp = type === 'file' ? fileStamp(abs) : null;
    this.send(to, { path: abs, dir, exists: type !== null, type, hash: stamp?.hash ?? null, mtime });
  }
}
