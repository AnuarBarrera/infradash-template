import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config.js';
import { UmamiClient } from '../src/umami-client.js';

const temporaryDirectories: string[] = [];
const API_KEY = 'umami_test_api_key';
const website = { id: 'site/123', name: 'Store', domain: 'store.example.com' };

function createClient(fetchImpl: typeof fetch) {
  const directory = mkdtempSync(join(tmpdir(), 'mcp-umami-client-'));
  temporaryDirectories.push(directory);
  const apiKeyFile = join(directory, 'api-key');
  writeFileSync(apiKeyFile, `${API_KEY}\n`, { mode: 0o600 });
  const config = loadConfig({
    UMAMI_BASE_URL: 'http://umami:3000/api/',
    UMAMI_API_KEY_FILE: apiKeyFile,
  });
  return new UmamiClient(config, fetchImpl);
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe('UmamiClient', () => {
  it('lists account websites and ignores fields outside the public website shape', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify([{ ...website, id: 'site-123', secret: 'discard-me' }]), { status: 200 }),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify([]), { status: 200 }));
    const client = createClient(fetchImpl);

    await expect(client.listWebsites()).resolves.toEqual([
      { id: 'site-123', name: 'Store', domain: 'store.example.com' },
    ]);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const [request, init] = fetchImpl.mock.calls[0]!;
    const url = new URL(String(request));
    expect(url.origin + url.pathname).toBe('http://umami:3000/api/me/websites');
    expect(url.searchParams.get('page')).toBe('1');
    expect(url.searchParams.get('pageSize')).toBe('100');
    expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${API_KEY}`);
    expect(new Headers(init?.headers).get('accept')).toBe('application/json');
  });

  it('combines paginated personal and team websites without duplicates', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = new URL(String(input));
      if (url.pathname === '/api/me/websites') {
        return new Response(JSON.stringify({ data: [], count: 0, page: 1, pageSize: 100 }), { status: 200 });
      }
      if (url.pathname === '/api/teams') {
        return new Response(JSON.stringify({ data: [{ id: 'team/1' }], count: 1, page: 1, pageSize: 100 }), {
          status: 200,
        });
      }
      if (url.pathname === '/api/teams/team%2F1/websites' && url.searchParams.get('page') === '1') {
        return new Response(
          JSON.stringify({ data: [{ ...website, id: 'shared-site', discarded: true }], count: 2, page: 1, pageSize: 1 }),
          { status: 200 },
        );
      }
      if (url.pathname === '/api/teams/team%2F1/websites' && url.searchParams.get('page') === '2') {
        return new Response(
          JSON.stringify({ data: [{ id: 'team-site', name: 'Team store', domain: 'team.example.com' }], count: 2, page: 2, pageSize: 1 }),
          { status: 200 },
        );
      }
      throw new Error(`Unexpected Umami request: ${url.pathname}`);
    });
    const client = createClient(fetchImpl);

    await expect(client.listWebsites()).resolves.toEqual([
      { id: 'shared-site', name: 'Store', domain: 'store.example.com' },
      { id: 'team-site', name: 'Team store', domain: 'team.example.com' },
    ]);
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    const requestedPages = fetchImpl.mock.calls
      .map(([input]) => new URL(String(input)))
      .filter((url) => url.pathname === '/api/teams/team%2F1/websites')
      .map((url) => [url.searchParams.get('page'), url.searchParams.get('pageSize')]);
    expect(requestedPages).toEqual([['1', '100'], ['2', '100']]);
  });

  it('encodes a website id and path as URL components, not as extra API routes', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({ mode: 'click', pages: [], points: [], scroll: {}, snapshot: {} }),
        { status: 200 },
      ),
    );
    const client = createClient(fetchImpl);
    const input = {
      websiteId: website.id,
      startAt: 1_790_000_000_000,
      endAt: 1_790_086_400_000,
      mode: 'click' as const,
      path: '/producto?color=azul #resumen ü',
    };

    await client.getHeatmap(input, website);

    const [request] = fetchImpl.mock.calls[0]!;
    const url = new URL(String(request));
    expect(url.pathname).toBe('/api/websites/site%2F123/heatmaps');
    expect(url.searchParams.get('path')).toBe(input.path);
    expect(url.searchParams.get('startAt')).toBe(String(input.startAt));
    expect(url.searchParams.get('endAt')).toBe(String(input.endAt));
    expect(url.searchParams.get('mode')).toBe('click');
  });

  it('does not fetch a website absent from the accessible website list', async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    const client = createClient(fetchImpl);

    await expect(
      client.getHeatmap(
        {
          websiteId: 'another-site',
          startAt: 1_790_000_000_000,
          endAt: 1_790_086_400_000,
          mode: 'click',
        },
        website,
      ),
    ).rejects.toMatchObject({ code: 'not_found' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each([
    [401, 'unauthorized'],
    [403, 'forbidden'],
    [429, 'rate_limited'],
    [500, 'server_error'],
  ] as const)('maps HTTP %i to a safe %s error', async (status, code) => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(`body includes ${API_KEY} and private details`, { status }),
    );
    const client = createClient(fetchImpl);

    const error = await client.listWebsites().then(
      () => {
        throw new Error('Expected the request to fail');
      },
      (reason: unknown) => reason,
    );
    expect(error).toMatchObject({ code });
    expect(error).toBeInstanceOf(Error);
    if (!(error instanceof Error)) throw new Error('Expected an Error instance');
    expect(error.message).not.toContain(API_KEY);
    expect(error.message).not.toContain('private details');
  });

  it('maps an aborted request to a safe timeout error', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockRejectedValue(new DOMException('aborted', 'AbortError'));
    const client = createClient(fetchImpl);

    await expect(client.listWebsites()).rejects.toMatchObject({ code: 'timeout' });
  });

  it('rejects a response that exceeds the configured byte limit', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response('x'.repeat(4 * 1024 * 1024 + 1), { status: 200 }),
    );
    const client = createClient(fetchImpl);

    await expect(client.listWebsites()).rejects.toMatchObject({ code: 'response_too_large' });
  });

  it('bounds concurrent requests to Umami', async () => {
    let active = 0;
    let maximumActive = 0;
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async () => {
      active++;
      maximumActive = Math.max(maximumActive, active);
      await new Promise((resolve) => setTimeout(resolve, 10));
      active--;
      return new Response('[]', { status: 200 });
    });
    const client = createClient(fetchImpl);

    const results = await Promise.allSettled(Array.from({ length: 13 }, () => client.listWebsites()));

    expect(maximumActive).toBeLessThanOrEqual(4);
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
    expect(results.find((result) => result.status === 'rejected')).toMatchObject({ reason: { code: 'rate_limited' } });
  });
});
