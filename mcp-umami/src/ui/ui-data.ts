import type { HeatmapResult } from '../heatmap.js';

export interface ClickMark {
  x: number;
  y: number;
  radius: number;
  label: string;
}

export interface ClickMapGeometry {
  width: number;
  height: number;
  points: ClickMark[];
}

export function clickGeometry(result: HeatmapResult, width: number): ClickMapGeometry {
  const reference = result.points.find((point) =>
    Number.isFinite(point.pageW) && point.pageW > 0 && Number.isFinite(point.pageH) && point.pageH > 0,
  );
  if (!reference || !Number.isFinite(width) || width <= 0) return { width: 0, height: 0, points: [] };

  const height = Math.min(8_000, Math.max(1, (width * reference.pageH) / reference.pageW));
  const points = result.points.flatMap((point) => {
    if (
      ![point.x, point.y, point.count, point.pageW, point.pageH, point.pageX, point.pageY, point.viewportW, point.viewportH].every(Number.isFinite) ||
      point.pageW <= 0 || point.pageH <= 0 || point.viewportW <= 0 || point.viewportH <= 0 || point.count < 0
    ) return [];

    const pageX = point.x + point.pageX;
    const pageY = point.y + point.pageY;
    if (pageX < 0 || pageY < 0 || pageX > point.pageW || pageY > point.pageH) return [];
    const radius = Math.min(18, Math.max(3, 3 + Math.log1p(point.count) * 2.2));
    const count = point.count;
    return [{
      x: (pageX / point.pageW) * width,
      y: (pageY / point.pageH) * height,
      radius,
      label: `${count.toLocaleString('en-US')} ${count === 1 ? 'click' : 'clicks'}`,
    }];
  });
  return { width, height, points };
}

export function scrollGeometry(result: HeatmapResult): { buckets: Array<{ depth: number; sessions: number; label: string }> } {
  const buckets = result.scroll.buckets.flatMap((bucket) => {
    if (!Number.isFinite(bucket.depth) || !Number.isFinite(bucket.sessions) || bucket.sessions < 0) return [];
    const depth = Math.min(100, Math.max(0, bucket.depth));
    const sessions = bucket.sessions;
    return [{ depth, sessions, label: `${sessions.toLocaleString('en-US')} sessions at ${depth}%` }];
  });
  return { buckets };
}

export function getAvailableModes(result: HeatmapResult): Array<'click' | 'scroll'> {
  const modes: Array<'click' | 'scroll'> = [];
  if (clickGeometry(result, 400).points.length > 0) modes.push('click');
  if (scrollGeometry(result).buckets.length > 0) modes.push('scroll');
  return modes;
}
