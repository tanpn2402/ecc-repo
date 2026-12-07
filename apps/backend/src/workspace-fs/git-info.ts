import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

function git(cwd: string, args: string[], input?: string): Promise<{ code: number; stdout: string }> {
  return new Promise((resolve) => {
    const child = execFile(
      'git',
      ['-C', cwd, ...args],
      { timeout: 5000, maxBuffer: 20 * 1024 * 1024, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } },
      (err, stdout) => {
        const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : -1) : 0;
        resolve({ code, stdout: String(stdout ?? '') });
      },
    );
    // git may exit before reading stdin (not a repository): ignore EPIPE
    // instead of letting the unhandled 'error' event kill the process.
    child.stdin?.on('error', () => undefined);
    if (input !== undefined) child.stdin?.end(input);
  });
}

/** Which of `paths` (absolute, inside `dir`'s repository) git ignores. Empty when `dir` is not in a repo. */
export async function gitIgnored(dir: string, paths: string[]): Promise<Set<string>> {
  if (!paths.length) return new Set();
  const res = await git(dir, ['check-ignore', '--stdin', '-z'], paths.join('\0') + '\0');
  // 0 = some ignored, 1 = none ignored, 128 = not a repository.
  if (res.code !== 0) return new Set();
  return new Set(res.stdout.split('\0').filter(Boolean));
}

const SKIP_DIRS = new Set(['node_modules', 'target', 'build', 'dist', 'out', 'bin', 'obj']);
const REPO_TTL_MS = 60_000;
const repoCache = new Map<string, { at: number; repos: Promise<string[]> }>();

/**
 * Git repositories for a folder: the one that contains it, else the
 * repositories directly inside it (two levels down), for a workspace that is
 * a plain folder holding several checkouts. Cached 60 s.
 */
export function reposFor(dir: string): Promise<string[]> {
  const hit = repoCache.get(dir);
  if (hit && Date.now() - hit.at < REPO_TTL_MS) return hit.repos;
  const repos = (async () => {
    const top = await git(dir, ['rev-parse', '--show-toplevel']);
    if (top.code === 0) return [top.stdout.trim()];
    const found: string[] = [];
    const scan = (d: string, depth: number) => {
      let names: string[];
      try {
        names = fs.readdirSync(d);
      } catch {
        return;
      }
      for (const name of names) {
        if (name.startsWith('.') || SKIP_DIRS.has(name)) continue;
        const full = path.join(d, name);
        try {
          if (!fs.statSync(full).isDirectory()) continue;
        } catch {
          continue;
        }
        if (fs.existsSync(path.join(full, '.git'))) found.push(full);
        else if (depth < 2) scan(full, depth + 1);
        if (found.length >= 50) return;
      }
    };
    scan(dir, 1);
    return found;
  })();
  repoCache.set(dir, { at: Date.now(), repos });
  return repos;
}

/**
 * `git status` of the repositories of `dir` (see reposFor): absolute path ->
 * one-letter code (M modified, A added, D deleted, R renamed, U untracked,
 * C conflict). Folders holding a change get M.
 */
export async function gitStatus(dir: string): Promise<Record<string, string>> {
  const all = await Promise.all((await reposFor(dir)).map((r) => repoStatus(r)));
  const out: Record<string, string> = {};
  for (const status of all) Object.assign(out, status);
  return out;
}

async function repoStatus(root: string): Promise<Record<string, string>> {
  const res = await git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=normal']);
  if (res.code !== 0) return {};
  const out: Record<string, string> = {};
  const parts = res.stdout.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const rec = parts[i];
    if (rec.length < 4) continue;
    const xy = rec.slice(0, 2);
    const file = rec.slice(3);
    if (xy[0] === 'R' || xy[0] === 'C') i++; // next entry is the old path
    const code =
      xy === '??' ? 'U' : xy.includes('U') || xy === 'AA' || xy === 'DD' ? 'C' : xy.includes('D') ? 'D' : xy[0] === 'A' ? 'A' : xy[0] === 'R' ? 'R' : 'M';
    const abs = path.join(root, file.replace(/\/$/, ''));
    out[abs] = code;
    for (let d = path.dirname(abs); d.length >= root.length && !out[d]; d = path.dirname(d)) out[d] = 'M';
  }
  return out;
}

const LS_TTL_MS = 30_000;
const lsCache = new Map<string, { at: number; files: Promise<string[]> }>();

/**
 * Tracked + untracked (not ignored) files under `dir`, absolute, from its
 * repositories (see reposFor); cached 30 s.
 */
export function gitFiles(dir: string): Promise<string[]> {
  const hit = lsCache.get(dir);
  if (hit && Date.now() - hit.at < LS_TTL_MS) return hit.files;
  const files = (async () => {
    const repos = await reposFor(dir);
    const lists = await Promise.all(
      repos.map(async (repo) => {
        // Inside one repository: list only `dir`; repositories inside `dir`: all of each.
        const cwd = dir.startsWith(repo + path.sep) ? dir : repo;
        const res = await git(cwd, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']);
        if (res.code !== 0) return [];
        return res.stdout.split('\0').filter(Boolean).map((f) => path.join(cwd, f));
      }),
    );
    return lists.flat();
  })();
  lsCache.set(dir, { at: Date.now(), files });
  return files;
}

/** A file as committed in HEAD, for the editor's diff view. */
export interface GitHeadContent {
  path: string;
  /** False when the file is not in HEAD (untracked or newly added): the diff starts from empty. */
  inHead: boolean;
  content: string;
  binary: boolean;
  tooLarge: boolean;
}

const HEAD_MAX_BYTES = 2 * 1024 * 1024;

/**
 * `git show HEAD:<file>` for an absolute path. The repository is found from the
 * nearest folder that still exists, so a file whose folder was deleted works too.
 */
export async function gitHeadContent(abs: string): Promise<GitHeadContent> {
  const empty = { path: abs, inHead: false, content: '', binary: false, tooLarge: false };
  let dir = path.dirname(abs);
  while (!fs.existsSync(dir) && path.dirname(dir) !== dir) dir = path.dirname(dir);
  const top = await git(dir, ['rev-parse', '--show-toplevel']);
  if (top.code !== 0) return empty;
  const root = fs.realpathSync(top.stdout.trim());
  const rel = path.relative(root, abs).split(path.sep).join('/');
  if (!rel || rel.startsWith('..')) return empty;
  const size = await git(root, ['cat-file', '-s', `HEAD:${rel}`]);
  if (size.code !== 0) return empty; // not in HEAD (or no commit yet)
  if (Number(size.stdout.trim()) > HEAD_MAX_BYTES) return { ...empty, inHead: true, tooLarge: true };
  const show = await git(root, ['show', `HEAD:${rel}`]);
  if (show.code !== 0) return empty;
  const binary = show.stdout.slice(0, 8000).includes('\0');
  return { ...empty, inHead: true, content: binary ? '' : show.stdout, binary };
}
