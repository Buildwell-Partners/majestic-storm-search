// Fetchers for every free weather source. All of these send CORS headers, so the
// same code runs in the daily GitHub job (Node) and in the app's "Refresh now".
// Each fetcher returns normalized events:
//   { id, type: hail|wind|snow|rain, kind: report|radar|model|station, source, mag, unit,
//     time (ISO), lat, lon, radiusMi, place, desc, zip? (model only), sub? }

import { CONFIG } from './config.js';
import { haversineMi } from './geo.js';

const isNode = typeof window === 'undefined';
const NWS_HEADERS = isNode
  ? { 'User-Agent': 'MajesticStormSearch/1.0 (internal storm-tracking tool)', Accept: 'application/geo+json' }
  : { Accept: 'application/geo+json' };

async function getJson(url, headers = {}, tries = 3) {
  let lastErr;
  for (let i = 1; i <= tries; i++) {
    try {
      const r = await fetch(url, { headers, cache: 'no-store' });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return await r.json();
    } catch (e) {
      lastErr = e;
      if (i < tries) await new Promise((res) => setTimeout(res, 1200 * i));
    }
  }
  throw lastErr;
}

const round = (n, d = 2) => (n == null || Number.isNaN(n) ? null : Math.round(n * 10 ** d) / 10 ** d);
const inReach = (lat, lon, extraMi = 0) =>
  haversineMi(CONFIG.center.lat, CONFIG.center.lon, lat, lon) <= CONFIG.radiusMi + 15 + extraMi;
const pad = (n) => String(n).padStart(2, '0');
const ymdhm = (d) =>
  `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}`;
const ymd = (d) => `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}`;

// ---------------------------------------------------------------------------
// 1. NWS / IEM Local Storm Reports (spotters, public, mesonet gusts, snow totals)
// ---------------------------------------------------------------------------
const LSR_MAP = {
  HAIL: { type: 'hail' },
  'MARINE HAIL': { type: 'hail' },
  'TSTM WND GST': { type: 'wind' },
  'NON-TSTM WND GST': { type: 'wind' },
  'HIGH SUST WINDS': { type: 'wind' },
  'TSTM WND DMG': { type: 'wind', damageNoMag: true },
  'NON-TSTM WND DMG': { type: 'wind', damageNoMag: true },
  TORNADO: { type: 'wind', damageNoMag: true },
  FUNNEL: null,
  SNOW: { type: 'snow' },
  'HEAVY SNOW': { type: 'snow' },
  BLIZZARD: { type: 'snow', damageNoMag: true },
  'ICE STORM': { type: 'snow', damageNoMag: true, sub: 'ice' },
  'FREEZING RAIN': { type: 'snow', sub: 'ice' },
  SLEET: null,
  'HEAVY RAIN': { type: 'rain', sub: 'total' },
  RAIN: { type: 'rain', sub: 'total' },
  'FLASH FLOOD': { type: 'rain', damageNoMag: true },
  FLOOD: { type: 'rain', damageNoMag: true },
};

