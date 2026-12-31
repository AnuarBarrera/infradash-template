import { readFileSync } from 'node:fs';
import type { ServiceConfig } from './config.js';
import type { HeatmapInput, HeatmapResult, Website } from './heatmap.js';
import { normalizeHeatmap } from './heatmap.js';

const REQUEST_TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const WEBSITE_PAGE_SIZE = 100;
const MAX_WEBSITES = 500;
const MAX_CONCURRENT_REQUESTS = 4;
const MAX_QUEUED_REQUESTS = 8;

export type UmamiErrorCode =
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'rate_limited'
  | 'server_error'
  | 'bad_request'
  | 'timeout'
  | 'network_error'
  | 'invalid_response'
  | 'response_too_large';

export class UmamiApiError extends Error {
  constructor(
    readonly code: UmamiErrorCode,
    readonly status?: number,
  ) {
    super(`Umami API request failed (${code}${status === undefined ? '' : `, HTTP ${status}`})`);
    this.name = 'UmamiApiError';
  }
}

class RequestLimiter {
  private active = 0;
  private readonly queue: Array<() => void> = [];

  async run<T>(operation: () => Promise<T>): Promise<T> {
    await this.acquire();
    try {
      return await operation();
    } finally {
      const next = this.queue.shift();
      if (next) next();
      else this.active--;
    }
  }

  private acquire(): Promise<void> {
    if (this.active < MAX_CONCURRENT_REQUESTS) {
      this.active++;
      return Promise.resolve();
    }
    if (this.queue.length >= MAX_QUEUED_REQUESTS) {
      return Promise.reject(new UmamiApiError('rate_limited', 429));
    }
    return new Promise((resolve) => this.queue.push(resolve));
  }
}

function errorCodeForStatus(status: number): UmamiErrorCode {
  if (status === 401) return 'unauthorized';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'not_found';
  if (status === 429) return 'rate_limited';
  if (status >= 500) return 'server_error';
  return 'bad_request';
}

async function readBoundedJson(response: Response): Promise<unknown> {
  const contentLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(contentLength) && contentLength > MAX_RESPONSE_BYTES) {
    await response.body?.cancel();
    throw new UmamiApiError('response_too_large', response.status);
  }
  if (!response.body) throw new UmamiApiError('invalid_response', response.status);

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_RESPONSE_BYTES) {
        await reader.cancel();
        throw new UmamiApiError('response_too_large', response.status);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const buffer = new Uint8Array(bytes);
  let offset = 0;
  for (const chunk of chunks) {
    buffer.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder().decode(buffer)) as unknown;
  } catch {
    throw new UmamiApiError('invalid_response', response.status);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export class UmamiClient {
  private readonly apiKey: string;
  private readonly requestLimiter = new RequestLimiter();

  constructor(
    private readonly config: ServiceConfig,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    this.apiKey = readFileSync(config.apiKeyFile, 'utf8').trim();
    if (!this.apiKey) throw new Error('Umami API key file is empty');
  }

  async listWebsites(): Promise<Website[]> {
    const byId = new Map<string, Website>();
    const addWebsites = (items: unknown[]) => {
      for (const item of items) {
        if (
          isRecord(item) &&
          typeof item.id === 'string' &&
          item.id.length > 0 &&
          typeof item.name === 'string' &&
          typeof item.domain === 'string' &&
          !byId.has(item.id)
        ) {
          byId.set(item.id, { id: item.id, name: item.name.slice(0, 256), domain: item.domain.slice(0, 253) });
        }
        if (byId.size >= MAX_WEBSITES) return;
      }
    };

    addWebsites(await this.listPages('me/websites'));
    if (byId.size >= MAX_WEBSITES) return [...byId.values()];

    const teams = await this.listPages('teams');
    for (const team of teams) {
      if (byId.size >= MAX_WEBSITES) break;
      if (!isRecord(team) || typeof team.id !== 'string' || team.id.length === 0) continue;
      const teamWebsites = await this.listPages(
        `teams/${encodeURIComponent(team.id)}/websites`,
        MAX_WEBSITES - byId.size,
      );
      addWebsites(teamWebsites);
    }
    return [...byId.values()];
  }

  async getHeatmap(input: HeatmapInput, website: Website): Promise<HeatmapResult> {
    if (input.websiteId !== website.id) throw new UmamiApiError('not_found', 404);
    const url = new URL(
      `websites/${encodeURIComponent(website.id)}/heatmaps`,
      `${this.config.umamiBaseUrl.replace(/\/+$/, '')}/`,
    );
    url.searchParams.set('startAt', String(input.startAt));
    url.searchParams.set('endAt', String(input.endAt));
    url.searchParams.set('mode', input.mode);
    if (input.path) url.searchParams.set('path', input.path);

    return normalizeHeatmap(await this.requestUrl(url), input, website, this.config.maxPoints);
  }

  private async request(path: string): Promise<unknown> {
    const url = new URL(path, `${this.config.umamiBaseUrl.replace(/\/+$/, '')}/`);
    return this.requestUrl(url);
  }

  private async listPages(path: string, limit = MAX_WEBSITES): Promise<unknown[]> {
    const items: unknown[] = [];
    const maxPages = Math.ceil(limit / WEBSITE_PAGE_SIZE);
    for (let page = 1; page <= maxPages && items.length < limit; page++) {
      const url = new URL(path, `${this.config.umamiBaseUrl.replace(/\/+$/, '')}/`);
      url.searchParams.set('page', String(page));
      url.searchParams.set('pageSize', String(WEBSITE_PAGE_SIZE));
      const payload = await this.requestUrl(url);

      // Older Umami versions returned an array without pagination metadata.
      if (Array.isArray(payload)) {
        if (page !== 1) throw new UmamiApiError('invalid_response');
        return payload.slice(0, limit);
      }
      if (!isRecord(payload) || !Array.isArray(payload.data)) {
        throw new UmamiApiError('invalid_response');
      }

      const pageItems = payload.data.slice(0, limit - items.length);
      items.push(...pageItems);
      const count = typeof payload.count === 'number' && Number.isFinite(payload.count) ? payload.count : undefined;
      if (pageItems.length === 0 || (count !== undefined && items.length >= count)) break;
      if (count === undefined && payload.data.length < WEBSITE_PAGE_SIZE) break;
    }
    return items;
  }

  private requestUrl(url: URL): Promise<unknown> {
    return this.requestLimiter.run(() => this.fetchAndRead(url));
  }

  private async fetchAndRead(url: URL): Promise<unknown> {
    let response: Response;
    try {
      response = await this.fetchImpl(url.toString(), {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${this.apiKey}`,
        },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      if (error instanceof DOMException && (error.name === 'AbortError' || error.name === 'TimeoutError')) {
        throw new UmamiApiError('timeout');
      }
      throw new UmamiApiError('network_error');
    }

    if (!response.ok) {
      await response.body?.cancel();
      throw new UmamiApiError(errorCodeForStatus(response.status), response.status);
    }
    return readBoundedJson(response);
  }
}
