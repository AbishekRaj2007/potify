import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { publishCatalog, type PublishState } from '../src/gateway-sync/watch';

// Real git repos in a temp dir: a bare "origin" and a clone that plays the watcher's repo.
let root: string;
let origin: string;
let repo: string;

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'watch-test-'));
  origin = join(root, 'origin.git');
  repo = join(root, 'repo');
  git(root, 'init', '--bare', '-b', 'main', origin);
  git(root, 'init', '-b', 'main', repo);
  git(repo, 'config', 'user.name', 'Test');
  git(repo, 'config', 'user.email', 'test@example.com');
  git(repo, 'remote', 'add', 'origin', origin);
  mkdirSync(join(repo, 'apps/web/public/catalog'), { recursive: true });
  mkdirSync(join(repo, 'catalog'), { recursive: true });
  writeFileSync(join(repo, 'catalog/seed.json'), '{"tracks":[]}\n');
  writeFileSync(join(repo, 'apps/web/public/catalog/default.json'), '{}\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-m', 'init');
  git(repo, 'push', '-u', 'origin', 'main');
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const fresh = (): PublishState => ({ titles: [], unpushed: false });

describe('publishCatalog', () => {
  it('does nothing when the catalog is clean and nothing is unpushed', async () => {
    const before = git(repo, 'rev-parse', 'HEAD');
    expect(await publishCatalog(repo, fresh())).toBeNull();
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(before);
  });

  it('commits and pushes catalog changes, naming the added songs', async () => {
    writeFileSync(join(repo, 'catalog/seed.json'), '{"tracks":["a"]}\n');
    const state: PublishState = { titles: ['Song A'], unpushed: false };
    const note = await publishCatalog(repo, state);
    expect(note).toMatch(/pushed/);
    expect(git(repo, 'log', '-1', '--format=%s')).toBe(
      'Add Song A to the catalog (auto-sync from ButterDB)',
    );
    expect(git(origin, 'rev-parse', 'main')).toBe(git(repo, 'rev-parse', 'HEAD'));
    expect(state).toEqual({ titles: [], unpushed: false });
  });

  it('commits only catalog files, leaving other changes and staged work alone', async () => {
    writeFileSync(join(repo, 'catalog/seed.json'), '{"tracks":["b"]}\n');
    writeFileSync(join(repo, 'unrelated.txt'), 'work in progress\n');
    writeFileSync(join(repo, 'staged.txt'), 'staged\n');
    git(repo, 'add', 'staged.txt');
    await publishCatalog(repo, { titles: [], unpushed: false });
    expect(git(repo, 'show', '--name-only', '--format=', 'HEAD')).toBe('catalog/seed.json');
    expect(git(repo, 'status', '--porcelain')).toContain('?? unrelated.txt');
    expect(git(repo, 'status', '--porcelain')).toContain('A  staged.txt');
  });

  it('keeps the owed push when the push fails, and retries it on the next call', async () => {
    writeFileSync(join(repo, 'catalog/seed.json'), '{"tracks":["c"]}\n');
    const state: PublishState = { titles: ['Song C'], unpushed: false };
    git(repo, 'remote', 'set-url', 'origin', join(root, 'missing.git'));
    await expect(publishCatalog(repo, state)).rejects.toThrow();
    // The commit happened, the push is still owed, so nothing is lost.
    expect(state).toEqual({ titles: [], unpushed: true });

    git(repo, 'remote', 'set-url', 'origin', origin);
    expect(await publishCatalog(repo, state)).toMatch(/pushed/);
    expect(state).toEqual({ titles: [], unpushed: false });
    expect(git(origin, 'rev-parse', 'main')).toBe(git(repo, 'rev-parse', 'HEAD'));
  });

  it('keeps the song titles when the commit fails, so the commit message still names them', async () => {
    writeFileSync(join(repo, 'catalog/seed.json'), '{"tracks":["d"]}\n');
    const state: PublishState = { titles: ['Song D'], unpushed: false };
    // A hook that rejects the commit simulates a git failure before the commit exists.
    const hook = join(repo, '.git/hooks/pre-commit');
    writeFileSync(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    await expect(publishCatalog(repo, state)).rejects.toThrow();
    expect(state).toEqual({ titles: ['Song D'], unpushed: false });

    rmSync(hook);
    await publishCatalog(repo, state);
    expect(git(repo, 'log', '-1', '--format=%s')).toContain('Song D');
  });

  it('commits on a branch other than main but does not push it', async () => {
    git(repo, 'checkout', '-b', 'phase-x');
    writeFileSync(join(repo, 'catalog/seed.json'), '{"tracks":["e"]}\n');
    const note = await publishCatalog(repo, fresh());
    expect(note).toMatch(/not pushed/);
    expect(() => git(origin, 'rev-parse', 'phase-x')).toThrow();
  });
});
