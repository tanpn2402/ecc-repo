import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { FsWatchHub, type FsChange } from './fs-watch-hub';
import { execFileSync } from 'node:child_process';
import { gitFiles, gitIgnored, gitStatus } from './git-info';
import { sha1, WorkspaceFs, WsFsError } from './workspace-fs';

function err(fn: () => unknown): WsFsError {
  try {
    fn();
  } catch (e) {
    if (e instanceof WsFsError) return e;
    throw e;
  }
  throw new Error('expected WsFsError');
}

describe('WorkspaceFs', () => {
  let tmp: string;
  let root: string;
  let outside: string;
  let wfs: WorkspaceFs;

  beforeEach(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wsfs-')));
    root = path.join(tmp, 'repo');
    outside = path.join(tmp, 'outside');
    fs.mkdirSync(path.join(root, 'src'), { recursive: true });
    fs.mkdirSync(path.join(root, '.git'), { recursive: true });
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(root, 'src', 'a.ts'), 'export const a = 1;\n');
    fs.writeFileSync(path.join(root, '.git', 'HEAD'), 'ref: refs/heads/main\n');
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'secret');
    wfs = new WorkspaceFs([root], path.join(tmp, 'trash'));
  });

  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it('resolves relative paths against the first root and refuses escapes', () => {
    expect(wfs.resolve('src/a.ts')).toBe(path.join(root, 'src', 'a.ts'));
    expect(err(() => wfs.resolve('../outside/secret.txt')).message).toMatch(/'\.\.'/);
    expect(err(() => wfs.resolve(path.join(outside, 'secret.txt'))).status).toBe(403);
  });

  it('does not follow symlinks out of the roots', () => {
    fs.symlinkSync(outside, path.join(root, 'link'));
    expect(err(() => wfs.read('link/secret.txt')).status).toBe(403);
    expect(wfs.list(root).entries.map((e) => e.name)).toEqual(['src']); // .git and the link are hidden
  });

  it('lists folders first and hides .git', () => {
    fs.writeFileSync(path.join(root, 'README.md'), '# hi');
    const names = wfs.list(root).entries.map((e) => `${e.type}:${e.name}`);
    expect(names).toEqual(['dir:src', 'file:README.md']);
  });

  it('reads text with a hash, flags binary and large files', () => {
    const f = wfs.read('src/a.ts');
    expect(f.kind).toBe('text');
    expect(f.content).toBe('export const a = 1;\n');
    expect(f.hash).toBe(sha1(Buffer.from(f.content!)));
    fs.writeFileSync(path.join(root, 'bin.dat'), Buffer.from([1, 0, 2]));
    expect(wfs.read('bin.dat').kind).toBe('binary');
    fs.writeFileSync(path.join(root, 'big.txt'), Buffer.alloc(2 * 1024 * 1024 + 1, 97));
    const big = wfs.read('big.txt');
    expect(big.kind).toBe('too_large');
    expect(big.content).toBeUndefined();
  });

  it('saves only when the base hash matches the disk', () => {
    const f = wfs.read('src/a.ts');
    const saved = wfs.write('src/a.ts', 'export const a = 2;\n', f.hash);
    expect(fs.readFileSync(path.join(root, 'src', 'a.ts'), 'utf8')).toBe('export const a = 2;\n');

    // Someone else (the agent) changes it: the stale hash is refused.
    fs.writeFileSync(path.join(root, 'src', 'a.ts'), 'agent edit\n');
    const e = err(() => wfs.write('src/a.ts', 'mine\n', saved.hash));
    expect(e).toMatchObject({ code: 'conflict', status: 409 });
    expect(e.extra.currentHash).toBe(sha1(Buffer.from('agent edit\n')));
    expect(fs.readFileSync(path.join(root, 'src', 'a.ts'), 'utf8')).toBe('agent edit\n');
  });

  it('creates new files with baseHash null, refuses to overwrite', () => {
    wfs.write('src/b.ts', 'b', null);
    expect(fs.readFileSync(path.join(root, 'src', 'b.ts'), 'utf8')).toBe('b');
    expect(err(() => wfs.write('src/b.ts', 'again', null)).code).toBe('exists');
    expect(err(() => wfs.write('src/gone.ts', 'x', 'abc')).code).toBe('missing');
  });

  it('keeps the file mode and a BOM, leaves no temp file', () => {
    const p = path.join(root, 'run.sh');
    fs.writeFileSync(p, '﻿echo hi\n');
    fs.chmodSync(p, 0o755);
    const f = wfs.read(p);
    wfs.write(p, 'echo bye\n', f.hash);
    expect(fs.statSync(p).mode & 0o777).toBe(0o755);
    expect(fs.readFileSync(p, 'utf8')).toBe('﻿echo bye\n');
    expect(fs.readdirSync(root).filter((n) => n.endsWith('.tmp'))).toEqual([]);
  });

  it('never writes under .git or the root itself', () => {
    expect(err(() => wfs.write('.git/HEAD', 'x', null)).status).toBe(403);
    expect(err(() => wfs.trash('.git')).status).toBe(403);
    expect(err(() => wfs.trash(root)).status).toBe(403);
  });

  it('moves deleted files to the trash and restores them', () => {
    const meta = wfs.trash('src/a.ts');
    expect(fs.existsSync(path.join(root, 'src', 'a.ts'))).toBe(false);
    wfs.restore(meta.id);
    expect(fs.readFileSync(path.join(root, 'src', 'a.ts'), 'utf8')).toBe('export const a = 1;\n');
    expect(err(() => wfs.restore(meta.id)).status).toBe(404);
  });

  it('renames without overwriting', () => {
    wfs.write('src/b.ts', 'b', null);
    expect(err(() => wfs.rename('src/a.ts', 'src/b.ts')).code).toBe('exists');
    wfs.rename('src/a.ts', 'lib/a.ts');
    expect(fs.existsSync(path.join(root, 'lib', 'a.ts'))).toBe(true);
    wfs.mkdir('docs');
    expect(fs.statSync(path.join(root, 'docs')).isDirectory()).toBe(true);
  });

  it('stats paths for chat links', () => {
    expect(wfs.stat(['src/a.ts', 'src', 'nope.ts', '../x'])).toEqual({
      'src/a.ts': { path: path.join(root, 'src', 'a.ts'), type: 'file' },
      src: { path: path.join(root, 'src'), type: 'dir' },
      'nope.ts': null,
      '../x': null,
    });
  });

  it('accepts extra roots, the innermost one owning a path', () => {
    const multi = new WorkspaceFs([root, outside], path.join(tmp, 'trash'));
    expect(multi.read(path.join(outside, 'secret.txt')).content).toBe('secret');
  });
});

