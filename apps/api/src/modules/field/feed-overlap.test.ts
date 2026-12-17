import { describe, expect, it } from 'vitest';
import { FEED_OVERLAP_SECONDS, pulledBefore } from './feed-overlap';

describe('feed overlap', () => {
  it('pulledBefore is the last pull minus the feed overlap', () => {
    const t = new Date('2026-12-16T10:00:00.000Z');
    expect(pulledBefore(t).getTime()).toBe(t.getTime() - FEED_OVERLAP_SECONDS * 1000);
    expect(pulledBefore(t).toISOString()).toBe('2026-12-16T09:58:00.000Z');
  });
});
