import { describe, expect, it } from 'vitest';
import { normalizeHeatmap, parseHeatmapInput, summarizeHeatmap } from '../src/heatmap.js';

const website = { id: 'site-123', name: 'Store', domain: 'store.example.com' };

const validInput = {
  websiteId: 'site-123',
  startAt: 1_790_000_000_000,
  endAt: 1_790_086_400_000,
  mode: 'click',
  path: '/checkout',
};

describe('parseHeatmapInput', () => {
  it('accepts a click query with a page path', () => {
    expect(parseHeatmapInput(validInput)).toEqual(validInput);
  });

  it('accepts a date range exactly 90 days long', () => {
    expect(
      parseHeatmapInput({
        ...validInput,
        startAt: 1_700_000_000_000,
        endAt: 1_707_776_000_000,
      }),
    ).toMatchObject({ startAt: 1_700_000_000_000, endAt: 1_707_776_000_000 });
  });

  it('rejects an inverted date range', () => {
    expect(() =>
      parseHeatmapInput({ ...validInput, startAt: validInput.endAt, endAt: validInput.startAt }),
    ).toThrow();
  });

  it('rejects a range longer than 90 days', () => {
    expect(() =>
      parseHeatmapInput({
        ...validInput,
        startAt: 1_700_000_000_000,
        endAt: 1_707_776_000_001,
      }),
    ).toThrow();
  });

  it('rejects an unsupported heatmap mode', () => {
    expect(() => parseHeatmapInput({ ...validInput, mode: 'replay' })).toThrow();
  });

  it('rejects a path containing control characters', () => {
    expect(() => parseHeatmapInput({ ...validInput, path: '/checkout\n/admin' })).toThrow();
  });

  it('rejects a path longer than 512 characters', () => {
    expect(() => parseHeatmapInput({ ...validInput, path: `/${'a'.repeat(512)}` })).toThrow();
  });
});

describe('heatmap response normalization', () => {
  const input = {
    websiteId: website.id,
    startAt: 1_790_000_000_000,
    endAt: 1_790_086_400_000,
    mode: 'click' as const,
    path: '/checkout',
  };

  it('keeps the documented click data and removes visitor/session identifiers', () => {
    const result = normalizeHeatmap(
      {
        mode: 'click',
        pages: [{ count: 11, sessions: 7, urlPath: '/checkout', visitorId: 'visitor-secret' }],
        points: [
          {
            x: 20,
            y: 40,
            count: 5,
            pageH: 1_200,
            pageW: 800,
            pageX: 0,
            pageY: 0,
            viewportH: 600,
            viewportW: 800,
            sessionId: 'session-secret',
          },
        ],
        scroll: { buckets: [], totalSessions: 0, pageH: 1_200, pageW: 800, viewportH: 600, viewportW: 800 },
        snapshot: {
          id: 'snapshot-secret',
          kind: 'replay',
          url: 'https://store.example.com/checkout?email=private@example.com#form',
          pageH: 1_200,
          pageW: 800,
          viewportH: 600,
          viewportW: 800,
        },
      },
      input,
      website,
    );

    expect(result.pages).toEqual([{ count: 11, sessions: 7, urlPath: '/checkout' }]);
    expect(result.points).toEqual([
      { x: 20, y: 40, count: 5, pageH: 1_200, pageW: 800, pageX: 0, pageY: 0, viewportH: 600, viewportW: 800 },
    ]);
    expect(result.snapshot?.url).toBe('https://store.example.com/checkout');
    expect(JSON.stringify(result)).not.toMatch(/visitor-secret|session-secret|snapshot-secret|private@example\.com/);
  });

  it('caps click points at 5,000 and discards malformed coordinates', () => {
    const point = {
      x: 20,
      y: 40,
      count: 1,
      pageH: 1_200,
      pageW: 800,
      pageX: 0,
      pageY: 0,
      viewportH: 600,
      viewportW: 800,
    };
    const points = Array.from({ length: 5_002 }, () => ({ ...point }));
    points[0] = { ...point, x: -1 };
    points[1] = { ...point, y: Number.NaN };

    const result = normalizeHeatmap(
      { mode: 'click', pages: [], points, scroll: {}, snapshot: {} },
      input,
      website,
    );

    expect(result.points).toHaveLength(5_000);
    expect(result.points.every(({ x, y }) => Number.isFinite(x) && x >= 0 && Number.isFinite(y) && y >= 0)).toBe(true);
  });

  it('honors the configured point cap', () => {
    const point = {
      x: 20,
      y: 40,
      count: 1,
      pageH: 1_200,
      pageW: 800,
      pageX: 0,
      pageY: 0,
      viewportH: 600,
      viewportW: 800,
    };

    const result = normalizeHeatmap(
      { mode: 'click', pages: [], points: [point, point, point], scroll: {}, snapshot: {} },
      input,
      website,
      2,
    );

    expect(result.points).toHaveLength(2);
    expect(result.warnings).toContain('Click point data was capped at 2 entries.');
  });

  it('returns empty datasets with a warning when points or scroll buckets are missing', () => {
    const result = normalizeHeatmap({ mode: 'click', pages: [] }, input, website);

    expect(result.points).toEqual([]);
    expect(result.scroll.buckets).toEqual([]);
    expect(result.warnings.length).toBeGreaterThan(0);
  });

  it('summarizes the website, path, mode, range, and session sample without causal claims', () => {
    const result = normalizeHeatmap(
      {
        mode: 'click',
        pages: [{ count: 11, sessions: 7, urlPath: '/checkout' }],
        points: [],
        scroll: {},
        snapshot: {},
      },
      input,
      website,
    );

    const summary = summarizeHeatmap(result);
    expect(summary).toContain('Store');
    expect(summary).toContain('/checkout');
    expect(summary).toContain('click');
    expect(summary).toContain('7 (sum of per-page session counts)');
    expect(summary).not.toMatch(/caused|proves|therefore/);
  });

  it('warns below 20 sessions and does not warn at the threshold', () => {
    const belowThreshold = normalizeHeatmap(
      { mode: 'click', pages: [{ count: 19, sessions: 19, urlPath: '/checkout' }], points: [], scroll: {} },
      input,
      website,
    );
    const atThreshold = normalizeHeatmap(
      { mode: 'click', pages: [{ count: 20, sessions: 20, urlPath: '/checkout' }], points: [], scroll: {} },
      input,
      website,
    );

    expect(belowThreshold.warnings).toContain('Small sample: fewer than 20 page-session counts; treat patterns as uncertain.');
    expect(atThreshold.warnings).not.toContain('Small sample: fewer than 20 page-session counts; treat patterns as uncertain.');
    expect(summarizeHeatmap(belowThreshold)).toContain('Small sample: fewer than 20 page-session counts');
  });
});
