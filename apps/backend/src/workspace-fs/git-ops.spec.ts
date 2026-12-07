import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { branches, checkRepo, checkout, commit, pull, push, repoState, stage, unstage } from './git-ops';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' });

describe('git-ops', () => {
  let tmp: string;
  let remote: string;
  let repo: string;
  let other: string;

  beforeEach(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ecc-gitops-')));
    remote = path.join(tmp, 'remote.git');
    repo = path.join(tmp, 'repo');
    other = path.join(tmp, 'other');
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
    execFileSync('git', ['clone', '-q', remote, repo], { stdio: 'ignore' });
    git(repo, 'checkout', '-q', '-b', 'main');
    fs.writeFileSync(path.join(repo, 'a.txt'), 'one\n');
    fs.writeFileSync(path.join(repo, 'b.txt'), 'two\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-qm', 'init');
    git(repo, 'push', '-q', '-u', 'origin', 'main');
    // the commits below need an identity: use a repo-local one
    git(repo, 'config', 'user.name', 't');
    git(repo, 'config', 'user.email', 't@t');
  });

  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it('splits staged and unstaged changes and reports the branch', async () => {
    fs.writeFileSync(path.join(repo, 'a.txt'), 'one changed\n');
    git(repo, 'add', 'a.txt');
    fs.writeFileSync(path.join(repo, 'a.txt'), 'one changed twice\n'); // staged and changed again
    fs.rmSync(path.join(repo, 'b.txt'));
    fs.mkdirSync(path.join(repo, 'new'));
    fs.writeFileSync(path.join(repo, 'new', 'c.txt'), 'c\n');

    const s = await repoState(repo);
    expect(s).toMatchObject({ name: 'repo', branch: 'main', upstream: 'origin/main', ahead: 0, behind: 0 });
    expect(s.staged).toEqual([{ path: path.join(repo, 'a.txt'), code: 'M', from: undefined }]);
    expect(s.changes.map((c) => [path.relative(repo, c.path), c.code])).toEqual([
      ['a.txt', 'M'],
      ['b.txt', 'D'],
      ['new/c.txt', 'U'], // untracked folders are listed file by file
    ]);
  });

  it('stages, unstages, commits and pushes', async () => {
    fs.writeFileSync(path.join(repo, 'a.txt'), 'edited\n');
    fs.writeFileSync(path.join(repo, 'n.txt'), 'new\n');
    await stage(repo, [path.join(repo, 'a.txt'), 'n.txt']);
    expect((await repoState(repo)).staged.map((c) => c.code)).toEqual(['M', 'A']);
    await unstage(repo, ['n.txt']);
    let s = await repoState(repo);
    expect(s.staged.map((c) => path.basename(c.path))).toEqual(['a.txt']);
    expect(s.changes.map((c) => path.basename(c.path))).toEqual(['n.txt']);

    await expect(stage(repo, ['../outside.txt'])).rejects.toMatchObject({ status: 403 });
    await expect(commit(repo, '   ', false)).rejects.toThrow('commit message');

    const c = await commit(repo, 'feat: edit a\n\nbody line', false);
    expect(c.commit).toMatch(/^[0-9a-f]{7,}$/);
    s = await repoState(repo);
    expect(s.ahead).toBe(1);
    expect(s.changes.map((x) => path.basename(x.path))).toEqual(['n.txt']); // left out of the commit

    await commit(repo, 'add n', true); // all = stage everything first
    expect((await repoState(repo)).ahead).toBe(2);
    await expect(commit(repo, 'empty', false)).rejects.toMatchObject({ code: 'nothing_staged' });

    await push(repo);
    expect((await repoState(repo)).ahead).toBe(0);
    expect(execFileSync('git', ['-C', remote, 'log', '--format=%s', '-1'], { encoding: 'utf8' }).trim()).toBe('add n');
  });

  it('pulls fast-forward changes pushed from another clone', async () => {
    execFileSync('git', ['clone', '-q', remote, other], { stdio: 'ignore' });
    fs.writeFileSync(path.join(other, 'from-other.txt'), 'x\n');
    git(other, 'add', '-A');
    git(other, 'commit', '-qm', 'from other');
    git(other, 'push', '-q');

    git(repo, 'fetch', '-q');
    expect((await repoState(repo)).behind).toBe(1);
    await pull(repo);
    expect(fs.existsSync(path.join(repo, 'from-other.txt'))).toBe(true);
  });

  it('checks out new, local and remote branches; pushes a new branch with upstream', async () => {
    let b = await checkout(repo, 'feature/x', true);
    expect(b.current).toBe('feature/x');
    await expect(checkout(repo, 'feature/x', true)).rejects.toThrow('already exists');
    await expect(checkout(repo, 'bad..name', false)).rejects.toThrow('Not a valid branch name');
    await expect(checkout(repo, '--force', false)).rejects.toThrow('Not a valid branch name');

    await push(repo); // no upstream yet: push -u origin feature/x
    expect((await repoState(repo)).upstream).toBe('origin/feature/x');

    b = await checkout(repo, 'main', false);
    expect(b.current).toBe('main');
    git(repo, 'branch', '-q', '-D', 'feature/x');
    b = await checkout(repo, 'origin/feature/x', false); // remote -> tracking local branch
    expect(b.current).toBe('feature/x');
    expect((await branches(repo)).remote).toEqual(expect.arrayContaining(['origin/main', 'origin/feature/x']));
  });

  it('only accepts repositories of the workspace', async () => {
    await expect(checkRepo([repo], repo)).resolves.toBe(repo);
    await expect(checkRepo([repo], tmp)).rejects.toMatchObject({ status: 403 });
    await expect(checkRepo([repo], '/nope')).rejects.toMatchObject({ status: 404 });
  });
});