export async function fetchStormReports(start, end) {
  const url =
    `https://mesonet.agron.iastate.edu/geojson/lsr.geojson?sts=${ymdhm(start)}&ets=${ymdhm(end)}` +
    `&wfos=${CONFIG.sources.lsrWfos.join(',')}`;
  const gj = await getJson(url);
  const out = [];
  const seen = new Set(); // the same report is often repeated in several NWS summary products
  for (const f of gj.features || []) {
    const p = f.properties;
    const m = LSR_MAP[p.typetext];
    if (!m) continue;
    const lat = Number(p.lat), lon = Number(p.lon);
    if (!inReach(lat, lon)) continue;
    const mag = p.magf != null ? Number(p.magf) : p.magnitude !== '' ? Number(p.magnitude) : null;
    const key = `${p.valid}|${lat}|${lon}|${p.typetext}|${p.magnitude}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      id: `lsr-${p.valid}-${lat}-${lon}-${p.typetext}-${p.magnitude}`.replace(/\s+/g, '_'),
      type: m.type,
      kind: 'report',
      source: `NWS storm report (${p.source || 'spotter'})`,
      mag: Number.isFinite(mag) && mag > 0 ? mag : null,
      unit: (p.unit || '').toLowerCase(),
      damageNoMag: !!m.damageNoMag,
      sub: m.sub || (p.qualifier === 'M' ? 'measured' : p.qualifier === 'E' ? 'estimated' : undefined),
      time: p.valid,
      lat, lon,
      radiusMi: CONFIG.footprintMi[m.type],
      place: `${p.city}${p.county ? `, ${p.county} Co.` : ''}`,
      desc: `${titleCase(p.typetext)}${mag ? ` ${mag} ${p.unit || ''}` : ''}${p.remark ? ` — ${p.remark}` : ''}`.trim(),
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// 2. NOAA NEXRAD radar hail signatures (NCEI Severe Weather Data Inventory)
// ---------------------------------------------------------------------------
export async function fetchRadarHail(start, end) {
  const { lat, lon } = CONFIG.center;
  const dLat = (CONFIG.radiusMi + 10) / 69, dLon = (CONFIG.radiusMi + 10) / 53;
  const bbox = [lon - dLon, lat - dLat, lon + dLon, lat + dLat].map((v) => v.toFixed(3)).join(',');
  // SWDI date ranges are whole UTC days; trim to the exact window afterwards.
  const endDay = new Date(end.getTime() + 86400000);
  const url = `https://www.ncei.noaa.gov/swdiws/json/nx3hail/${ymd(start)}:${ymd(endDay)}?bbox=${bbox}`;
  const j = await getJson(url);
  const rows = j.result || [];
  const out = [];
  for (const r of rows) {
    const t = new Date(r.ZTIME);
    if (t < start || t > end) continue;
    const m = /POINT \(([-\d.]+) ([-\d.]+)\)/.exec(r.SHAPE || '');
    if (!m) continue;
    const plon = Number(m[1]), plat = Number(m[2]);
    const prob = Number(r.PROB), sev = Number(r.SEVPROB), size = Number(r.MAXSIZE);
    if (!(prob >= CONFIG.radarMinProb) || !(size > 0) || !inReach(plat, plon)) continue;
    out.push({
      id: `radar-${r.WSR_ID}-${r.CELL_ID}-${r.ZTIME}`,
      type: 'hail', kind: 'radar', source: `NOAA radar ${r.WSR_ID}`,
      mag: size, unit: 'in', time: t.toISOString(), lat: plat, lon: plon,
      radiusMi: CONFIG.footprintMi.radar, sevProb: sev, prob,
      place: '', desc: `Radar-estimated hail up to ${size}" (hail chance ${prob}%, severe ${sev}%)`,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// 3. Open-Meteo model history per ZIP (wind gusts, hourly rain, 24-h snow, ice-dam)
// ---------------------------------------------------------------------------
export async function fetchModel(zips, start, end) {
  const out = [];
  const startDate = toLocalDate(start), endDate = toLocalDate(end);
  const ageDays = (Date.now() - end.getTime()) / 86400000;
  const host = ageDays > 60 ? 'https://historical-forecast-api.open-meteo.com' : 'https://api.open-meteo.com';
  const batch = 50;
  for (let i = 0; i < zips.length; i += batch) {
    const chunk = zips.slice(i, i + batch);
    const params = new URLSearchParams({
      latitude: chunk.map((z) => z.lat).join(','),
      longitude: chunk.map((z) => z.lon).join(','),
      hourly: 'precipitation,snowfall,wind_gusts_10m',
      daily: 'temperature_2m_max',
      start_date: startDate, end_date: endDate,
      timezone: CONFIG.timezone, wind_speed_unit: 'mph', precipitation_unit: 'inch', temperature_unit: 'fahrenheit',
    });
    let res = await getJson(`${host}/v1/forecast?${params}`);
    if (!Array.isArray(res)) res = [res];
    res.forEach((r, k) => out.push(...modelEventsForZip(chunk[k], r, start, end)));
  }
  return out;
}

function modelEventsForZip(z, r, start, end) {
  const h = r.hourly || {};
  const times = (h.time || []).map((t) => localToDate(t, r.utc_offset_seconds));
  const inWin = times.map((t) => t >= start && t <= end);
  const events = [];
  const T = CONFIG.thresholds;
  const mk = (type, mag, unit, time, desc, extra = {}) => ({
    id: `model-${type}-${z.zip}${extra.sub ? '-' + extra.sub : ''}`, type, kind: 'model', source: 'Open-Meteo weather model',
    mag: round(mag, 2), unit, time: time.toISOString(), lat: z.lat, lon: z.lon, zip: z.zip, radiusMi: 0,
    place: `${z.name} ${z.zip}`, desc, ...extra,
  });

  // wind gust max
  let gi = -1;
  (h.wind_gusts_10m || []).forEach((v, i) => { if (inWin[i] && v != null && (gi < 0 || v > h.wind_gusts_10m[gi])) gi = i; });
  if (gi >= 0 && h.wind_gusts_10m[gi] >= T.wind.watch)
    events.push(mk('wind', h.wind_gusts_10m[gi], 'mph', times[gi], `Model wind gust ${Math.round(h.wind_gusts_10m[gi])} mph`));

  // hourly rain max
  let pi = -1;
  (h.precipitation || []).forEach((v, i) => {
    // rain only: precipitation minus the water in snowfall (snow ≈ 10:1)
    const rain = v - (h.snowfall?.[i] || 0) / 10;
    if (inWin[i] && rain > 0 && (pi < 0 || rain > h.precipitation[pi] - (h.snowfall?.[pi] || 0) / 10)) pi = i;
  });
  if (pi >= 0) {
    const rain = h.precipitation[pi] - (h.snowfall?.[pi] || 0) / 10;
    if (rain >= T.rain.watch) events.push(mk('rain', rain, 'in/hr', times[pi], `Model rain ${rain.toFixed(2)}" in one hour`));
  }

  // rolling 24-hour snowfall max, and 7-day total
  const snow = h.snowfall || [];
  let best = 0, bestEnd = -1, run = 0, total = 0;
  const q = [];
  snow.forEach((v, i) => {
    if (!inWin[i]) return;
    const s = v || 0;
    total += s; q.push(s); run += s;
    if (q.length > 24) run -= q.shift();
    if (run > best) { best = run; bestEnd = i; }
  });
  if (bestEnd >= 0 && best >= T.snow.watch)
    events.push(mk('snow', best, 'in', times[bestEnd], `Model snowfall ${best.toFixed(1)}" in 24 hrs`));

  // ice-dam conditions: enough snow plus a run of sub-freezing days
  const tmax = r.daily?.temperature_2m_max || [];
  let freezeRun = 0, maxFreezeRun = 0;
  for (const t of tmax) { freezeRun = t != null && t <= 32 ? freezeRun + 1 : 0; maxFreezeRun = Math.max(maxFreezeRun, freezeRun); }
  if (total >= CONFIG.iceDam.minSnow7dIn && maxFreezeRun >= CONFIG.iceDam.minFreezingDays)
    events.push(mk('snow', null, '', end, `Ice-dam conditions: ${total.toFixed(1)}" of snow in 7 days with ${maxFreezeRun} days in a row below freezing`, { sub: 'icedam', forceLevel: 'watch' }));

  return events;
}

// ---------------------------------------------------------------------------
// 4. NWS airport weather stations (measured gusts and hourly rain)
// ---------------------------------------------------------------------------
export async function fetchStations(start, end) {
  const out = [];
  const T = CONFIG.thresholds;
  await Promise.all(CONFIG.sources.stations.map(async (id) => {
    const url = `https://api.weather.gov/stations/${id}/observations?start=${start.toISOString()}&end=${end.toISOString()}`;
    let j;
    try { j = await getJson(url, NWS_HEADERS, 2); } catch { return; }
    let gust = null, gustT = null, rain = null, rainT = null, lat = null, lon = null;
    for (const f of j.features || []) {
      const p = f.properties;
      if (f.geometry) [lon, lat] = f.geometry.coordinates;
      const g = p.windGust?.value; // km/h
      if (g != null && (gust == null || g > gust)) { gust = g; gustT = p.timestamp; }
      const pr = p.precipitationLastHour?.value; // mm
      if (pr != null && (rain == null || pr > rain)) { rain = pr; rainT = p.timestamp; }
    }
    if (lat == null) return;
    const gustMph = gust != null ? gust * 0.621371 : null;
    const rainIn = rain != null ? rain / 25.4 : null;
    if (gustMph != null && gustMph >= T.wind.watch)
      out.push({ id: `stn-${id}-wind`, type: 'wind', kind: 'station', source: `NWS station ${id}`, mag: round(gustMph, 0), unit: 'mph',
        sub: 'measured', time: new Date(gustT).toISOString(), lat, lon, radiusMi: CONFIG.footprintMi.station, place: id,
        desc: `Measured gust ${Math.round(gustMph)} mph at ${id}` });
    if (rainIn != null && rainIn >= T.rain.watch)
      out.push({ id: `stn-${id}-rain`, type: 'rain', kind: 'station', source: `NWS station ${id}`, mag: round(rainIn, 2), unit: 'in/hr',
        time: new Date(rainT).toISOString(), lat, lon, radiusMi: CONFIG.footprintMi.station, place: id,
        desc: `Measured ${rainIn.toFixed(2)}" of rain in one hour at ${id}` });
  }));
  return out;
}

// ---------------------------------------------------------------------------
// 5. NWS warnings (hail/wind/winter/flood) issued in the window
// ---------------------------------------------------------------------------
export async function fetchWarnings(start, end) {
  let url = `https://api.weather.gov/alerts?area=${CONFIG.sources.nwsAlertsArea}&start=${start.toISOString()}&end=${end.toISOString()}&limit=500`;
  const all = [];
  for (let page = 0; url && page < 10; page++) {
    const j = await getJson(url, NWS_HEADERS);
    all.push(...(j.features || []));
    url = j.features?.length && j.pagination?.next ? j.pagination.next : null;
  }
  // Collapse updates/continuations of the same warning (same VTEC event number).
  const groups = new Map();
  for (const f of all) {
    const p = f.properties;
    if (!CONFIG.warningEvents[p.event]) continue;
    const vtec = (p.parameters?.VTEC || [])[0] || '';
    const m = /\/[A-Z]\.([A-Z]{3})\.([A-Z]{4})\.([A-Z]{2})\.([A-Z])\.(\d{4})\./.exec(vtec);
    const key = m ? `${m[2]}.${m[3]}.${m[4]}.${m[5]}` : p.id;
    const action = m ? m[1] : 'NEW';
    const g = groups.get(key) || { key, msgs: [] };
    g.msgs.push({ f, action, sent: p.sent });
    groups.set(key, g);
  }
  const out = [];
  for (const g of groups.values()) {
    g.msgs.sort((a, b) => a.sent.localeCompare(b.sent));
    const first = g.msgs[0].f.properties;
    const lastMsg = g.msgs[g.msgs.length - 1];
    const last = lastMsg.f.properties;
    const withGeom = [...g.msgs].reverse().find((m) => m.f.geometry);
    const zones = [...new Set(g.msgs.flatMap((m) => (m.f.properties.affectedZones || []).map((u) => u.split('/').pop())))];
    const num = (v) => (v == null ? null : parseFloat(String(v)));
    const maxHail = Math.max(0, ...g.msgs.map((m) => num(m.f.properties.parameters?.maxHailSize?.[0]) || 0)) || null;
    const maxWind = Math.max(0, ...g.msgs.map((m) => num(m.f.properties.parameters?.maxWindGust?.[0]) || 0)) || null;
    out.push({
      id: `warn-${g.key}`,
      event: first.event,
      types: CONFIG.warningEvents[first.event],
      office: first.senderName,
      headline: lastMsg.action === 'CAN'
        ? first.parameters?.NWSheadline?.[0] || first.headline
        : last.parameters?.NWSheadline?.[0] || last.headline || first.headline,
      areaDesc: first.areaDesc,
      issued: first.sent,
      onset: first.onset || first.effective,
      ends: last.ends || last.expires,
      cancelled: lastMsg.action === 'CAN',
      maxHail, maxWind,
      zones,
      geometry: withGeom ? withGeom.f.geometry : null,
      url: first['@id'] || null,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
function titleCase(s) {
  return s.toLowerCase().replace(/\b(tstm|wnd|gst|dmg|sust)\b/g, (w) => ({ tstm: 'thunderstorm', wnd: 'wind', gst: 'gust', dmg: 'damage', sust: 'sustained' })[w])
    .replace(/(^|\s)\S/g, (c) => c.toUpperCase()).replace('Non-thunderstorm', 'Non-thunderstorm');
}

function toLocalDate(d) {
  // YYYY-MM-DD in Denver time
  return new Intl.DateTimeFormat('en-CA', { timeZone: CONFIG.timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

function localToDate(t, offsetSec) {
  // Open-Meteo returns local wall-clock times; convert to a real instant.
  return new Date(Date.parse(t + 'Z') - offsetSec * 1000);
}
