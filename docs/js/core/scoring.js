// Turns normalized storm events into a per-ZIP status and 0–100 score.
//
// Status (what the sales team acts on)
//   target – at least one damage-level storm touched the ZIP in the last 7 days
//   watch  – at least one watch-level storm touched it
//   none   – nothing meaningful
// Score (how to rank ZIPs inside a status)
//   strongest event score + 15% of the strongest event of each other storm type
//   (+ a small boost while Denver-metro roofing searches are jumping), capped at 100.
//   event score = severity points × evidence confidence × recency.
//   Severity points: watch level 30–59, damage level 60–95 (95 at the "extreme" value),
//   leaving headroom so multiple storm types and search interest can still separate ZIPs.

import { CONFIG, TYPES } from './config.js';
import { prepare, distanceToPrepared, preparedIntersect, haversineMi } from './geo.js';

const prepCache = new WeakMap();
function prepFor(feature) {
  let p = prepCache.get(feature);
  if (!p) { p = prepare(feature.geometry); prepCache.set(feature, p); }
  return p;
}

const clamp01 = (x) => Math.max(0, Math.min(1, x));

function thresholdFor(ev) {
  if (ev.type === 'rain' && ev.sub === 'total') return CONFIG.rainReportTotal;
  return CONFIG.thresholds[ev.type];
}

function normalizedMag(ev) {
  if (ev.mag == null) return null;
  const u = (ev.unit || '').toLowerCase();
  if (ev.type === 'wind' && (u === 'kt' || u === 'kts' || u === 'knots')) return ev.mag * 1.15078;
  return ev.mag;
}

/** Decide watch/damage level and severity points for one event. */
export function classify(ev) {
  const thr = thresholdFor(ev);
  const mag = normalizedMag(ev);
  let level = null, points = 0;
  if (ev.forceLevel) {
    level = ev.forceLevel;
    points = level === 'damage' ? 65 : 40;
  } else if (mag == null) {
    if (ev.damageNoMag) { level = 'damage'; points = 70; }
  } else if (mag >= thr.damage) {
    level = 'damage';
    points = 60 + 35 * clamp01((mag - thr.damage) / (thr.extreme - thr.damage));
  } else if (mag >= thr.watch) {
    level = 'watch';
    points = 30 + 29 * clamp01((mag - thr.watch) / (thr.damage - thr.watch));
  }
  // Radar hail without a strong "severe hail" probability is only a watch signal.
  if (ev.kind === 'radar' && level === 'damage' && (ev.sevProb ?? 0) < 50) { level = 'watch'; points = 55; }
  return { level, points };
}

/** ZIPs that mostly sit outside the service circle rank lower (50% weight if almost none is inside). */
export function areaFactor(props) {
  const pct = props.inAreaPct ?? 100;
  return 0.5 + 0.5 * (pct / 100);
}

export function recencyFactor(timeIso, asOf) {
  const ageDays = (asOf.getTime() - new Date(timeIso).getTime()) / 86400000;
  const { fullDays, minFactor } = CONFIG.recency;
  if (ageDays <= fullDays) return 1;
  return 1 - (1 - minFactor) * clamp01((ageDays - fullDays) / (CONFIG.lookbackDays - fullDays));
}

/**
 * @param {object} p
 * @param {object} p.zips      FeatureCollection of ZIP polygons (properties.zip etc.)
 * @param {Array}  p.events    normalized events (mutated: level, points, score, zips added)
 * @param {Array}  p.warnings  normalized NWS warnings (mutated: zips added)
 * @param {object} p.zones     NWS zone lookup {id: {zips}}
 * @param {object} p.trends    trends summary (may be null)
 * @param {Date}   p.asOf
 */
