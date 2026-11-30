// One full scan: pull every weather source for the 7-day window, score ZIPs, build alerts.
// Shared by the daily job (Node) and the in-app "Refresh now" button (browser).

import { CONFIG } from './config.js';
import { fetchStormReports, fetchRadarHail, fetchModel, fetchStations, fetchWarnings } from './sources.js';
import { scoreZips } from './scoring.js';
import { snapshotState, buildAlerts, mergeAlerts } from './alerts.js';

export const SOURCE_INFO = {
  reports: { name: 'NWS local storm reports', detail: 'Spotter, public and mesonet reports of hail, gusts, snow and flooding (via Iowa Environmental Mesonet)', kind: 'report' },
  radar: { name: 'NOAA radar hail signatures', detail: 'NEXRAD hail detections from the NCEI Severe Weather Data Inventory', kind: 'radar' },
  model: { name: 'Open-Meteo weather model', detail: 'Hourly wind gusts, rain and snowfall for every ZIP code', kind: 'model' },
  stations: { name: 'NWS airport weather stations', detail: `Measured gusts and rain at ${CONFIG.sources.stations.join(', ')}`, kind: 'station' },
  warnings: { name: 'NWS warnings', detail: 'Severe thunderstorm, tornado, high wind, winter storm and flash flood warnings', kind: null },
  trends: { name: 'Google Trends (Denver metro)', detail: CONFIG.trends.keywords.join(', '), kind: null },
};

export async function runScan({ zips, zones, asOf = new Date(), trends = null, prev = null, origin = 'daily', onProgress = () => {} }) {
  const end = new Date(asOf);
  const start = new Date(end.getTime() - CONFIG.lookbackDays * 86400000);
  const zipPoints = zips.features.map((f) => f.properties);

  const jobs = {
    reports: () => fetchStormReports(start, end),
    radar: () => fetchRadarHail(start, end),
    model: () => fetchModel(zipPoints, start, end),
    stations: () => fetchStations(start, end),
    warnings: () => fetchWarnings(start, end),
  };
  const fetchedAt = new Date().toISOString();
  const results = await Promise.all(Object.entries(jobs).map(async ([id, fn]) => {
    const t0 = Date.now();
    try {
      const data = await fn();
      onProgress(id, 'ok');
      return [id, { ok: true, data, ms: Date.now() - t0 }];
    } catch (e) {
      onProgress(id, 'failed');
      return [id, { ok: false, error: String(e.message || e), ms: Date.now() - t0 }];
    }
  }));

  const sources = [];
  let events = [];
  let warnings = [];
  for (const [id, r] of results) {
    const info = SOURCE_INFO[id];
    let data = r.data;
    let status = r.ok ? 'ok' : 'failed';
    // If a source is down, keep its last good data that still falls inside the window.
    if (!r.ok && prev) {
      if (id === 'warnings') data = (prev.warnings || []).filter((w) => new Date(w.issued) >= start);
      else data = (prev.events || []).filter((e) => e.kind === info.kind && new Date(e.time) >= start);
      if (data.length) status = 'stale';
    }
    data = data || [];
    sources.push({ id, name: info.name, detail: info.detail, status, error: r.error || null, count: data.length, fetchedAt: r.ok ? fetchedAt : prev?.sources?.find((s) => s.id === id)?.fetchedAt || null });
    if (id === 'warnings') warnings = data;
    else events = events.concat(data.map((e) => ({ ...e })));
  }
  sources.push({
    id: 'trends', name: SOURCE_INFO.trends.name, detail: SOURCE_INFO.trends.detail,
    status: !trends ? 'failed' : trends.stale ? 'stale' : 'ok', error: trends?.error || null,
    count: trends?.series?.length || 0, fetchedAt: trends?.fetchedAt || null,
  });

  const scored = scoreZips({ zips, events, warnings: warnings.map((w) => ({ ...w })), zones, trends, asOf: end });
  const state = snapshotState(scored, trends);
  const zipInfo = Object.fromEntries(zipPoints.map((p) => [p.zip, p]));
  const fresh = buildAlerts(prev?.state || null, state, { scored, zipInfo, trends, asOf: end, origin });
  const alerts = mergeAlerts(prev?.alerts, fresh, end);

  return {
    version: 1,
    generatedAt: new Date().toISOString(),
    asOf: end.toISOString(),
    windowStart: start.toISOString(),
    origin,
    sources,
    summary: scored.summary,
    zips: scored.zips,
    events: scored.events.map(compactEvent),
    warnings: scored.warnings.map(compactWarning),
    trends,
    alerts,
    newAlertIds: fresh.map((a) => a.id),
    state,
  };
}

function compactEvent(e) {
  const o = { ...e };
  for (const k of Object.keys(o)) if (o[k] === undefined || o[k] === null || o[k] === false) delete o[k];
  o.score = Math.round(e.score);
  return o;
}

function compactWarning(w) {
  const round = (c) => (typeof c[0] === 'number' ? [Math.round(c[0] * 1e4) / 1e4, Math.round(c[1] * 1e4) / 1e4] : c.map(round));
  return { ...w, geometry: w.geometry ? { type: w.geometry.type, coordinates: round(w.geometry.coordinates) } : null };
}
