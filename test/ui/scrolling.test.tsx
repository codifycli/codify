import { Console } from 'node:console';
import { stripVTControlCharacters } from 'node:util';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ApprovalPrompt } from '../../src/ui/components/default-component.js';
import { MultiSelect } from '../../src/ui/components/multi-select/MultiSelect.js';
import { CommandPreview, ProgressStatus, SubProgressDisplay } from '../../src/ui/components/progress/progress-display.js';
import { StaticSinkContext } from '../../src/ui/components/static-output.js';
import { scrollStart } from '../../src/ui/components/widgets/scroll-window.js';
import { cleanup, render } from '../utils/helpers/ink-testing-library.js';

if (!console.Console) {
  // @ts-expect-error - Polyfilling console.Console for test environment (required by patch-console/Ink)
  console.Console = Console;
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 30));
const DOWN = '\u001B[B';
const UP = '\u001B[A';
const plain = (frame: string | undefined) => stripVTControlCharacters(frame ?? '');

describe('Scrolling lists and screens', () => {
  afterEach(() => cleanup());

  it('scrollStart moves the window only when the selection leaves it', () => {
    expect(scrollStart(0, 3, 5, 20)).toBe(0);
    expect(scrollStart(0, 5, 5, 20)).toBe(1);
    expect(scrollStart(4, 2, 5, 20)).toBe(2);
    expect(scrollStart(10, 19, 5, 20)).toBe(15);
    expect(scrollStart(3, 1, 5, 4)).toBe(0);
  });

  it('a multi-select keeps its items in order while it scrolls, and wraps from the last to the first', async () => {
    const items = Array.from({ length: 12 }, (_, i) => ({ label: `item-${String(i).padStart(2, '0')}`, value: String(i) }));
    const { lastFrame, stdin } = render(<MultiSelect items={items} reservedRows={0} />, { rows: 8 });
    await tick();
    // 8 rows: the hints, the "more" lines, 5 items
    let frame = plain(lastFrame());
    expect(frame).toContain('item-04');
    expect(frame).not.toContain('item-05');
    expect(frame).toContain('↓ 7 more');

    for (let i = 0; i < 6; i++) {
      stdin.write(DOWN);
      // eslint-disable-next-line no-await-in-loop
      await tick();
    }

    frame = plain(lastFrame());
    const shown = frame.match(/item-\d+/g)!;
    expect(shown).toEqual([...shown].sort());
    expect(shown.at(-1)).toBe('item-06');
    expect(frame).toContain('↑ 2 more');

    // Up from the first item goes to the last
    cleanup();
    const second = render(<MultiSelect items={items} reservedRows={0} />, { rows: 8 });
    await tick();
    second.stdin.write(UP);
    await tick();
    expect(plain(second.lastFrame())).toContain('item-11');
  });

  describe('template approval', () => {
    const approval = (count: number) => ({
      lines: Array.from({ length: count }, (_, i) => `command-${i}`),
      question: 'Run these commands?',
      title: `${count} commands from templates`,
    });

    it('is redrawn with its question when it fits', async () => {
      const onAnswer = vi.fn();
      const { lastFrame, stdin } = render(<ApprovalPrompt approval={approval(3)} onAnswer={onAnswer} rows={30} />, { rows: 30 });
      await tick();
      expect(plain(lastFrame())).toContain('command-2');
      expect(plain(lastFrame())).toContain('Run these commands?');
      stdin.write('\r');
      await tick();
      expect(onAnswer).toHaveBeenCalledWith(true);
    });

    it('is printed once when it is taller than the terminal, and only the question is redrawn', async () => {
      // The sink receives what is printed once (like Ink's <Static>), lastFrame is what is redrawn
      const printed: React.ReactNode[] = [];
      const { lastFrame, stdin } = render(
        <StaticSinkContext.Provider value={(node) => printed.push(node)}>
          <ApprovalPrompt approval={approval(40)} onAnswer={vi.fn()} rows={20} />
        </StaticSinkContext.Provider>,
        { rows: 20 },
      );
      await tick();
      stdin.write(DOWN);
      await tick();
      expect(printed).toHaveLength(1);
      expect(plain(render(<>{printed[0]}</>).lastFrame())).toContain('command-39');
      expect(plain(lastFrame())).not.toContain('command-');
      expect(plain(lastFrame())).toContain('Run these commands?');
    });
  });

  describe('progress', () => {
    const progress = (count: number) => Array.from({ length: count }, (_, i) => ({
      label: `resource-${i}`,
      status: ProgressStatus.FINISHED,
    })) as never;

    it('shows as many resource rows as it is given, the others counted on one row', () => {
      const frame = plain(render(<SubProgressDisplay maxVisible={3} subProgresses={progress(8)} />).lastFrame());
      expect(frame.split('\n')).toHaveLength(3);
      expect(frame).toContain('and 6 others');
    });

    it('shortens the command preview', () => {
      const frame = plain(render(<CommandPreview commands={['a', 'b', 'c', 'd', 'e']} maxLines={2} />).lastFrame());
      expect(frame.split('\n').map((l) => l.trim())).toEqual(['d', 'e']);
    });
  });
});
