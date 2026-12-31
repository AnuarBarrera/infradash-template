import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';

export interface ServiceConfig {
  host: string;
  port: number;
  umamiBaseUrl: string;
  apiKeyFile: string;
  maxRangeDays: number;
  maxPoints: number;
}

const DEFAULT_MAX_RANGE_DAYS = 90;
const DEFAULT_MAX_POINTS = 5_000;

function boundedInteger(
  rawValue: string | undefined,
  fallback: number,
  minimum: number,
  maximum: number,
  label: string,
): number {
  if (rawValue === undefined || rawValue.trim() === '') return fallback;
  const value = Number(rawValue);
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw new Error(`Invalid ${label} configuration`);
  }
  return value;
}

export function loadConfig(env: NodeJS.ProcessEnv): ServiceConfig {
  const environment = z
    .object({
      UMAMI_BASE_URL: z.string().trim().min(1),
      UMAMI_API_KEY_FILE: z.string().trim().min(1),
    })
    .safeParse(env);

  if (!environment.success) {
    throw new Error('UMAMI_BASE_URL and UMAMI_API_KEY_FILE are required');
  }

  let baseUrl: URL;
  try {
    baseUrl = new URL(environment.data.UMAMI_BASE_URL);
  } catch {
    throw new Error('UMAMI_BASE_URL must be a valid HTTP URL');
  }

  if (
    (baseUrl.protocol !== 'http:' && baseUrl.protocol !== 'https:') ||
    !baseUrl.hostname ||
    baseUrl.username ||
    baseUrl.password ||
    baseUrl.search ||
    baseUrl.hash
  ) {
    throw new Error('UMAMI_BASE_URL must be an HTTP URL without credentials, query, or fragment');
  }

  const apiKeyFile = resolve(environment.data.UMAMI_API_KEY_FILE);
  try {
    const keyFileStats = statSync(apiKeyFile);
    if (!keyFileStats.isFile() || !readFileSync(apiKeyFile, 'utf8').trim()) {
      throw new Error('invalid key file');
    }
    if ((keyFileStats.mode & 0o077) !== 0) throw new Error('UMAMI_API_KEY_FILE must have secure file permissions (owner only)');
  } catch (error) {
    if (error instanceof Error && error.message === 'UMAMI_API_KEY_FILE must have secure file permissions (owner only)') {
      throw error;
    }
    throw new Error('UMAMI_API_KEY_FILE must point to a readable, non-empty file');
  }

  const normalizedPath = baseUrl.pathname.replace(/\/+$/, '');
  return {
    host: env.HOST?.trim() || '0.0.0.0',
    port: boundedInteger(env.PORT, 8000, 1, 65_535, 'PORT'),
    umamiBaseUrl: `${baseUrl.origin}${normalizedPath}`,
    apiKeyFile,
    maxRangeDays: boundedInteger(
      env.MAX_HEATMAP_RANGE_DAYS,
      DEFAULT_MAX_RANGE_DAYS,
      1,
      DEFAULT_MAX_RANGE_DAYS,
      'MAX_HEATMAP_RANGE_DAYS',
    ),
    maxPoints: boundedInteger(env.MAX_HEATMAP_POINTS, DEFAULT_MAX_POINTS, 1, DEFAULT_MAX_POINTS, 'MAX_HEATMAP_POINTS'),
  };
}
