import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';

const temporaryDirectories: string[] = [];

function configuredEnvironment(): NodeJS.ProcessEnv {
  const directory = mkdtempSync(join(tmpdir(), 'mcp-umami-config-'));
  temporaryDirectories.push(directory);
  const keyFile = join(directory, 'api-key');
  writeFileSync(keyFile, 'umami_test_key\n', { mode: 0o600 });

  return {
    UMAMI_BASE_URL: 'http://umami:3000/api',
    UMAMI_API_KEY_FILE: keyFile,
    PORT: '8000',
  };
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe('loadConfig', () => {
  it('config rejects a missing API key file', () => {
    expect(() =>
      loadConfig({
        UMAMI_BASE_URL: 'http://umami:3000/api',
        UMAMI_API_KEY_FILE: '/tmp/mcp-umami-missing-key-file',
      }),
    ).toThrow();
  });

  it('config rejects a non-HTTP Umami base URL', () => {
    expect(() =>
      loadConfig({
        ...configuredEnvironment(),
        UMAMI_BASE_URL: 'ftp://umami:3000/api',
      }),
    ).toThrow();
  });

  it('config rejects a group- or world-readable API key file', () => {
    const environment = configuredEnvironment();
    chmodSync(environment.UMAMI_API_KEY_FILE!, 0o644);

    expect(() => loadConfig(environment)).toThrow('secure file permissions');
  });
});
