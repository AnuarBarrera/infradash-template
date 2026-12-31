import { z } from 'zod';

export type HeatmapMode = 'click' | 'scroll';

export interface HeatmapInput {
  websiteId: string;
  startAt: number;
  endAt: number;
  mode: HeatmapMode;
  path?: string;
}

export interface Website {
  id: string;
  name: string;
  domain: string;
}

export interface HeatmapPoint {
  x: number;
  y: number;
  count: number;
  pageH: number;
  pageW: number;
  pageX: number;
  pageY: number;
  viewportH: number;
  viewportW: number;
}

export interface ScrollBucket {
  depth: number;
  pageH: number;
  pageW: number;
  sessions: number;
  viewportH: number;
  viewportW: number;
}

export interface HeatmapResult {
  websiteId: string;
  websiteName: string;
  websiteDomain: string;
  startAt: number;
  endAt: number;
  mode: HeatmapMode;
  path?: string;
  pages: Array<{ count: number; sessions: number; urlPath: string }>;
  points: HeatmapPoint[];
  scroll: {
    buckets: ScrollBucket[];
    pageH: number;
    pageW: number;
    totalSessions: number;
    viewportH: number;
    viewportW: number;
  };
  snapshot: {
    kind?: string;
    pageH: number;
    pageW: number;
    url?: string;
    viewportH: number;
    viewportW: number;
  } | null;
  warnings: string[];
}

const MAX_RANGE_DAYS = 90;
const MAX_PATH_LENGTH = 512;
const MAX_WEBSITE_ID_LENGTH = 128;
const MIN_SAMPLE_SESSIONS = 20;

const heatmapInputSchema = z
  .object({
    websiteId: z.string().trim().min(1).max(MAX_WEBSITE_ID_LENGTH),
    startAt: z.number().int().nonnegative(),
    endAt: z.number().int().positive(),
    mode: z.enum(['click', 'scroll']),
    path: z
      .string()
      .min(1)
      .max(MAX_PATH_LENGTH)
      .regex(/^\/(?!\/)/)
      .refine((value) => !/[\u0000-\u001f\u007f]/.test(value))
      .optional(),
  })
  .strict();

export class HeatmapInputError extends Error {
  constructor(message = 'Invalid heatmap query') {
    super(message);
    this.name = 'HeatmapInputError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown, minimum = 0): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= minimum ? value : undefined;
}

function dimensions(value: Record<string, unknown>): Pick<HeatmapPoint, 'pageH' | 'pageW' | 'pageX' | 'pageY' | 'viewportH' | 'viewportW'> | undefined {
  const pageH = finiteNumber(value.pageH, 1);
  const pageW = finiteNumber(value.pageW, 1);
  const pageX = finiteNumber(value.pageX);
  const pageY = finiteNumber(value.pageY);
  const viewportH = finiteNumber(value.viewportH, 1);
  const viewportW = finiteNumber(value.viewportW, 1);
  if ([pageH, pageW, pageX, pageY, viewportH, viewportW].some((number) => number === undefined)) {
    return undefined;
  }
  return { pageH: pageH!, pageW: pageW!, pageX: pageX!, pageY: pageY!, viewportH: viewportH!, viewportW: viewportW! };
}

function sanitizedSnapshotUrl(value: unknown, websiteDomain: string): string | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    const url = new URL(value);
    const domain = websiteDomain.toLowerCase().replace(/^\*\./, '');
    const host = url.hostname.toLowerCase();
    if (
      (url.protocol !== 'https:' && url.protocol !== 'http:') ||
      url.username ||
      url.password ||
      (host !== domain && !host.endsWith(`.${domain}`))
    ) {
      return undefined;
    }
    url.search = '';
    url.hash = '';
    return url.toString().replace(/\/$/, url.pathname === '/' ? '/' : '');
  } catch {
    return undefined;
  }
}

