import { createServer as createHttpServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps/server';
import { loadConfig } from './config.js';
import { HeatmapInputError, parseHeatmapInput, summarizeHeatmap } from './heatmap.js';
import { UmamiApiError, UmamiClient } from './umami-client.js';

export interface UmamiOperations {
  listWebsites(): ReturnType<UmamiClient['listWebsites']>;
  getHeatmap: UmamiClient['getHeatmap'];
}

const websiteSchema = z.object({ id: z.string(), name: z.string(), domain: z.string() }).strict();
const heatmapOutputSchema = z.object({
  websiteId: z.string(),
  websiteName: z.string(),
  websiteDomain: z.string(),
  startAt: z.number(),
  endAt: z.number(),
  mode: z.enum(['click', 'scroll']),
  path: z.string().optional(),
  pages: z.array(z.object({ count: z.number(), sessions: z.number(), urlPath: z.string() }).strict()),
  points: z.array(z.object({
    x: z.number(), y: z.number(), count: z.number(), pageH: z.number(), pageW: z.number(), pageX: z.number(), pageY: z.number(), viewportH: z.number(), viewportW: z.number(),
  }).strict()),
  scroll: z.object({
    buckets: z.array(z.object({ depth: z.number(), pageH: z.number(), pageW: z.number(), sessions: z.number(), viewportH: z.number(), viewportW: z.number() }).strict()),
    pageH: z.number(), pageW: z.number(), totalSessions: z.number(), viewportH: z.number(), viewportW: z.number(),
  }).strict(),
  snapshot: z.object({ kind: z.string().optional(), pageH: z.number(), pageW: z.number(), url: z.string().optional(), viewportH: z.number(), viewportW: z.number() }).strict().nullable(),
  warnings: z.array(z.string()),
}).strict();
const HEATMAP_RESOURCE_URI = 'ui://umami/heatmap-app.html';
const MAX_HTTP_REQUEST_BYTES = 4 * 1024 * 1024;

export class RequestBodyTooLargeError extends Error {
  constructor() {
    super('MCP request body exceeds the 4 MiB limit');
    this.name = 'RequestBodyTooLargeError';
  }
}

function safeFailure(error: unknown): string {
  if (error instanceof HeatmapInputError) return 'Invalid heatmap query.';
  if (error instanceof UmamiApiError) return `Umami request failed (${error.code}${error.status ? `, HTTP ${error.status}` : ''}).`;
  return 'Umami request failed.';
}

export function createMcpServer(umami: UmamiOperations): McpServer {
  const server = new McpServer({ name: 'infradash-umami-heatmaps', version: '1.0.0' });
  const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true } as const;

  server.registerTool(
    'umami_list_websites',
    {
      title: 'List accessible Umami websites',
      description: 'List websites visible to the configured Umami read-only API key for heatmap selection.',
      inputSchema: z.object({}).strict(),
      outputSchema: z.object({ websites: z.array(websiteSchema) }).strict(),
      annotations: readOnly,
    },
    async () => {
      try {
        const websites = await umami.listWebsites();
        const output = { websites: websites.map(({ id, name, domain }) => ({ id, name, domain })) };
        return { content: [{ type: 'text', text: JSON.stringify(output) }], structuredContent: output };
      } catch (error) {
        return { content: [{ type: 'text', text: safeFailure(error) }], isError: true };
      }
    },
  );

  registerAppTool(
    server,
    'umami_get_heatmap',
    {
      title: 'Get Umami heatmap',
      description: 'Get bounded click or scroll heatmap data for an accessible website and date range.',
      inputSchema: z.object({
        websiteId: z.string(),
        startAt: z.number().int().nonnegative(),
        endAt: z.number().int().positive(),
        mode: z.enum(['click', 'scroll']),
        path: z.string().optional(),
      }).strict(),
      outputSchema: heatmapOutputSchema,
      annotations: readOnly,
      _meta: { ui: { resourceUri: HEATMAP_RESOURCE_URI } },
    },
    async (args) => {
      try {
        const input = parseHeatmapInput(args);
        const websites = await umami.listWebsites();
        const website = websites.find(({ id }) => id === input.websiteId);
        if (!website) return { content: [{ type: 'text', text: 'Website is not accessible to this Umami API key.' }], isError: true };
        const result = await umami.getHeatmap(input, website);
        return {
          content: [{ type: 'text', text: summarizeHeatmap(result) }],
          structuredContent: result,
        };
      } catch (error) {
        return { content: [{ type: 'text', text: safeFailure(error) }], isError: true };
      }
    },
  );

  registerAppResource(
    server,
    'Umami heatmap view',
    HEATMAP_RESOURCE_URI,
    { description: 'Interactive click and scroll heatmap visualization.' },
    async (uri) => ({
      contents: [{
        uri: uri.href,
        mimeType: RESOURCE_MIME_TYPE,
        text: readFileSync(resolve(process.cwd(), 'dist/ui/heatmap-app.html'), 'utf8'),
      }],
    }),
  );

  return server;
}

