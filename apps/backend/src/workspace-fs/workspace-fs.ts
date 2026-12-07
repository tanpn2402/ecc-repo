import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

/** Files above this are not loaded into the editor. */
export const MAX_READ_BYTES = 2 * 1024 * 1024;
/** Largest content the editor may save. */
export const MAX_WRITE_BYTES = 5 * 1024 * 1024;
const MAX_ENTRIES = 2000;
const BOM = '﻿';
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|svg|bmp|ico)$/i;

export class WsFsError extends Error {
  constructor(
    message: string,
    readonly code = 'bad_request',
    readonly status = 400,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export interface FsEntry {
  name: string;
  path: string;
  type: 'file' | 'dir';
  size: number;
  mtime: number;
}

export interface DirContent {
  path: string;
  entries: FsEntry[];
  truncated: boolean;
}

export interface FileContent {
  path: string;
  size: number;
  mtime: number;
  /** sha1 of the bytes on disk: send it back as baseHash when saving. */
  hash: string;
  kind: 'text' | 'binary' | 'image' | 'too_large';
  content?: string;
}

export interface WriteResult {
  path: string;
  hash: string;
  size: number;
  mtime: number;
}

export interface TrashMeta {
  id: string;
  original: string;
  deletedAt: string;
}

export const sha1 = (buf: Buffer) => crypto.createHash('sha1').update(buf).digest('hex');

/** Hash, size and mtime of a file, or null when it is missing / not a regular file. */
export function fileStamp(abs: string): { hash: string | null; size: number; mtime: number } | null {
  try {
    const st = fs.statSync(abs);
    if (!st.isFile()) return null;
    return { hash: st.size <= MAX_READ_BYTES ? sha1(fs.readFileSync(abs)) : null, size: st.size, mtime: st.mtimeMs };
  } catch {
    return null;
  }
}

/**
 * File access for the code editor (EPIC-002), limited to a set of root
 * folders (the workspace folder, the thread's cwd and extra folders).
 *
 * - Every path is resolved through realpath (for a path that does not exist
 *   yet: its nearest existing parent), so a symlink cannot lead outside the
 *   roots; `..` segments are refused outright.
 * - Nothing under `.git/` can be written, renamed or deleted, and `.git`
 *   is not listed.
 * - Saves are conditional: the caller sends the hash it loaded; when the file
 *   changed on disk since (agent, another editor), the save is refused with
 *   409 `conflict` and the current hash.
 * - Delete moves to `<trashDir>/<id>/`, restorable.
 */
export class WorkspaceFs {
  readonly roots: string[];

  constructor(
    roots: string[],
    private readonly trashDir: string,
  ) {
    const real: string[] = [];
    for (const r of roots) {
      try {
        const p = fs.realpathSync(r);
        if (fs.statSync(p).isDirectory() && !real.includes(p)) real.push(p);
      } catch {
        /* missing root: skip */
      }
    }
    if (!real.length) throw new WsFsError('The workspace folder does not exist', 'not_found', 404);
    this.roots = real;
  }

  private rootOf(abs: string): string | null {
    // Longest root first: an extra folder inside the workspace wins.
    const sorted = [...this.roots].sort((a, b) => b.length - a.length);
    return sorted.find((r) => abs === r || abs.startsWith(r.endsWith(path.sep) ? r : r + path.sep)) ?? null;
  }

  /**
   * Absolute real path of `p` (absolute, or relative to the first root), checked
   * to be inside a root. The final component may not exist yet.
   */
  resolve(p: string, opts: { write?: boolean } = {}): string {
    const raw = String(p ?? '').trim();
    if (!raw) throw new WsFsError('Give a path');
    if (raw.includes('\0')) throw new WsFsError('Invalid path');
    if (raw.split(/[\\/]/).includes('..')) throw new WsFsError("'..' is not allowed");
    const abs = path.resolve(this.roots[0], raw);

    // realpath of the nearest existing ancestor, then re-append the rest.
    let head = abs;
    const tail: string[] = [];
    for (;;) {
      try {
        head = fs.realpathSync(head);
        break;
      } catch {
        const parent = path.dirname(head);
        if (parent === head) throw new WsFsError(`${raw} does not exist`, 'not_found', 404);
        tail.unshift(path.basename(head));
        head = parent;
      }
    }
    const real = tail.length ? path.join(head, ...tail) : head;
    const root = this.rootOf(real);
    if (!root) throw new WsFsError(`${raw} is outside the workspace folders`, 'forbidden', 403);
    if (opts.write) {
      if (real === root) throw new WsFsError('The workspace folder itself cannot be changed', 'forbidden', 403);
      if (path.relative(root, real).split(path.sep).includes('.git')) {
        throw new WsFsError('Files under .git cannot be changed from the editor', 'forbidden', 403);
      }
    }
    return real;
  }

  list(dir: string): DirContent {
    const abs = this.resolve(dir);
    let names: string[];
    try {
      names = fs.readdirSync(abs);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') throw new WsFsError(`${dir} does not exist`, 'not_found', 404);
      if (code === 'ENOTDIR') throw new WsFsError(`${dir} is not a folder`);
      throw new WsFsError(`Cannot read ${dir}`, 'forbidden', 403);
    }
    const entries: FsEntry[] = [];
    for (const name of names) {
      if (name === '.git') continue;
      const full = path.join(abs, name);
      try {
        const st = fs.statSync(full);
        if (fs.lstatSync(full).isSymbolicLink() && !this.rootOf(fs.realpathSync(full))) continue;
        if (!st.isFile() && !st.isDirectory()) continue;
        entries.push({ name, path: full, type: st.isDirectory() ? 'dir' : 'file', size: st.size, mtime: st.mtimeMs });
      } catch {
        continue; // broken symlink, no permission
      }
      if (entries.length >= MAX_ENTRIES) break;
    }
    entries.sort((a, b) =>
      a.type !== b.type ? (a.type === 'dir' ? -1 : 1) : a.name.toLowerCase().localeCompare(b.name.toLowerCase()),
    );
    return { path: abs, entries, truncated: entries.length >= MAX_ENTRIES };
  }

  read(p: string): FileContent {
    const abs = this.resolve(p);
    let st: fs.Stats;
    try {
      st = fs.statSync(abs);
    } catch {
      throw new WsFsError(`${p} does not exist`, 'not_found', 404);
    }
    if (!st.isFile()) throw new WsFsError(`${p} is not a file`);
    const base = { path: abs, size: st.size, mtime: st.mtimeMs };
    if (st.size > MAX_READ_BYTES) return { ...base, hash: '', kind: 'too_large' };
    const buf = fs.readFileSync(abs);
    const hash = sha1(buf);
    if (IMAGE_EXT.test(abs)) return { ...base, hash, kind: 'image' };
    if (buf.subarray(0, 8000).includes(0)) return { ...base, hash, kind: 'binary' };
    return { ...base, hash, kind: 'text', content: buf.toString('utf8') };
  }

  /**
   * Saves `content`. `baseHash` is the hash the editor loaded; null creates a
   * new file (refused if one exists). Atomic: temp file + rename, keeping the
   * file mode and a UTF-8 BOM if the file had one.
   */
  write(p: string, content: string, baseHash: string | null): WriteResult {
    const abs = this.resolve(p, { write: true });
    if (typeof content !== 'string') throw new WsFsError('content must be a string');
    let current: Buffer | null = null;
    let mode: number | undefined;
    try {
      const st = fs.statSync(abs);
      if (!st.isFile()) throw new WsFsError(`${p} is not a file`);
      current = fs.readFileSync(abs);
      mode = st.mode & 0o7777;
    } catch (err) {
      if (err instanceof WsFsError) throw err;
    }
    if (current) {
      const currentHash = sha1(current);
      if (baseHash === null) throw new WsFsError(`${path.basename(abs)} already exists`, 'exists', 409, { currentHash });
      if (baseHash !== currentHash) {
        throw new WsFsError(`${path.basename(abs)} changed on disk`, 'conflict', 409, { currentHash });
      }
    } else if (baseHash !== null) {
      throw new WsFsError(`${path.basename(abs)} was deleted on disk`, 'missing', 409, { currentHash: null });
    }
    const hadBom = !!current && current.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]));
    const text = hadBom && !content.startsWith(BOM) ? BOM + content : content;
    const out = Buffer.from(text, 'utf8');
    if (out.length > MAX_WRITE_BYTES) throw new WsFsError('File is larger than 5 MB', 'too_large', 413);

