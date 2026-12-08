import { describe, expect, it } from 'vitest';

import { formatAge } from './relative-time.js';

const now = new Date('2026-12-08T12:00:00Z');
const ago = (ms: number) => new Date(now.getTime() - ms).toISOString();
const DAY = 86_400_000;

describe('formatAge', () => {
  it('says how long ago something happened', () => {
    expect(formatAge(ago(10_000), now)).toBe('just now');
    expect(formatAge(ago(60_000), now)).toBe('1 minute ago');
    expect(formatAge(ago(5 * 3_600_000), now)).toBe('5 hours ago');
    expect(formatAge(ago(DAY), now)).toBe('yesterday');
    expect(formatAge(ago(3 * DAY), now)).toBe('3 days ago');
    expect(formatAge(ago(8 * DAY), now)).toBe('last week');
    expect(formatAge(ago(21 * DAY), now)).toBe('3 weeks ago');
    expect(formatAge('2026-03-10T12:00:00Z', now)).toBe('in March');
    expect(formatAge('2025-03-10T12:00:00Z', now)).toBe('in March 2025');
  });

  it('is empty without a valid date', () => {
    expect(formatAge(null, now)).toBe('');
    expect(formatAge('not a date', now)).toBe('');
  });
});
