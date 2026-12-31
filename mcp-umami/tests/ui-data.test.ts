import { describe, expect, it } from 'vitest';
import type { HeatmapResult } from '../src/heatmap.js';
import { clickGeometry, getAvailableModes, scrollGeometry } from '../src/ui/ui-data.js';

const result: HeatmapResult = {
  websiteId: 'private-site-id',
  websiteName: 'Store',
  websiteDomain: 'store.example.com',
  startAt: 1_790_000_000_000,
  endAt: 1_790_086_400_000,
  mode: 'click',
  path: '/checkout',
  pages: [],
  points: [
    { x: 100, y: 150, count: 1, pageH: 1_000, pageW: 800, pageX: 100, pageY: 50, viewportH: 600, viewportW: 400 },
    { x: 200, y: 250, count: 100, pageH: 1_000, pageW: 800, pageX: 0, pageY: 0, viewportH: 600, viewportW: 400 },
  ],
  scroll: {
    buckets: [
      { depth: -10, pageH: 1_000, pageW: 800, sessions: 2, viewportH: 600, viewportW: 400 },
      { depth: 120, pageH: 1_000, pageW: 800, sessions: 10, viewportH: 600, viewportW: 400 },
    ],
    pageH: 1_000,
    pageW: 800,
    totalSessions: 12,
    viewportH: 600,
    viewportW: 400,
  },
  snapshot: null,
  warnings: [],
};

describe('map geometry', () => {
  it('normalizes click points to page proportions and bounds count radii', () => {
    const geometry = clickGeometry(result, 400);

    expect(geometry).toMatchObject({ width: 400, height: 500 });
    expect(geometry.points[0]).toMatchObject({ x: 100, y: 100, label: '1 click' });
    expect(geometry.points[0]!.radius).toBeGreaterThanOrEqual(3);
    expect(geometry.points[1]!.radius).toBeLessThanOrEqual(18);
    expect(geometry.points[1]!.radius).toBeGreaterThan(geometry.points[0]!.radius);
  });

  it('returns an empty renderable page for invalid dimensions and absent snapshots', () => {
    const invalid = { ...result, points: result.points.map((point) => ({ ...point, pageW: 0 })) };

    expect(clickGeometry(invalid, 400).points).toEqual([]);
    expect(clickGeometry({ ...result, snapshot: null }, 400).width).toBe(400);
  });

  it('clamps scroll depth to 0-100 percent and retains sample labels', () => {
    const geometry = scrollGeometry(result);

    expect(geometry.buckets.map(({ depth }) => depth)).toEqual([0, 100]);
    expect(geometry.buckets.map(({ label }) => label)).toEqual(['2 sessions at 0%', '10 sessions at 100%']);
  });

  it('offers only modes that contain usable data', () => {
    expect(getAvailableModes(result)).toEqual(['click', 'scroll']);
    expect(getAvailableModes({ ...result, points: [], scroll: { ...result.scroll, buckets: [] } })).toEqual([]);
  });
});
