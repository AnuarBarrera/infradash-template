import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { useApp } from '@modelcontextprotocol/ext-apps/react';
import type { HeatmapResult } from '../heatmap.js';
import { clickGeometry, getAvailableModes, scrollGeometry } from './ui-data.js';
import './heatmap.css';

function asHeatmap(value: unknown): value is HeatmapResult {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Partial<HeatmapResult>;
  return typeof record.websiteName === 'string' && typeof record.websiteDomain === 'string' &&
    Array.isArray(record.points) && typeof record.scroll === 'object' && record.scroll !== null;
}

function HeatmapApp() {
  const [result, setResult] = useState<HeatmapResult | null>(null);
  const [mode, setMode] = useState<'click' | 'scroll'>('click');
  const [bridgeError, setBridgeError] = useState<string | null>(null);
  const { isConnected, error } = useApp({
    appInfo: { name: 'Umami Heatmap View', version: '1.0.0' },
    capabilities: {},
    onAppCreated: (app) => {
      app.ontoolresult = (toolResult) => {
        if (asHeatmap(toolResult.structuredContent)) {
          setResult(toolResult.structuredContent);
          setMode(toolResult.structuredContent.mode);
          setBridgeError(null);
        } else {
          setBridgeError('The host did not provide supported heatmap data.');
        }
      };
    },
  });

  const modes = result ? getAvailableModes(result) : [];
  const selectedMode = modes.includes(mode) ? mode : modes[0];
  const clickMap = result ? clickGeometry(result, 440) : null;
  const scrollMap = result ? scrollGeometry(result) : null;
  const sample = result ? (selectedMode === 'scroll' ? result.scroll.totalSessions : result.pages.reduce((sum, page) => sum + page.sessions, 0)) : 0;
  const sampleLabel = selectedMode === 'scroll'
    ? `${sample.toLocaleString()} sessions`
    : `${sample.toLocaleString()} (sum of per-page session counts)`;

  return (
    <main>
      <header>
        <p className="eyebrow">UMAMI · {selectedMode ?? result?.mode ?? 'HEATMAP'}</p>
        <h1>{result ? result.websiteName : 'Heatmap insights'}</h1>
        {result && <p>{result.websiteDomain} · {result.path ?? 'All pages'}</p>}
        {result && <p className="range">{new Date(result.startAt).toLocaleString()} – {new Date(result.endAt).toLocaleString()} · Sample: {sampleLabel}</p>}
      </header>
      {modes.length > 1 && (
        <nav aria-label="Heatmap mode">
          {modes.map((available) => <button key={available} aria-pressed={selectedMode === available} onClick={() => setMode(available)}>{available === 'click' ? 'Clicks' : 'Scroll depth'}</button>)}
        </nav>
      )}
      {!result && <p role="status">{bridgeError ?? (error ? 'Could not connect to the MCP Apps host.' : isConnected ? 'Run umami_get_heatmap to display a map.' : 'Connecting to the MCP Apps host…')}</p>}
      {result && selectedMode === 'click' && clickMap && clickMap.points.length > 0 && (
        <section aria-label="Click map">
          <svg viewBox={`0 0 ${clickMap.width} ${clickMap.height}`} role="img" aria-label={`Click heatmap for ${result.path ?? 'all pages'}`}>
            <rect width={clickMap.width} height={clickMap.height} rx="12" className="page" />
            {clickMap.points.map((point, index) => <circle key={index} cx={point.x} cy={point.y} r={point.radius} aria-label={point.label}><title>{point.label}</title></circle>)}
          </svg>
          <p>{clickMap.points.length.toLocaleString()} click locations · larger circles indicate more clicks</p>
        </section>
      )}
      {result && selectedMode === 'scroll' && scrollMap && scrollMap.buckets.length > 0 && (
        <section aria-label="Scroll depth map">
          <div className="scroll-page" role="img" aria-label="Scroll depth and session distribution">
            {scrollMap.buckets.map((bucket, index) => <div key={index} className="scroll-band" style={{ top: `${bucket.depth}%`, opacity: Math.max(0.16, Math.min(0.9, bucket.sessions / Math.max(1, result.scroll.totalSessions))) }} aria-label={bucket.label}><span>{bucket.label}</span></div>)}
          </div>
          <p>{scrollMap.buckets.length} scroll depth buckets · {result.scroll.totalSessions.toLocaleString()} sessions</p>
        </section>
      )}
      {result && (!selectedMode || (selectedMode === 'click' && !clickMap?.points.length) || (selectedMode === 'scroll' && !scrollMap?.buckets.length)) && <p role="status">No usable {mode} data was returned for this query.</p>}
      {result?.warnings.map((warning, index) => <p className="warning" key={index}>{warning}</p>)}
      {result && <p className="note">Patterns describe observed activity; they do not establish why visitors acted.</p>}
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<HeatmapApp />);
