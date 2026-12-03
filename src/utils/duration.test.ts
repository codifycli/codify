import { describe, expect, it } from 'vitest';

import { formatDuration } from './duration.js';

describe('formatDuration', () => {
  it('Formats durations', () => {
    expect(formatDuration(0)).toEqual('<1s');
    expect(formatDuration(999)).toEqual('<1s');
    expect(formatDuration(3200)).toEqual('3s');
    expect(formatDuration(72_000)).toEqual('1m 12s');
    expect(formatDuration(245_000)).toEqual('4m 05s');
    expect(formatDuration(3_780_000)).toEqual('1h 03m');
  });
});