export function createRequestHandler(umami: UmamiOperations): (request: Request) => Promise<Response> {
  const mcp = createMcpHandler(() => createMcpServer(umami), { legacy: 'stateless' });
  return async (request) => {
    const url = new URL(request.url);
    if (url.pathname === '/healthz' && request.method === 'GET') {
      return Response.json({ status: 'ok' });
    }
    if (url.pathname === '/mcp') return mcp.fetch(request);
    return new Response('Not found', { status: 404 });
  };
}

export function readBoundedBody(
  request: import('node:http').IncomingMessage | import('node:stream').Readable,
  maxBytes = MAX_HTTP_REQUEST_BYTES,
): Promise<Buffer> {
  return new Promise((resolveBody, rejectBody) => {
    const chunks: Buffer[] = [];
    let bytes = 0;
    let settled = false;
    request.on('data', (chunk: Buffer | Uint8Array | string) => {
      if (settled) return;
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bytes += buffer.byteLength;
      if (bytes > maxBytes) {
        settled = true;
        chunks.length = 0;
        rejectBody(new RequestBodyTooLargeError());
        request.resume();
        return;
      }
      chunks.push(buffer);
    });
    request.once('end', () => {
      if (!settled) resolveBody(Buffer.concat(chunks, bytes));
    });
    request.once('error', (error) => {
      if (!settled) rejectBody(error);
    });
  });
}

async function toWebRequest(request: import('node:http').IncomingMessage): Promise<Request> {
  const protocol = request.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http';
  const host = request.headers.host ?? 'localhost';
  const contentLength = Number(request.headers['content-length']);
  if (Number.isFinite(contentLength) && contentLength > MAX_HTTP_REQUEST_BYTES) {
    request.resume();
    throw new RequestBodyTooLargeError();
  }
  const bodyBuffer = await readBoundedBody(request);
  const body = bodyBuffer.length ? bodyBuffer : undefined;
  return new Request(`${protocol}://${host}${request.url ?? '/'}`, {
    method: request.method,
    headers: request.headers as HeadersInit,
    ...(body && request.method !== 'GET' && request.method !== 'HEAD' ? { body, duplex: 'half' } as RequestInit : {}),
  });
}

async function main(): Promise<void> {
  const config = loadConfig(process.env);
  const umami = new UmamiClient(config);
  const handle = createRequestHandler(umami);
  const httpServer = createHttpServer(async (request, response) => {
    try {
      const result = await handle(await toWebRequest(request));
      response.writeHead(result.status, Object.fromEntries(result.headers.entries()));
      response.end(Buffer.from(await result.arrayBuffer()));
    } catch (error) {
      const tooLarge = error instanceof RequestBodyTooLargeError;
      response.writeHead(tooLarge ? 413 : 500, { 'content-type': 'application/json' });
      response.end(tooLarge ? '{"error":"Request body too large"}' : '{"error":"Internal server error"}');
    }
  });
  httpServer.listen(config.port, config.host);
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  void main();
}
