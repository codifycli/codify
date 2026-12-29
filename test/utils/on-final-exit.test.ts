import xterm from '@xterm/headless';
import * as pty from 'node-pty';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const APP = path.join(ROOT, 'test/utils/fixtures/final-exit-app.tsx');

/** Runs the fixture in a terminal and returns the screen once it exits */
async function runApp(ending: string): Promise<string> {
  const term = new xterm.Terminal({ allowProposedApi: true, cols: 60, rows: 20 });
  const child = pty.spawn(path.join(ROOT, 'node_modules/.bin/tsx'), ['--no-warnings=ExperimentalWarning', APP, ending], {
    cols: 60, cwd: ROOT, env: { ...process.env, FORCE_COLOR: '0' } as Record<string, string>, rows: 20,
  });
  child.onData((data) => term.write(data));
  await new Promise((resolve) => {
    child.onExit(resolve);
  });
  await new Promise<void>((resolve) => {
    term.write('', resolve);
  });

  const buffer = term.buffer.active;
  const lines: string[] = [];
  for (let i = 0; i < buffer.length; i++) lines.push(buffer.getLine(i)!.translateToString(true));
  term.dispose();
  return lines.join('\n').trim();
}

// A plain process.on('exit') listener can't be tested the same way: whether Ink's final render erases or reorders its
// text depends on a render being pending at exit, so the result depends on timing.
// Windows: the fixture is started through node_modules/.bin/tsx, a shell script there
describe.skipIf(process.platform === 'win32')('onFinalExit', () => {
  it('writes after the final render of a mounted Ink app', async () => {
    const screen = await runApp('exit');
    expect(screen).toMatch(/^render \d+\nline 2\nline 3\n\nEXIT MESSAGE$/);
  });

  it('writes on exit after Ink unmounted, and when the process ends on its own', async () => {
    expect(await runApp('unmount')).toMatch(/^render \d+\nline 2\nline 3\n\nEXIT MESSAGE$/);
    expect(await runApp('natural')).toMatch(/^render \d+\nline 2\nline 3\n\nEXIT MESSAGE$/);
  });
});
