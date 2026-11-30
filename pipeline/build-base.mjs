// One-time (or occasional) build of the static base layers:
//   docs/data/zips.geojson   – ZIP code (Census ZCTA) boundaries within the service area
//   docs/data/nws-zones.json – NWS forecast & county zones that touch the service area
//
// Usage: node pipeline/build-base.mjs --geonames path/to/US.txt
//   US.txt is the free GeoNames postal code file (https://download.geonames.org/export/zip/US.zip),
//   used only to put a town name on each ZIP code.

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONFIG } from '../docs/js/core/config.js';
import { haversineMi, prepare, preparedIntersect, simplifyGeometry, pointInPrepared, project } from '../docs/js/core/geo.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = path.join(ROOT, 'docs', 'data');
const UA = { 'User-Agent': 'MajesticStormSearch/1.0 (internal storm-tracking tool)', Accept: 'application/geo+json' };

const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };

async function getJson(url, headers = UA, tries = 3) {
  for (let i = 1; ; i++) {
    try {
      const r = await fetch(url, { headers });
      if (!r.ok) throw new Error(`${r.status} ${r.statusText}`);
      return await r.json();
    } catch (e) {
      if (i >= tries) throw new Error(`${url}: ${e.message}`);
      await new Promise((res) => setTimeout(res, 1000 * i));
    }
  }
}

async function loadNames(file) {
  const names = {};
  if (!file) return names;
  const txt = await fs.readFile(file, 'utf8');
  for (const line of txt.split('\n')) {
    const c = line.split('\t');
    if (c[4] !== 'CO') continue;
    names[c[1]] = { name: c[2], county: c[5] };
  }
  return names;
}

// Share of a ZIP's land that lies inside the service circle (sampled on a grid).
function shareInside(geometry) {
  const prep = prepare(geometry);
  const [x0, y0, x1, y1] = prep.bbox;
  const R = CONFIG.radiusMi;
  let inZip = 0, inBoth = 0;
  const n = 40;
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    const pt = [x0 + ((i + 0.5) / n) * (x1 - x0), y0 + ((j + 0.5) / n) * (y1 - y0)];
    if (!pointInPrepared(pt, prep)) continue;
    inZip++;
    if (Math.hypot(pt[0], pt[1]) <= R) inBoth++;
  }
  return inZip ? Math.round((inBoth / inZip) * 100) : 100;
}

async function buildZips(names) {
  const { lat, lon } = CONFIG.center;
  const params = new URLSearchParams({
    geometry: `${lon},${lat}`, geometryType: 'esriGeometryPoint', inSR: '4326',
    spatialRel: 'esriSpatialRelIntersects', distance: String(CONFIG.radiusMi), units: 'esriSRUnit_StatuteMile',
    outFields: 'ZCTA5,INTPTLAT,INTPTLON,HU100,POP100,AREALAND', returnGeometry: 'true', outSR: '4326',
    maxAllowableOffset: '0.0004', geometryPrecision: '5', f: 'geojson',
  });
  const url = `https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/PUMA_TAD_TAZ_UGA_ZCTA/MapServer/4/query?${params}`;
  const gj = await getJson(url, {});
  const features = gj.features.map((f) => {
    const p = f.properties;
    const ilat = Number(p.INTPTLAT), ilon = Number(p.INTPTLON);
    const n = names[p.ZCTA5] || {};
    return {
      type: 'Feature',
      properties: {
        zip: p.ZCTA5,
        name: n.name || 'Unknown',
        county: n.county || '',
        lat: Math.round(ilat * 1e5) / 1e5,
        lon: Math.round(ilon * 1e5) / 1e5,
        distMi: Math.round(haversineMi(lat, lon, ilat, ilon) * 10) / 10,
        inAreaPct: shareInside(f.geometry),
        homes: p.HU100 ?? null,
        population: p.POP100 ?? null,
      },
      geometry: f.geometry,
    };
  }).sort((a, b) => a.properties.zip.localeCompare(b.properties.zip));
  return { type: 'FeatureCollection', features };
}

async function buildZones(zips) {
  const prepZips = zips.features.map((f) => ({ zip: f.properties.zip, prep: prepare(f.geometry) }));
  const out = {};
  for (const type of ['forecast', 'county']) {
    const list = await getJson(`https://api.weather.gov/zones?type=${type}&area=${CONFIG.sources.nwsAlertsArea}`);
    for (const z of list.features) {
      const id = z.properties.id;
      let zone;
      try { zone = await getJson(`https://api.weather.gov/zones/${type}/${id}`); }
      catch (e) { console.warn('zone failed', id, e.message); continue; }
      if (!zone.geometry) continue;
      const prep = prepare(zone.geometry);
      const hit = prepZips.filter((z) => preparedIntersect(prep, z.prep)).map((z) => z.zip);
      if (!hit.length) continue;
      out[id] = { id, type, name: zone.properties.name, zips: hit, geometry: simplifyGeometry(zone.geometry, 0.003, 4) };
      console.log(`  zone ${id} ${zone.properties.name}: ${hit.length} ZIPs`);
    }
  }
  return out;
}

const names = await loadNames(arg('--geonames'));
console.log(`Loaded ${Object.keys(names).length} Colorado ZIP names`);
const zips = await buildZips(names);
console.log(`Fetched ${zips.features.length} ZIP code areas`);
await fs.mkdir(DATA, { recursive: true });
await fs.writeFile(path.join(DATA, 'zips.geojson'), JSON.stringify(zips));
const zones = await buildZones(zips);
await fs.writeFile(path.join(DATA, 'nws-zones.json'), JSON.stringify(zones));
console.log(`Wrote ${Object.keys(zones).length} NWS zones`);
