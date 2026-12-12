import { useStdout } from 'ink';
import { useEffect, useState } from 'react';

/**
 * The terminal's width and height, updated when it's resized (Ink redraws on resize but doesn't re-render components,
 * so a screen that sizes itself to the terminal needs this). Props win, for tests. The height is unlimited when unknown
 * (tests, pipes), so nothing scrolls there. Ink's useWindowSize falls back to the size of the terminal the process runs
 * in instead, which makes tests depend on the machine running them.
 */
export function useTerminalSize(fixed: { columns?: number; rows?: number } = {}): { columns: number; rows: number } {
  const { stdout } = useStdout();
  const stream = stdout as NodeJS.WriteStream | undefined;
  const [size, setSize] = useState(() => ({ columns: stream?.columns, rows: stream?.rows }));

  useEffect(() => {
    if (!stream?.on || (fixed.columns !== undefined && fixed.rows !== undefined)) return;
    const resized = () => setSize({ columns: stream.columns, rows: stream.rows });
    stream.on('resize', resized);
    return () => {
      stream.off('resize', resized);
    };
  }, [stream, fixed.columns, fixed.rows]);

  return {
    columns: fixed.columns ?? size.columns ?? 80,
    rows: fixed.rows ?? size.rows ?? Number.POSITIVE_INFINITY,
  };
}