    const dir = path.dirname(abs);
    if (!fs.existsSync(dir)) throw new WsFsError(`Folder ${dir} does not exist`, 'not_found', 404);
    const tmp = path.join(dir, `.${path.basename(abs)}.ecc-${crypto.randomBytes(4).toString('hex')}.tmp`);
    try {
      fs.writeFileSync(tmp, out, mode !== undefined ? { mode } : {});
      if (mode !== undefined) fs.chmodSync(tmp, mode);
      fs.renameSync(tmp, abs);
    } catch (err) {
      fs.rmSync(tmp, { force: true });
      throw new WsFsError(`Cannot save ${p}: ${(err as Error).message}`, 'io', 500);
    }
    const st = fs.statSync(abs);
    return { path: abs, hash: sha1(out), size: st.size, mtime: st.mtimeMs };
  }

  mkdir(p: string): { path: string } {
    const abs = this.resolve(p, { write: true });
    if (fs.existsSync(abs)) throw new WsFsError(`${path.basename(abs)} already exists`, 'exists', 409);
    fs.mkdirSync(abs, { recursive: true });
    return { path: abs };
  }

  rename(from: string, to: string): { path: string } {
    const src = this.resolve(from, { write: true });
    const dst = this.resolve(to, { write: true });
    if (!fs.existsSync(src)) throw new WsFsError(`${from} does not exist`, 'not_found', 404);
    if (fs.existsSync(dst)) throw new WsFsError(`${path.basename(dst)} already exists`, 'exists', 409);
    if (dst.startsWith(src + path.sep)) throw new WsFsError('Cannot move a folder into itself');
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    moveSync(src, dst);
    return { path: dst };
  }

  /** Moves a file or folder to the trash; returns the id to restore it. */
  trash(p: string): TrashMeta {
    const abs = this.resolve(p, { write: true });
    if (!fs.existsSync(abs)) throw new WsFsError(`${p} does not exist`, 'not_found', 404);
    const id = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    const dir = path.join(this.trashDir, id);
    fs.mkdirSync(dir, { recursive: true });
    const meta: TrashMeta = { id, original: abs, deletedAt: new Date().toISOString() };
    moveSync(abs, path.join(dir, 'item'));
    fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(meta, null, 2));
    return meta;
  }

  restore(id: string): { path: string } {
    if (!/^[0-9]+-[0-9a-f]{6}$/.test(String(id))) throw new WsFsError('Invalid trash id');
    const dir = path.join(this.trashDir, id);
    let meta: TrashMeta;
    try {
      meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8')) as TrashMeta;
    } catch {
      throw new WsFsError('Nothing to restore', 'not_found', 404);
    }
    const dst = this.resolve(meta.original, { write: true });
    if (fs.existsSync(dst)) throw new WsFsError(`${path.basename(dst)} exists again; rename it first`, 'exists', 409);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    moveSync(path.join(dir, 'item'), dst);
    fs.rmSync(dir, { recursive: true, force: true });
    return { path: dst };
  }

  /** Which of `paths` exist inside the roots (for links in the chat). */
  stat(paths: string[]): Record<string, { path: string; type: 'file' | 'dir' } | null> {
    const out: Record<string, { path: string; type: 'file' | 'dir' } | null> = {};
    for (const p of paths.slice(0, 200)) {
      try {
        const abs = this.resolve(p);
        const st = fs.statSync(abs);
        out[p] = st.isFile() || st.isDirectory() ? { path: abs, type: st.isDirectory() ? 'dir' : 'file' } : null;
      } catch {
        out[p] = null;
      }
    }
    return out;
  }
}

/** rename, falling back to copy + delete across devices (trash on another disk). */
function moveSync(src: string, dst: string): void {
  try {
    fs.renameSync(src, dst);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err;
    fs.cpSync(src, dst, { recursive: true, preserveTimestamps: true });
    fs.rmSync(src, { recursive: true, force: true });
  }
}