export function scoreZips({ zips, events, warnings, zones, trends, asOf }) {
  const feats = zips.features;
  const byZip = new Map(feats.map((f) => [f.properties.zip, f]));
  const result = {};
  for (const f of feats) {
    result[f.properties.zip] = { zip: f.properties.zip, status: 'none', score: 0, byType: {}, eventIds: [], warningIds: [] };
  }

  const kept = [];
  for (const ev of events) {
    const { level, points } = classify(ev);
    if (!level) continue;
    ev.level = level;
    ev.points = Math.round(points);
    ev.score = points * (CONFIG.confidence[ev.kind] ?? 0.5) * recencyFactor(ev.time, asOf);
    let hit = [];
    // Only storms inside the service area count. Edge ZIP codes can stretch far outside the
    // circle, so a model estimate counts only if the ZIP's center is (nearly) inside it.
    if (ev.zip) hit = byZip.has(ev.zip) && byZip.get(ev.zip).properties.distMi <= CONFIG.radiusMi + 5 ? [ev.zip] : [];
    else if (haversineMi(CONFIG.center.lat, CONFIG.center.lon, ev.lat, ev.lon) > CONFIG.radiusMi + (ev.radiusMi || 0)) continue;
    else {
      const r = ev.radiusMi || 0;
      for (const f of feats) if (distanceToPrepared([ev.lon, ev.lat], prepFor(f), r) <= r) hit.push(f.properties.zip);
    }
    if (!hit.length) continue;
    ev.zips = hit;
    kept.push(ev);
    for (const z of hit) {
      const R = result[z];
      R.eventIds.push(ev.id);
      const cur = R.byType[ev.type];
      if (!cur || ev.score > cur.score || (ev.level === 'damage' && cur.level !== 'damage'))
        R.byType[ev.type] = { eventId: ev.id, level: ev.level, score: ev.score, mag: ev.mag, unit: ev.unit, kind: ev.kind, time: ev.time, desc: ev.desc, sub: ev.sub };
    }
  }

  // Warnings → ZIPs (polygon if the NWS drew one, otherwise the zones it was issued for)
  const keptWarnings = [];
  for (const w of warnings) {
    let hit = [];
    if (w.geometry) {
      const wp = prepare(w.geometry);
      for (const f of feats) if (preparedIntersect(wp, prepFor(f))) hit.push(f.properties.zip);
    } else {
      const s = new Set();
      for (const zid of w.zones) for (const z of zones[zid]?.zips || []) s.add(z);
      hit = [...s];
    }
    if (!hit.length) continue;
    w.zips = hit;
    keptWarnings.push(w);
    for (const z of hit) result[z].warningIds.push(w.id);
  }

  const trendsJump = !!trends?.anyJump;
  for (const R of Object.values(result)) {
    const types = Object.values(R.byType);
    if (!types.length) continue;
    R.status = types.some((t) => t.level === 'damage') ? 'target' : 'watch';
    // Damage-level evidence always outranks watch-level evidence when picking the lead driver.
    const sorted = types.sort((a, b) => (b.level === 'damage') - (a.level === 'damage') || b.score - a.score);
    let score = sorted[0].score + 0.15 * sorted.slice(1).reduce((s, t) => s + t.score, 0);
    if (trendsJump) score += CONFIG.trends.maxBoost;
    score *= areaFactor(byZip.get(R.zip).properties);
    R.score = Math.min(100, Math.round(score));
    R.lead = sorted[0].eventId;
    for (const t of Object.values(R.byType)) t.score = Math.round(t.score);
  }

  const list = Object.values(result);
  const summary = {
    target: list.filter((r) => r.status === 'target').length,
    watch: list.filter((r) => r.status === 'watch').length,
    homesTarget: list.filter((r) => r.status === 'target').reduce((s, r) => s + (byZip.get(r.zip).properties.homes || 0), 0),
    eventsByType: Object.fromEntries(TYPES.map((t) => [t, kept.filter((e) => e.type === t).length])),
    warnings: keptWarnings.length,
  };
  return { zips: result, events: kept, warnings: keptWarnings, summary };
}
