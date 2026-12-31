import { afterEach, describe, expect, it, vi } from 'vitest';
import { Readable } from 'node:stream';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import type { HeatmapResult, Website } from '../src/heatmap.js';
import { createMcpServer, createRequestHandler, readBoundedBody, RequestBodyTooLargeError } from '../src/server.js';
import { UmamiApiError } from '../src/umami-client.js';

const website: Website = { id: 'site-1', name: 'Store', domain: 'store.example.com' };
const heatmap: HeatmapResult = {
  websiteId: website.id,
  websiteName: website.name,
  websiteDomain: website.domain,
  startAt: 1_790_000_000_000,
  endAt: 1_790_086_400_000,
  mode: 'click',
  path: '/checkout',
  pages: [{ urlPath: '/checkout', count: 10, sessions: 7 }],
  points: [],
  scroll: { buckets: [], pageH: 0, pageW: 0, totalSessions: 0, viewportH: 0, viewportW: 0 },
  snapshot: null,
  warnings: [],
};

function createFakeClient() {
  return {
    listWebsites: vi.fn(async () => [website]),
    getHeatmap: vi.fn(async () => heatmap),
  };
}

describe('MCP tools', () => {
  let client: Client | undefined;
  let server: ReturnType<typeof createMcpServer> | undefined;
  let clientTransport: InMemoryTransport | undefined;
  let serverTransport: InMemoryTransport | undefined;

  async function connect(fake = createFakeClient()) {
    client = new Client({ name: 'umami-test-client', version: '1.0.0' });
    server = createMcpServer(fake);
    [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    return fake;
  }

  afterEach(async () => {
    await client?.close();
    await server?.close();
    client = undefined;
    server = undefined;
    clientTransport = undefined;
    serverTransport = undefined;
  });

  it('lists exactly the two read-only heatmap tools', async () => {
    await connect();

    const result = await client!.listTools();
    expect(result.tools.map(({ name }) => name).sort()).toEqual(['umami_get_heatmap', 'umami_list_websites']);
    expect(result.tools.every(({ annotations }) => annotations?.readOnlyHint && annotations?.destructiveHint === false)).toBe(true);
    expect(result.tools.find(({ name }) => name === 'umami_get_heatmap')?._meta).toMatchObject({
      ui: { resourceUri: 'ui://umami/heatmap-app.html' },
    });
    await expect(client!.listResources()).resolves.toMatchObject({
      resources: [expect.objectContaining({ uri: 'ui://umami/heatmap-app.html' })],
    });
  });

  it('returns text and bounded structured data without identifiers', async () => {
    const fake = await connect();

    const result = await client!.callTool({
      name: 'umami_get_heatmap',
      arguments: {
        websiteId: website.id,
        startAt: heatmap.startAt,
        endAt: heatmap.endAt,
        mode: 'click',
        path: '/checkout',
      },
    });

    expect(result.content).toContainEqual(expect.objectContaining({ type: 'text', text: expect.stringContaining('7 (sum of per-page session counts)') }));
    expect(result.structuredContent).toMatchObject({ websiteId: website.id, path: '/checkout', points: [] });
    expect(JSON.stringify(result)).not.toMatch(/visitorId|sessionId|replay|visitor-secret/);
    expect(fake.listWebsites).toHaveBeenCalledOnce();
    expect(fake.getHeatmap).toHaveBeenCalledOnce();
  });

  it('rejects malformed heatmap parameters before querying Umami', async () => {
    const fake = await connect();

    const result = await client!.callTool({
      name: 'umami_get_heatmap',
      arguments: { websiteId: website.id, startAt: heatmap.endAt, endAt: heatmap.startAt, mode: 'click' },
    });

    expect(result.isError).toBe(true);
    expect(fake.listWebsites).not.toHaveBeenCalled();
    expect(fake.getHeatmap).not.toHaveBeenCalled();
  });

  it('does not query a website outside the accessible account', async () => {
    const fake = await connect();

    const result = await client!.callTool({
      name: 'umami_get_heatmap',
      arguments: {
        websiteId: 'not-accessible',
        startAt: heatmap.startAt,
        endAt: heatmap.endAt,
        mode: 'click',
      },
    });

    expect(result.isError).toBe(true);
    expect(fake.listWebsites).toHaveBeenCalledOnce();
    expect(fake.getHeatmap).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain('not-accessible');
  });

  it('maps upstream permission errors to a safe tool error', async () => {
    const fake = createFakeClient();
    fake.listWebsites.mockRejectedValueOnce(new UmamiApiError('forbidden', 403));
    await connect(fake);

    const result = await client!.callTool({ name: 'umami_list_websites', arguments: {} });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result)).toContain('forbidden');
    expect(JSON.stringify(result)).not.toMatch(/api.?key|secret|authorization/i);
  });

  it('serves a minimal health response without checking Umami or exposing secrets', async () => {
    const fake = createFakeClient();
    const handler = createRequestHandler(fake);
    const response = await handler(new Request('http://localhost:8000/healthz'));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ status: 'ok' });
    expect(fake.listWebsites).not.toHaveBeenCalled();
  });

  it('rejects an oversized HTTP request body before buffering it all', async () => {
    const request = Readable.from([Buffer.alloc(3), Buffer.alloc(3)]);

    await expect(readBoundedBody(request, 4)).rejects.toBeInstanceOf(RequestBodyTooLargeError);
  });
});
