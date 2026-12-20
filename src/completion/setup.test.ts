import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const refreshLists = vi.fn();
vi.mock('./lists.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./lists.js')>()),
  refreshLists: (...args: unknown[]) => refreshLists(...args),
}));

const { completionShell, installCompletion, isInstalled, rcBlock, uninstallCompletion, withBlock } = await import('./setup.js');

describe('completionShell', () => {
  it('names zsh, bash and fish from a path or a login shell name', () => {
    expect(completionShell('/bin/zsh')).toBe('zsh');
    expect(completionShell('-bash')).toBe('bash');
    expect(completionShell('/opt/homebrew/bin/fish')).toBe('fish');
    expect(completionShell('/usr/bin/nu')).toBeUndefined();
    expect(completionShell(undefined)).toBeUndefined();
  });
});

describe('withBlock', () => {
  const block = ['fpath=(~/.codify/completions $fpath)', 'autoload -Uz compinit && compinit -i'];

  it('adds the block at the end, once, and removes it leaving the file as it was', () => {
    const original = 'export PATH=$HOME/bin:$PATH\n';
    const added = withBlock(original, block);
    expect(added).toBe(`${original}\n# >>> codify completion >>>\n${block.join('\n')}\n# <<< codify completion <<<\n`);
    expect(withBlock(added, block)).toBe(added);
    expect(withBlock(added, undefined)).toBe(original);
  });

  it('replaces a block in the middle and leaves a file without one alone', () => {
    const middle = `a\n\n# >>> codify completion >>>\nold\n# <<< codify completion <<<\nb\n`;
    expect(withBlock(middle, undefined)).toBe('a\nb\n');
    expect(withBlock('\n\nmine\n', undefined)).toBe('\n\nmine\n');
    expect(withBlock('', block)).toBe(`# >>> codify completion >>>\n${block.join('\n')}\n# <<< codify completion <<<\n`);
  });
});

describe('rcBlock', () => {
  // zsh, bash and fish complete inside WSL, not on the Windows host (paths there use backslashes)
  it.skipIf(process.platform === 'win32')('zsh gets fpath and either compdef or compinit, bash only without bash-completion, fish nothing', () => {
    const zsh = rcBlock('zsh', path.join(os.homedir(), '.codify/completions/_codify'), true)!;
    expect(zsh[0]).toBe('fpath=(~/.codify/completions $fpath)');
    expect(zsh[1]).toContain('compdef _codify codify');
    expect(zsh[1]).toContain('compinit -i');
    expect(rcBlock('bash', '/x/codify', true)).toBeUndefined();
    expect(rcBlock('bash', '/x/codify', false)).toEqual(['[ -r /x/codify ] && . /x/codify']);
    expect(rcBlock('fish', '/x/codify.fish', true)).toBeUndefined();
  });
});

describe('install and uninstall', () => {
  let home: string;
  const env = { ...process.env };

  beforeEach(() => {
    home = mkdtempSync(path.join(os.tmpdir(), 'codify-completion-'));
    vi.spyOn(os, 'homedir').mockReturnValue(home);
    process.env = { ...env, XDG_CACHE_HOME: path.join(home, '.cache'), XDG_CONFIG_HOME: path.join(home, '.config'), XDG_DATA_HOME: path.join(home, '.local/share'), ZDOTDIR: '' };
    refreshLists.mockResolvedValue({ resources: 144, templates: 42, updatedAt: new Date() });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.env = { ...env };
    rmSync(home, { force: true, recursive: true });
  });

  it.skipIf(process.platform === 'win32')('zsh: writes the script and the ~/.zshrc block, then removes both and the lists', async () => {
    writeFileSync(path.join(home, '.zshrc'), 'source $ZSH/oh-my-zsh.sh\n');
    const result = await installCompletion('zsh', [], '2.2.0');

    expect(result.changes).toEqual(['Wrote ~/.codify/completions/_codify', 'Added to ~/.zshrc:']);
    expect(result.lists).toMatchObject({ resources: 144, templates: 42 });
    expect(isInstalled('zsh')).toBe(true);
    expect(readFileSync(path.join(home, '.zshrc'), 'utf8')).toContain('# >>> codify completion >>>');

    // Installing again changes nothing in ~/.zshrc
    expect((await installCompletion('zsh', [], '2.2.0')).changes).toEqual(['Wrote ~/.codify/completions/_codify']);

    const removed = await uninstallCompletion('zsh');
    // The lists are mocked here, so there is no cache folder to remove
    expect(removed).toEqual(['Removed ~/.codify/completions/_codify', 'Removed the lines Codify added to ~/.zshrc']);
    expect(readFileSync(path.join(home, '.zshrc'), 'utf8')).toBe('source $ZSH/oh-my-zsh.sh\n');
    expect(isInstalled('zsh')).toBe(false);
  });

  it.skipIf(process.platform === 'win32')('fish: only a file in its completions folder', async () => {
    const result = await installCompletion('fish', [], '2.2.0');
    expect(result.changes).toEqual(['Wrote ~/.config/fish/completions/codify.fish']);
    expect(result.rcLines).toBeUndefined();
  });

  it('still installs offline: commands complete now, the lists come later', async () => {
    refreshLists.mockRejectedValue(new Error('fetch failed'));
    const result = await installCompletion('fish', [], '2.2.0');
    expect(result.lists).toBeUndefined();
    expect(result.listsError).toBe('fetch failed');
    expect(isInstalled('fish')).toBe(true);
  });
});