export function normalizeHeatmap(
  raw: unknown,
  input: HeatmapInput,
  website: Website,
  maxPoints = 5_000,
): HeatmapResult {
  const warnings: string[] = [];
  const response = isRecord(raw) ? raw : {};
  if (!isRecord(raw)) warnings.push('Umami returned an invalid heatmap response.');

  const pages: HeatmapResult['pages'] = [];
  if (Array.isArray(response.pages)) {
    let discarded = 0;
    for (const rawPage of response.pages) {
      if (pages.length >= 500) {
        warnings.push('Page list was capped at 500 entries.');
        break;
      }
      if (!isRecord(rawPage) || typeof rawPage.urlPath !== 'string') {
        discarded++;
        continue;
      }
      const count = finiteNumber(rawPage.count);
      const sessions = finiteNumber(rawPage.sessions);
      if (count === undefined || sessions === undefined || /[\u0000-\u001f\u007f]/.test(rawPage.urlPath)) {
        discarded++;
        continue;
      }
      pages.push({ count, sessions, urlPath: rawPage.urlPath.slice(0, 512) });
    }
    if (discarded > 0) warnings.push(`Discarded ${discarded} malformed page entries.`);
  } else {
    warnings.push('Umami did not return page summary data.');
  }

  const points: HeatmapResult['points'] = [];
  if (Array.isArray(response.points)) {
    let discarded = 0;
    let capped = false;
    for (const rawPoint of response.points) {
      if (points.length >= maxPoints) {
        capped = true;
        break;
      }
      if (!isRecord(rawPoint)) {
        discarded++;
        continue;
      }
      const x = finiteNumber(rawPoint.x);
      const y = finiteNumber(rawPoint.y);
      const count = finiteNumber(rawPoint.count);
      const size = dimensions(rawPoint);
      if (
        x === undefined ||
        y === undefined ||
        count === undefined ||
        !size ||
        x > size.viewportW ||
        y > size.viewportH
      ) {
        discarded++;
        continue;
      }
      points.push({ x, y, count, ...size });
    }
    if (discarded > 0) warnings.push(`Discarded ${discarded} malformed click points.`);
    if (capped) warnings.push(`Click point data was capped at ${maxPoints.toLocaleString('en-US')} entries.`);
  } else {
    warnings.push('Umami did not return click point data.');
  }

  const scrollRaw = isRecord(response.scroll) ? response.scroll : {};
  const buckets: HeatmapResult['scroll']['buckets'] = [];
  if (Array.isArray(scrollRaw.buckets)) {
    let discarded = 0;
    for (const rawBucket of scrollRaw.buckets) {
      if (buckets.length >= 500) {
        warnings.push('Scroll bucket data was capped at 500 entries.');
        break;
      }
      if (!isRecord(rawBucket)) {
        discarded++;
        continue;
      }
      const depth = finiteNumber(rawBucket.depth);
      const sessions = finiteNumber(rawBucket.sessions);
      const size = dimensions({ ...rawBucket, pageX: 0, pageY: 0 });
      if (depth === undefined || depth > 100 || sessions === undefined || !size) {
        discarded++;
        continue;
      }
      buckets.push({
        depth,
        sessions,
        pageH: size.pageH,
        pageW: size.pageW,
        viewportH: size.viewportH,
        viewportW: size.viewportW,
      });
    }
    if (discarded > 0) warnings.push(`Discarded ${discarded} malformed scroll buckets.`);
  } else {
    warnings.push('Umami did not return scroll bucket data.');
  }

  const scrollDimensions = dimensions({ ...scrollRaw, pageX: 0, pageY: 0 });
  const snapshotRaw = isRecord(response.snapshot) ? response.snapshot : undefined;
  const snapshotDimensions = snapshotRaw ? dimensions({ ...snapshotRaw, pageX: 0, pageY: 0 }) : undefined;
  const snapshot = snapshotRaw
    ? {
        ...(typeof snapshotRaw.kind === 'string' ? { kind: snapshotRaw.kind.slice(0, 40) } : {}),
        pageH: snapshotDimensions?.pageH ?? scrollDimensions?.pageH ?? 0,
        pageW: snapshotDimensions?.pageW ?? scrollDimensions?.pageW ?? 0,
        ...(sanitizedSnapshotUrl(snapshotRaw.url, website.domain)
          ? { url: sanitizedSnapshotUrl(snapshotRaw.url, website.domain) }
          : {}),
        viewportH: snapshotDimensions?.viewportH ?? scrollDimensions?.viewportH ?? 0,
        viewportW: snapshotDimensions?.viewportW ?? scrollDimensions?.viewportW ?? 0,
      }
    : null;

  if (response.mode !== undefined && response.mode !== input.mode) {
    warnings.push('Umami returned heatmap data with an unexpected mode.');
  }

  const sampleCount = input.mode === 'scroll'
    ? finiteNumber(scrollRaw.totalSessions) ?? 0
    : pages.reduce((total, page) => total + page.sessions, 0);
  if (sampleCount < MIN_SAMPLE_SESSIONS) {
    const measure = input.mode === 'scroll' ? 'sessions' : 'page-session counts';
    warnings.push(`Small sample: fewer than ${MIN_SAMPLE_SESSIONS} ${measure}; treat patterns as uncertain.`);
  }

  return {
    websiteId: website.id,
    websiteName: website.name.slice(0, 256),
    websiteDomain: website.domain.slice(0, 253),
    startAt: input.startAt,
    endAt: input.endAt,
    mode: input.mode,
    ...(input.path ? { path: input.path } : {}),
    pages,
    points,
    scroll: {
      buckets,
      pageH: scrollDimensions?.pageH ?? 0,
      pageW: scrollDimensions?.pageW ?? 0,
      totalSessions: finiteNumber(scrollRaw.totalSessions) ?? 0,
      viewportH: scrollDimensions?.viewportH ?? 0,
      viewportW: scrollDimensions?.viewportW ?? 0,
    },
    snapshot,
    warnings,
  };
}

export function summarizeHeatmap(result: HeatmapResult): string {
  const period = `${new Date(result.startAt).toISOString()} to ${new Date(result.endAt).toISOString()}`;
  const page = result.path ?? 'all pages';
  const sampleCount = result.mode === 'scroll'
    ? result.scroll.totalSessions
    : result.pages.reduce((total, item) => total + item.sessions, 0);
  const sample = result.mode === 'scroll'
    ? `${sampleCount.toLocaleString('en-US')} sessions`
    : `${sampleCount.toLocaleString('en-US')} (sum of per-page session counts)`;
  const observations = result.mode === 'click' ? `${result.points.length} click points` : `${result.scroll.buckets.length} scroll buckets`;
  const warning = result.warnings.length ? ` Warnings: ${result.warnings.join(' ')}` : '';
  return `Umami ${result.mode} heatmap for ${result.websiteName} (${result.websiteDomain}), ${page}, ${period}; sample: ${sample}; ${observations}.${warning}`;
}

export function parseHeatmapInput(input: unknown, maxRangeDays = MAX_RANGE_DAYS): HeatmapInput {
  const parsed = heatmapInputSchema.safeParse(input);
  if (!parsed.success || parsed.data.startAt >= parsed.data.endAt) {
    throw new HeatmapInputError();
  }

  const maximumRangeMs = maxRangeDays * 24 * 60 * 60 * 1_000;
  if (parsed.data.endAt - parsed.data.startAt > maximumRangeMs) {
    throw new HeatmapInputError('Heatmap date range cannot exceed the configured maximum');
  }

  return parsed.data;
}
