// In-app alerts. Three triggers:
//   1. A ZIP code crosses a threshold (none → watch, or anything → target)
//   2. A new NWS warning covers part of the service area
//   3. Denver-metro search interest for a roofing/siding keyword jumps
// Alerts are kept for the 7-day lookback window.

import { CONFIG } from './config.js';

const hash = (s) => { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) | 0; return (h >>> 0).toString(36); };

export function snapshotState(scored, trends) {
  const zipStatus = {};
  for (const r of Object.values(scored.zips)) if (r.status !== 'none') zipStatus[r.zip] = r.status;
  const trendsJumping = {};
  for (const [kw, s] of Object.entries(trends?.stats || {})) trendsJumping[kw] = !!s.jumping;
  return { zipStatus, warningIds: scored.warnings.map((w) => w.id), trendsJumping };
}

const TYPE_WORD = { hail: 'hail', wind: 'wind', snow: 'snow', rain: 'rain' };

function driverText(r) {
  const lead = r.byType && Object.values(r.byType).sort((a, b) => b.score - a.score)[0];
  if (!lead) return '';
  const type = Object.keys(r.byType).find((k) => r.byType[k] === lead);
  if (lead.mag == null) return TYPE_WORD[type];
  return `${TYPE_WORD[type]} ${lead.mag}${lead.unit === 'in' ? '"' : ' ' + lead.unit}`;
}

/**
 * @param prev   previous snapshotState (or null on the very first run)
 * @param curr   current snapshotState
 * @param ctx    { scored, zipInfo: {zip: {name}}, trends, asOf: Date, origin: 'daily'|'refresh' }
 */
export function buildAlerts(prev, curr, ctx) {
  const { scored, zipInfo, trends, asOf, origin } = ctx;
  const time = asOf.toISOString();
  const first = !prev;
  prev = prev || { zipStatus: {}, warningIds: [], trendsJumping: {} };
  const out = [];
  const name = (z) => `${z} ${zipInfo[z]?.name || ''}`.trim();

  // 1. threshold crossings
  const upTarget = [], upWatch = [];
  for (const [zip, st] of Object.entries(curr.zipStatus)) {
    const was = prev.zipStatus[zip] || 'none';
    if (st === 'target' && was !== 'target') upTarget.push(zip);
    else if (st === 'watch' && was === 'none') upWatch.push(zip);
  }
  const sortByScore = (a, b) => scored.zips[b].score - scored.zips[a].score;
  for (const [level, zips] of [['target', upTarget.sort(sortByScore)], ['watch', upWatch.sort(sortByScore)]]) {
    if (!zips.length) continue;
    const n = zips.length;
    const list = zips.slice(0, 8).map((z) => `${name(z)} (${driverText(scored.zips[z])})`).join(', ');
    out.push({
      id: `thr-${level}-${hash(zips.join(',') + time.slice(0, 10))}`,
      kind: 'threshold', severity: level === 'target' ? 'high' : 'medium', time, origin,
      title: level === 'target'
        ? `${n} ZIP code${n > 1 ? 's' : ''} reached Target — likely roof/siding damage`
        : `${n} ZIP code${n > 1 ? 's' : ''} moved to Watch`,
      body: `${first ? 'Current storm picture: ' : ''}${list}${n > 8 ? ` and ${n - 8} more` : ''}.`,
      zips,
    });
  }

  // 2. new NWS warnings
  for (const w of scored.warnings) {
    if (prev.warningIds.includes(w.id)) continue;
    const severe = ['Severe Thunderstorm Warning', 'Tornado Warning', 'Flash Flood Warning', 'Extreme Wind Warning', 'Ice Storm Warning', 'Blizzard Warning'].includes(w.event);
    const extra = [w.maxHail ? `hail up to ${w.maxHail}"` : '', w.maxWind ? `gusts to ${w.maxWind}` : ''].filter(Boolean).join(', ');
    out.push({
      id: `wrn-${w.id}`, kind: 'warning', severity: severe ? 'high' : 'medium', time: w.issued || time, origin,
      title: `NWS ${w.event} issued`,
      body: `${w.headline || w.areaDesc}${extra ? ` (${extra})` : ''}. Covers ${w.zips.length} ZIP code${w.zips.length > 1 ? 's' : ''} in the service area.`,
      zips: w.zips, warningId: w.id,
    });
  }

  // 3. search-interest jumps
  for (const [kw, s] of Object.entries(trends?.stats || {})) {
    if (!s.jumping || prev.trendsJumping[kw]) continue;
    out.push({
      id: `trd-${hash(kw + time.slice(0, 10))}`, kind: 'trends', severity: 'medium', time, origin,
      title: `Searches for “${kw}” jumped ${Math.round(s.changePct)}%`,
      body: `${CONFIG.trends.geoLabel} Google searches over the last 7 days are up ${Math.round(s.changePct)}% versus the 4 weeks before. Homeowners may be noticing damage.`,
      zips: [],
    });
  }
  return out;
}

export function mergeAlerts(existing, fresh, asOf) {
  const cutoff = asOf.getTime() - CONFIG.lookbackDays * 86400000;
  const map = new Map();
  for (const a of [...(existing || []), ...fresh]) if (new Date(a.time).getTime() >= cutoff && !map.has(a.id)) map.set(a.id, a);
  return [...map.values()].sort((a, b) => b.time.localeCompare(a.time));
}