describe('FsWatchHub', () => {
  let tmp: string;
  let hub: FsWatchHub;
  let got: Array<{ ids: string[]; change: FsChange }>;

  beforeEach(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wsfs-watch-')));
    got = [];
    hub = new FsWatchHub((ids, change) => got.push({ ids, change }));
  });

  afterEach(() => {
    hub.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it('reports changes of a watched file, also across an atomic rename', async () => {
    const f = path.join(tmp, 'a.txt');
    fs.writeFileSync(f, 'one');
    hub.watch('c1', [{ path: f, dir: false }]);
    fs.writeFileSync(f + '.new', 'two');
    fs.renameSync(f + '.new', f);
    await wait(400);
    const mine = got.filter((g) => g.change.path === f);
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.at(-1)!.ids).toEqual(['c1']);
    expect(mine.at(-1)!.change).toMatchObject({ exists: true, type: 'file', hash: sha1(Buffer.from('two')) });
  });

  it('shares one folder watcher and releases it', () => {
    const a = path.join(tmp, 'a.txt');
    const b = path.join(tmp, 'b.txt');
    hub.watch('c1', [{ path: a, dir: false }]);
    hub.watch('c2', [{ path: b, dir: false }, { path: tmp, dir: true }]);
    expect(hub.watchedDirs).toBe(1);
    hub.drop('c1');
    hub.unwatch('c2', [b]);
    expect(hub.watchedDirs).toBe(1);
    hub.drop('c2');
    expect(hub.watchedDirs).toBe(0);
  });

  it('poke delivers only to clients watching the file or its folder', async () => {
    const a = path.join(tmp, 'a.txt');
    fs.writeFileSync(a, 'x');
    hub.watch('file', [{ path: a, dir: false }]);
    hub.watch('folder', [{ path: tmp, dir: true }]);
    hub.watch('other', [{ path: path.join(tmp, 'z.txt'), dir: false }]);
    got = [];
    hub.poke(a);
    await wait(250);
    const ids = got.filter((g) => g.change.path === a).flatMap((g) => g.ids);
    expect(ids.sort()).toEqual(['file', 'folder']);
  });
});

describe('git info', () => {
  it('finds repositories nested in a plain folder (status + files)', async () => {
    const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wsfs-repos-')));
    try {
      const repo = path.join(tmp, 'core-fo');
      fs.mkdirSync(path.join(repo, 'src', 'dao'), { recursive: true });
      const g = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { stdio: 'pipe' });
      g('init', '-q');
      fs.writeFileSync(path.join(repo, 'src', 'dao', 'AdvanceDayStartSDAO.java'), 'class A {}\n');
      g('add', '.');
      g('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init');
      fs.writeFileSync(path.join(repo, 'src', 'dao', 'AdvanceDayStartSDAO.java'), 'class A { int x; }\n');
      fs.writeFileSync(path.join(repo, 'new.txt'), 'n');

      const status = await gitStatus(tmp);
      expect(status[path.join(repo, 'src', 'dao', 'AdvanceDayStartSDAO.java')]).toBe('M');
      expect(status[path.join(repo, 'new.txt')]).toBe('U');
      expect(status[repo]).toBe('M');

      const files = await gitFiles(tmp);
      expect(files).toContain(path.join(repo, 'src', 'dao', 'AdvanceDayStartSDAO.java'));
      expect(files).toContain(path.join(repo, 'new.txt'));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('check-ignore outside a repository does not crash on EPIPE', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wsfs-nogit-'));
    try {
      // A large stdin makes git exit (not a repository) before reading it all.
      const paths = Array.from({ length: 20000 }, (_, i) => path.join(tmp, `f${i}.txt`));
      for (let i = 0; i < 5; i++) expect((await gitIgnored(tmp, paths)).size).toBe(0);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('returns {} outside a repository', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wsfs-git-'));
    try {
      expect(await gitStatus(tmp)).toEqual({});
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
