import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { reposFor } from './git-info';
import { WsFsError } from './workspace-fs';

/**
 * Source control for the editor's Changes view: status split into staged and
 * unstaged, and the few commands the menu offers (stage, unstage, commit,
 * pull, push, checkout). Commands run with the machine's git config and
 * credentials; GIT_TERMINAL_PROMPT=0 makes a missing credential fail instead
 * of waiting for a password nobody can type.
 */

interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
}

function run(cwd: string, args: string[], timeoutMs = 15_000): Promise<GitResult> {
  return new Promise((resolve) => {
    execFile(
      'git',
      ['-C', cwd, ...args],
      {
        timeout: timeoutMs,
        maxBuffer: 20 * 1024 * 1024,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' },
      },
      (err, stdout, stderr) => {
        const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : -1) : 0;
        resolve({ code, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
      },
    );
  });
}

/** Runs a command that must succeed; git's own message becomes the error. */
async function must(cwd: string, args: string[], timeoutMs?: number): Promise<string> {
  const r = await run(cwd, args, timeoutMs);
  if (r.code !== 0) {
    const msg = (r.stderr || r.stdout).trim() || `git ${args[0]} failed (${r.code})`;
    throw new WsFsError(msg.length > 2000 ? `${msg.slice(0, 2000)}…` : msg, 'git', 409);
  }
  return r.stdout;
}

export interface GitFileChange {
  /** Absolute path. */
  path: string;
  /** M modified, A added, D deleted, R renamed, U untracked, C conflict, T type change. */
  code: string;
  /** Renames: the old absolute path. */
  from?: string;
}

export interface GitRepoState {
  root: string;
  name: string;
  /** Null when HEAD is detached. */
  branch: string | null;
  /** Short commit of a detached HEAD, or null. */
  detached: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  /** No commit yet. */
  initial: boolean;
  staged: GitFileChange[];
  changes: GitFileChange[];
  /** Merge conflicts (listed here, not in staged/changes). */
  conflicts: GitFileChange[];
}

const CONFLICT = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU']);

function letter(c: string): string {
  return c === '?' ? 'U' : c === 'T' ? 'M' : c;
}

/** `git status --porcelain=v1 -b -z` of one repository. */
export async function repoState(root: string): Promise<GitRepoState> {
  const out = await must(root, ['status', '--porcelain=v1', '-b', '-z', '--untracked-files=all']);
  const parts = out.split('\0');
  const state: GitRepoState = {
    root,
    name: path.basename(root),
    branch: null,
    detached: null,
    upstream: null,
    ahead: 0,
    behind: 0,
    initial: false,
    staged: [],
    changes: [],
    conflicts: [],
  };
  for (let i = 0; i < parts.length; i++) {
    const rec = parts[i];
    if (!rec) continue;
    if (rec.startsWith('## ')) {
      // "## main...origin/main [ahead 1, behind 2]", "## No commits yet on main", "## HEAD (no branch)"
      const head = rec.slice(3);
      const initial = /^(?:No commits yet on|Initial commit on) (.+)$/.exec(head);
      if (initial) {
        state.initial = true;
        state.branch = initial[1];
        continue;
      }
      if (head.startsWith('HEAD (no branch)')) {
        state.detached = (await run(root, ['rev-parse', '--short', 'HEAD'])).stdout.trim() || null;
        continue;
      }
      const m = /^(.+?)(?:\.\.\.(\S+))?(?: \[(.+)\])?$/.exec(head);
      if (m) {
        state.branch = m[1];
        state.upstream = m[2] ?? null;
        const ahead = /ahead (\d+)/.exec(m[3] ?? '');
        const behind = /behind (\d+)/.exec(m[3] ?? '');
        state.ahead = ahead ? Number(ahead[1]) : 0;
        state.behind = behind ? Number(behind[1]) : 0;
      }
      continue;
    }
    const xy = rec.slice(0, 2);
    const file = path.join(root, rec.slice(3));
    let from: string | undefined;
    if (xy[0] === 'R' || xy[0] === 'C') from = path.join(root, parts[++i] ?? '');
    if (CONFLICT.has(xy)) {
      state.conflicts.push({ path: file, code: 'C' });
      continue;
    }
    if (xy === '??') {
      state.changes.push({ path: file, code: 'U' });
      continue;
    }
    if (xy[0] !== ' ') state.staged.push({ path: file, code: letter(xy[0]), from });
    if (xy[1] !== ' ') state.changes.push({ path: file, code: letter(xy[1]) });
  }
  return state;
}

/** The repositories of the workspace folders, each with its state. */
export async function reposState(roots: string[]): Promise<GitRepoState[]> {
  const repos = [...new Set((await Promise.all(roots.map((r) => reposFor(r)))).flat())];
  return Promise.all(repos.map((r) => repoState(r)));
}

/** `root` must be one of the workspace's repositories; returns its real path. */
export async function checkRepo(roots: string[], root: string): Promise<string> {
  const repos = new Set((await Promise.all(roots.map((r) => reposFor(r)))).flat());
  let real: string;
  try {
    real = fs.realpathSync(String(root ?? ''));
  } catch {
    throw new WsFsError(`No repository ${root}`, 'not_found', 404);
  }
  if (!repos.has(real) && !repos.has(root)) throw new WsFsError(`${root} is not a repository of this workspace`, 'forbidden', 403);
  return real;
}

/** Paths relative to the repository; anything outside it is refused. */
function relPaths(root: string, paths: string[]): string[] {
  if (!Array.isArray(paths) || !paths.length) throw new WsFsError('Give the files');
  return paths.map((p) => {
    const rel = path.relative(root, path.resolve(root, String(p)));
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new WsFsError(`${p} is outside the repository`, 'forbidden', 403);
    return rel;
  });
}

export async function stage(root: string, paths: string[]): Promise<void> {
  await must(root, ['add', '-A', '--', ...relPaths(root, paths)]);
}

export async function unstage(root: string, paths: string[]): Promise<void> {
  const rels = relPaths(root, paths);
  const hasHead = (await run(root, ['rev-parse', '--verify', '-q', 'HEAD'])).code === 0;
  // before the first commit there is no HEAD to restore from
  if (hasHead) await must(root, ['restore', '--staged', '--', ...rels]);
  else await must(root, ['rm', '--cached', '-r', '-q', '--', ...rels]);
}

/** Commits what is staged; `all` stages every change first (like VS Code's "stage all and commit"). */
export async function commit(root: string, message: string, all: boolean): Promise<{ commit: string; summary: string }> {
  const msg = String(message ?? '').trim();
  if (!msg) throw new WsFsError('Write a commit message');
  if (all) await must(root, ['add', '-A']);
  const staged = await run(root, ['diff', '--cached', '--quiet']);
  if (staged.code === 0) throw new WsFsError('Nothing is staged to commit', 'nothing_staged', 409);
  // execFile passes the message as one argument: no shell quoting involved
  const out = await must(root, ['commit', '-m', msg], 60_000);
  const hash = (await run(root, ['rev-parse', '--short', 'HEAD'])).stdout.trim();
  return { commit: hash, summary: out.split('\n')[0] ?? '' };
}

export async function pull(root: string): Promise<{ output: string }> {
  // fast-forward only: a merge or rebase needs a person at the terminal
  const out = await must(root, ['pull', '--ff-only'], 120_000);
  return { output: out.trim() };
}

export async function push(root: string): Promise<{ output: string }> {
  const st = await repoState(root);
  if (!st.branch) throw new WsFsError('HEAD is detached: check out a branch to push', 'git', 409);
  const args = st.upstream ? ['push'] : ['push', '-u', 'origin', st.branch];
  const r = await run(root, args, 120_000);
  if (r.code !== 0) throw new WsFsError((r.stderr || r.stdout).trim() || 'git push failed', 'git', 409);
  // git push reports on stderr even when it succeeds
  return { output: (r.stderr || r.stdout).trim() };
}

export interface GitBranches {
  current: string | null;
  local: string[];
  remote: string[];
}

export async function branches(root: string): Promise<GitBranches> {
  const out = await must(root, ['for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/remotes']);
  const local: string[] = [];
  const remote: string[] = [];
  for (const ref of out.split('\n').filter(Boolean)) {
    if (ref.startsWith('refs/heads/')) local.push(ref.slice('refs/heads/'.length));
    else if (ref.startsWith('refs/remotes/') && !ref.endsWith('/HEAD')) remote.push(ref.slice('refs/remotes/'.length));
  }
  const current = (await run(root, ['symbolic-ref', '--short', '-q', 'HEAD'])).stdout.trim() || null;
  return { current, local, remote };
}

const BRANCH_RE = /^(?!-)(?!.*\.\.)(?!.*\/\/)[\w./-]+(?<![./])$/;

/**
 * Checks out a local branch, a remote one (as a tracking local branch), or
 * creates a new branch from HEAD. Git refuses when local changes would be
 * overwritten; its message is passed on.
 */
export async function checkout(root: string, branch: string, create: boolean): Promise<GitBranches> {
  const name = String(branch ?? '').trim();
  if (!BRANCH_RE.test(name)) throw new WsFsError(`Not a valid branch name: ${name}`);
  const b = await branches(root);
  if (create) {
    if (b.local.includes(name)) throw new WsFsError(`Branch ${name} already exists`, 'git', 409);
    await must(root, ['checkout', '-b', name], 60_000);
  } else if (b.local.includes(name)) {
    await must(root, ['checkout', name], 60_000);
  } else if (b.remote.includes(name)) {
    const localName = name.slice(name.indexOf('/') + 1);
    if (b.local.includes(localName)) await must(root, ['checkout', localName], 60_000);
    else await must(root, ['checkout', '--track', name], 60_000);
  } else {
    throw new WsFsError(`No branch ${name}`, 'not_found', 404);
  }
  return branches(root);
}
