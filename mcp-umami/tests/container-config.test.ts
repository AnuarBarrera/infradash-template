import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '../..');

function serviceBlock(compose: string, name: string): string {
  const start = compose.indexOf(`  ${name}:`);
  if (start < 0) return '';
  const rest = compose.slice(start);
  const nextService = rest.slice(1).search(/^  [a-zA-Z0-9_-]+:\s*$/m);
  return nextService < 0 ? rest : rest.slice(0, nextService + 1);
}

describe('container configuration', () => {
  it('keeps the MCP on the isolated network with a stable host-routable address and mounts the API key as a file secret', () => {
    const compose = readFileSync(resolve(root, 'docker-compose.monitoring.yml'), 'utf8');
    const service = serviceBlock(compose, 'mcp-umami');

    expect(service).not.toMatch(/\n\s+ports:/);
    expect(service).toContain('ipv4_address: 172.30.0.3');
    expect(service).toContain('UMAMI_BASE_URL=http://umami:3000/api');
    expect(service).toContain('UMAMI_API_KEY_FILE=/run/secrets/umami_api_key');
    expect(service).toContain('umami_api_key');
    expect(service).toContain('MCP_UMAMI_UID');
    expect(service).not.toMatch(/DATABASE_URL|DATABASE_URI|PGPASSWORD/);
    expect(service).toMatch(/depends_on:[\s\S]*umami/);
    expect(compose).toMatch(/umami_api_key:\s*\n\s+file:\s*\$\{UMAMI_API_KEY_FILE/);
  });

  it('enables Umami native MCP and does not couple existing MCP services to the new one', () => {
    const compose = readFileSync(resolve(root, 'docker-compose.monitoring.yml'), 'utf8');
    const umami = serviceBlock(compose, 'umami');
    const heatmap = serviceBlock(compose, 'mcp-umami');
    expect(umami).toContain('MCP_ENABLED=1');
    expect(umami).toContain('- umami_mcp_internal');
    expect(heatmap).toMatch(/networks:\s*\n\s+umami_mcp_internal:\s*\n\s+ipv4_address:\s*172\.30\.0\.3/);
    expect(heatmap).not.toContain('- default');
    expect(compose).toMatch(/umami_mcp_internal:\s*\n\s+internal:\s*true/);
    for (const serviceName of ['mcp-grafana', 'mcp-postgres']) {
      expect(serviceBlock(compose, serviceName)).not.toMatch(/depends_on:[\s\S]*mcp-umami/);
    }
  });

  it('uses a non-root runtime and copies only compiled server, UI, and production dependencies', () => {
    const dockerfile = readFileSync(resolve(root, 'mcp-umami/Dockerfile'), 'utf8');
    expect(dockerfile).toMatch(/FROM node:22-alpine AS builder/);
    expect(dockerfile).toContain('npm ci');
    expect(dockerfile).toContain('npm run build:server');
    expect(dockerfile).toContain('npm run build:ui');
    expect(dockerfile).toContain('npm ci --omit=dev');
    expect(dockerfile).toContain('USER node');
    expect(dockerfile).toContain('dist/server');
    expect(dockerfile).toContain('dist/ui/heatmap-app.html');
    expect(dockerfile).not.toMatch(/COPY\s+\.\s/);
  });
});
