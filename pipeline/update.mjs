// Daily update job. Run by GitHub Actions at 6:00 AM Mountain (see .github/workflows/daily.yml).
//
//   node pipeline/update.mjs                 run now and write docs/data/latest.json
//   node pipeline/update.mjs --guard         only run if it's past 6 AM Denver time and today's run hasn't happened
//   node pipeline/update.mjs --as-of 2025-06-08T12:00:00Z --out some/file.json --fresh
//                                            replay a past date into a separate file (testing only)

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONFIG } from '../docs/js/core/config.js';
import { runScan } from '../docs/js/core/run.js';
import { fetchTrends } from './trends.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = path.join(ROOT, 'docs', 'data');
const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : null; };

const outFile = opt('--out') ? path.resolve(opt('--out')) : path.join(DATA, 'latest.json');
const asOf = opt('--as-of') ? new Date(opt('--as-of')) : new Date();
const readJson = async (f) => JSON.parse(await fs.readFile(f, 'utf8'));

const denver = (d) => {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: CONFIG.timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
  }).formatToParts(d).map((p) => [p.type, p.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) };
};

let prev = null;
if (!flag('--fresh')) { try { prev = await readJson(outFile); } catch { /* first run */ } }

if (flag('--guard')) {
  const now = denver(new Date());
  if (now.hour < CONFIG.dailyRunHourLocal) { console.log(`Skipping: ${now.hour}:00 in Denver is before ${CONFIG.dailyRunHourLocal} AM.`); process.exit(0); }
  if (prev?.origin === 'daily' && denver(new Date(prev.generatedAt)).date === now.date) {
    console.log(`Skipping: today's update already ran at ${prev.generatedAt}.`); process.exit(0);
  }
}

const zips = await readJson(path.join(DATA, 'zips.geojson'));
const zones = await readJson(path.join(DATA, 'nws-zones.json'));

console.log(`Scanning ${CONFIG.lookbackDays} days ending ${asOf.toISOString()} for ${zips.features.length} ZIP codes…`);
const isReplay = !!opt('--as-of');
const trends = isReplay ? null : flag('--no-trends') ? prev?.trends ?? null : await fetchTrends(prev?.trends);
const result = await runScan({ zips, zones, asOf, trends, prev, origin: 'daily' });
if (isReplay) result.replay = true;

await fs.mkdir(path.dirname(outFile), { recursive: true });
await fs.writeFile(outFile, JSON.stringify(result));

const s = result.summary;
console.log(`Sources: ${result.sources.map((x) => `${x.id}=${x.status}(${x.count})`).join('  ')}`);
console.log(`Target ZIPs: ${s.target}   Watch ZIPs: ${s.watch}   Warnings: ${s.warnings}   Events: ${JSON.stringify(s.eventsByType)}`);
console.log(`New alerts: ${result.newAlertIds.length}   Wrote ${path.relative(process.cwd(), outFile)} (${Math.round((await fs.stat(outFile)).size / 1024)} KB)`);
if (result.sources.filter((x) => x.id !== 'trends').every((x) => x.status === 'failed')) { console.error('Every weather source failed.'); process.exit(1); }
