// Google Trends for the Denver metro. Google has no official free Trends API, so this
// uses the same public JSON endpoints the Trends website uses. Google rate-limits these,
// so failures are expected now and then; the pipeline then keeps the last good result.

import { CONFIG } from '../docs/js/core/config.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function makeClient() {
  const jar = new Map();
  return async function get(url) {
    const r = await fetch(url, {
      headers: {
        'User-Agent': UA,
        'Accept-Language': 'en-US,en;q=0.9',
        Accept: 'application/json, text/plain, */*',
        Referer: 'https://trends.google.com/trends/explore',
        ...(jar.size ? { Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') } : {}),
      },
    });
    for (const c of r.headers.getSetCookie?.() || []) {
      const kv = c.split(';')[0];
      const i = kv.indexOf('=');
      if (i > 0) jar.set(kv.slice(0, i).trim(), kv.slice(i + 1));
    }
    return r;
  };
}

const parseGoogleJson = (text) => JSON.parse(text.slice(text.indexOf('{')));

async function attempt(cfg) {
  const get = makeClient();
  await get(`https://trends.google.com/trends/explore?geo=${cfg.geo}&hl=en-US`); // picks up the NID cookie
  const req = {
    comparisonItem: cfg.keywords.map((keyword) => ({ keyword, geo: cfg.geo, time: cfg.timeframe })),
    category: 0,
    property: '',
  };
  const r1 = await get(`https://trends.google.com/trends/api/explore?hl=en-US&tz=420&req=${encodeURIComponent(JSON.stringify(req))}`);
  if (!r1.ok) throw new Error(`explore HTTP ${r1.status}`);
  const widgets = parseGoogleJson(await r1.text()).widgets || [];
  const ts = widgets.find((w) => w.id === 'TIMESERIES');
  if (!ts) throw new Error('no TIMESERIES widget');
  const r2 = await get(
    `https://trends.google.com/trends/api/widgetdata/multiline?hl=en-US&tz=420&req=${encodeURIComponent(JSON.stringify(ts.request))}&token=${ts.token}`,
  );
  if (!r2.ok) throw new Error(`multiline HTTP ${r2.status}`);
  const timeline = parseGoogleJson(await r2.text()).default?.timelineData || [];
  if (!timeline.length) throw new Error('empty timeline');
  return timeline.map((p) => ({
    date: new Date(Number(p.time) * 1000).toISOString().slice(0, 10),
    values: p.value.map(Number),
    partial: !!p.isPartial,
  }));
}

export function trendStats(series, cfg = CONFIG.trends) {
  const stats = {};
  cfg.keywords.forEach((kw, i) => {
    const vals = series.map((p) => p.values[i] ?? 0);
    const last7 = vals.slice(-7), prior28 = vals.slice(-35, -7);
    const avg = (a) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : 0);
    const a7 = avg(last7), a28 = avg(prior28);
    const changePct = a28 > 0 ? ((a7 - a28) / a28) * 100 : a7 > 0 ? 100 : 0;
    stats[kw] = {
      last7: Math.round(a7 * 10) / 10,
      prior28: Math.round(a28 * 10) / 10,
      changePct: Math.round(changePct),
      jumping: changePct >= cfg.jumpPct && Math.max(a7, a28) >= cfg.minBaseline,
    };
  });
  return stats;
}

export async function fetchTrends(prevTrends = null) {
  const cfg = CONFIG.trends;
  let lastErr;
  for (const wait of [0, 8000, 25000]) {
    if (wait) await sleep(wait);
    try {
      const series = await attempt(cfg);
      const stats = trendStats(series, cfg);
      return {
        ok: true, stale: false, fetchedAt: new Date().toISOString(), geo: cfg.geo, geoLabel: cfg.geoLabel,
        keywords: cfg.keywords, series, stats, anyJump: Object.values(stats).some((s) => s.jumping),
      };
    } catch (e) {
      lastErr = e;
      console.warn(`  Google Trends attempt failed: ${e.message}`);
    }
  }
  if (prevTrends?.series?.length) return { ...prevTrends, stale: true, error: String(lastErr?.message || lastErr) };
  return null;
}
