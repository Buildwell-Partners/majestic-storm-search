import { CONFIG, TYPES } from './core/config.js';
import { runScan } from './core/run.js';
import { areaFactor } from './core/scoring.js';

/* global L */

// ---------------------------------------------------------------- helpers
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const tz = CONFIG.timezone;
const fmtDT = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const fmtD = new Intl.DateTimeFormat('en-US', { timeZone: tz, month: 'short', day: 'numeric' });
const fmtT = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' });
const fmtDay = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(d);
const num = (n) => (n == null ? '—' : Number(n).toLocaleString('en-US'));

function ago(iso) {
  const m = (Date.now() - new Date(iso).getTime()) / 60000;
  if (m < 1) return 'just now';
  if (m < 60) return `${Math.round(m)} min ago`;
  const h = m / 60;
  if (h < 24) return `${Math.round(h)} hr ago`;
  const d = Math.round(h / 24);
  return `${d} day${d > 1 ? 's' : ''} ago`;
}
function whenText(iso) {
  const d = new Date(iso);
  const today = fmtDay(new Date());
  const yest = fmtDay(new Date(Date.now() - 86400000));
  const day = fmtDay(d);
  if (day === today) return `Today ${fmtT.format(d)}`;
  if (day === yest) return `Yesterday ${fmtT.format(d)}`;
  return fmtDT.format(d);
}

const GLYPH = {
  hail: '<svg viewBox="0 0 12 12"><circle cx="3" cy="4" r="1.7" fill="#fff"/><circle cx="8.6" cy="3.6" r="1.5" fill="#fff"/><circle cx="6" cy="8.6" r="1.9" fill="#fff"/></svg>',
  wind: '<svg viewBox="0 0 12 12"><path d="M1 4.2h6.4a1.8 1.8 0 1 0-1.8-1.8M1 7.6h8.4a1.8 1.8 0 1 1-1.8 1.8" fill="none" stroke="#fff" stroke-width="1.5" stroke-linecap="round"/></svg>',
  snow: '<svg viewBox="0 0 12 12"><path d="M6 1v10M1.7 3.5l8.6 5M1.7 8.5l8.6-5" stroke="#fff" stroke-width="1.5" stroke-linecap="round"/></svg>',
  rain: '<svg viewBox="0 0 12 12"><path d="M6 1.2S2.6 5.3 2.6 7.6a3.4 3.4 0 0 0 6.8 0C9.4 5.3 6 1.2 6 1.2Z" fill="#fff"/></svg>',
};
const glyph = (t) => `<span class="glyph ${t}" aria-hidden="true">${GLYPH[t]}</span>`;
const TYPE_COLOR = { hail: '#2a78d6', wind: '#eb6834', snow: '#1baf7a', rain: '#6250d6' };
const STATUS_ICON = {
  target: '<svg class="status-icon" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="7" fill="#d03b3b"/><circle cx="8" cy="8" r="3.4" fill="none" stroke="#fff" stroke-width="1.8"/></svg>',
  watch: '<svg class="status-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1.5 15 14H1Z" fill="#fab219"/><path d="M8 6v3.8" stroke="#1f1f1f" stroke-width="1.6" stroke-linecap="round"/><circle cx="8" cy="11.9" r=".9" fill="#1f1f1f"/></svg>',
  none: '<svg class="status-icon" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6" fill="none" stroke="#9a9993" stroke-width="1.6"/></svg>',
};
const WARN_ICON = '<svg class="status-icon" viewBox="0 0 16 16" aria-hidden="true"><rect x="1" y="1" width="14" height="14" rx="3" fill="none" stroke="#2b2b2b" stroke-width="1.6" stroke-dasharray="3 2"/><path d="M8 4.5v4.5" stroke="#2b2b2b" stroke-width="1.8" stroke-linecap="round"/><circle cx="8" cy="11.6" r="1" fill="#2b2b2b"/></svg>';
const TREND_ICON = '<svg class="status-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M1.5 12.5 6 8l3 3 5.5-6.5" fill="none" stroke="#1c7f8a" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path d="M10.5 4.5h4v4" fill="none" stroke="#1c7f8a" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const STATUS_LABEL = { target: 'Target', watch: 'Watch', none: 'No signal' };
const KIND_LABEL = { report: 'storm report', radar: 'radar estimate', model: 'weather-model estimate', station: 'measured at airport station' };

function magText(t, d) {
  if (d.mag == null) return d.sub === 'icedam' ? 'Ice-dam conditions' : `${CONFIG.thresholds[t].label} damage reported`;
  const u = (d.unit || '').toLowerCase();
  const v = ['in', 'inch', 'inches'].includes(u) ? `${d.mag}"` : `${Math.round(d.mag * 100) / 100} ${u}`;
  return `${v} ${t}`;
}

// ---------------------------------------------------------------- state
const store = {
  get: (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } },
};

const S = {
  pub: null, data: null, zips: null, zones: null,
  props: {}, layerByZip: {}, view: {},
  filters: { types: new Set(TYPES), status: new Set(['target', 'watch']) },
  selected: null, tab: 'zips',
  read: new Set(store.get('mss-read', [])),
  layerOn: store.get('mss-layers', { zips: true, warnings: true, reports: true, radar: true }),
  map: null, L: {}, refreshing: false, installEvt: null,
};

// Re-derive each ZIP's status and score using only the storm types that are switched on.
function computeViews() {
  const boost = S.data?.trends?.anyJump && !S.data?.trends?.stale ? CONFIG.trends.maxBoost : 0;
  for (const [zip, r] of Object.entries(S.data?.zips || {})) {
    const drivers = Object.entries(r.byType || {})
      .filter(([t]) => S.filters.types.has(t))
      .map(([type, v]) => ({ type, ...v }))
      .sort((a, b) => (b.level === 'damage') - (a.level === 'damage') || b.score - a.score);
    if (!drivers.length) { S.view[zip] = { status: 'none', score: 0, drivers: [] }; continue; }
    const status = drivers.some((d) => d.level === 'damage') ? 'target' : 'watch';
    const raw = (drivers[0].score + 0.15 * drivers.slice(1).reduce((s, d) => s + d.score, 0) + boost) * areaFactor(S.props[zip]);
    const score = Math.min(100, Math.round(raw));
    S.view[zip] = { status, score, drivers };
  }
}
const shown = (zip) => S.filters.status.has(S.view[zip]?.status);

// ---------------------------------------------------------------- map
function initMap() {
  const { lat, lon } = CONFIG.center;
  const map = L.map('map', { preferCanvas: true, zoomSnap: 0.5 }).setView([lat, lon], 9);
  S.map = map;
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 18, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }).addTo(map);
  for (const [name, z] of [['zipsPane', 410], ['warnPane', 420], ['radarPane', 430]]) map.createPane(name).style.zIndex = z;
  map.getPane('warnPane').style.pointerEvents = 'none';

  const circle = L.circle([lat, lon], { radius: CONFIG.radiusMi * 1609.34, color: '#e02b20', weight: 2, dashArray: '6 6', fill: false, interactive: false }).addTo(map);
  L.marker([lat, lon], { icon: L.divIcon({ className: '', html: '<div class="center-pin"></div>', iconSize: [14, 14] }), keyboard: false })
    .bindTooltip(`${CONFIG.center.name} — service area center`).addTo(map);
  map.fitBounds(circle.getBounds(), { padding: [10, 10] });
  S.L.circle = circle;

  S.L.zips = L.geoJSON(S.zips, {
    pane: 'zipsPane',
    style: (f) => zipStyle(f.properties.zip),
    onEachFeature: (f, layer) => {
      const zip = f.properties.zip;
      S.layerByZip[zip] = layer;
      layer.on('click', () => selectZip(zip, { fly: false }));
      layer.bindTooltip(() => zipTip(zip), { sticky: true, className: 'zip-tip' });
    },
  });
  S.L.warnings = L.layerGroup();
  S.L.reports = L.layerGroup();
  S.L.radar = L.layerGroup();
  renderLayersControl();
  renderLegend();
}

function zipStyle(zip) {
  const v = S.view[zip] || { status: 'none', score: 0 };
  const sel = S.selected === zip;
  const st = shown(zip) ? v.status : 'none';
  if (st === 'target') return { color: sel ? '#1f1f1f' : '#9e2424', weight: sel ? 3 : 0.8, fillColor: '#d03b3b', fillOpacity: 0.16 + 0.5 * (v.score / 100) };
  if (st === 'watch') return { color: sel ? '#1f1f1f' : '#b07a00', weight: sel ? 3 : 0.8, fillColor: '#fab219', fillOpacity: 0.16 + 0.34 * (v.score / 100) };
  return { color: sel ? '#1f1f1f' : '#8f8e88', weight: sel ? 3 : 0.5, fillColor: '#ffffff', fillOpacity: 0.04 };
}

function zipTip(zip) {
  const p = S.props[zip], v = S.view[zip];
  const lead = v.drivers[0];
  return `<b>${esc(zip)} ${esc(p.name)}</b><br>${STATUS_LABEL[v.status]}${v.status !== 'none' ? ` · score ${v.score}` : ''}` +
    (lead ? `<br>${esc(magText(lead.type, lead))} (${KIND_LABEL[lead.kind] || ''})` : '');
}

function eventIcon(e) {
  const size = e.level === 'damage' ? 24 : 17;
  return L.divIcon({
    className: '',
    html: `<div class="ev-icon ${e.level}" style="width:${size}px;height:${size}px;background:${TYPE_COLOR[e.type]}">${GLYPH[e.type]}</div>`,
    iconSize: [size, size], iconAnchor: [size / 2, size / 2],
  });
}

function eventPopup(e) {
  return `<b>${esc(magText(e.type, e))}</b> <span class="level ${e.level}">${e.level === 'damage' ? 'Damage level' : 'Watch level'}</span><br>` +
    `${esc(e.desc)}<br><span class="muted">${esc(e.place || '')}${e.place ? ' · ' : ''}${esc(whenText(e.time))} · ${esc(e.source)}</span>`;
}

function renderMapData() {
  const d = S.data;
  S.L.zips.setStyle((f) => zipStyle(f.properties.zip));

  S.L.warnings.clearLayers();
  for (const w of d.warnings || []) {
    const style = { pane: 'warnPane', color: '#2b2b2b', weight: 1.6, dashArray: '5 5', fillColor: '#2b2b2b', fillOpacity: 0.03, interactive: false };
    if (w.geometry) L.geoJSON(w.geometry, style).addTo(S.L.warnings);
    else for (const z of w.zones) if (S.zones[z]) L.geoJSON(S.zones[z].geometry, style).addTo(S.L.warnings);
  }

  S.L.reports.clearLayers();
  S.L.radar.clearLayers();
  const evs = (d.events || []).filter((e) => S.filters.types.has(e.type));
  // draw watch-level first so damage markers sit on top
  for (const e of evs.filter((x) => x.kind === 'report' || x.kind === 'station').sort((a, b) => (a.level === 'damage') - (b.level === 'damage'))) {
    if (e.lat == null) continue;
    L.marker([e.lat, e.lon], { icon: eventIcon(e), riseOnHover: true, zIndexOffset: e.level === 'damage' ? 500 : 0 })
      .bindPopup(eventPopup(e)).addTo(S.L.reports);
  }
  for (const e of evs.filter((x) => x.kind === 'radar')) {
    L.circleMarker([e.lat, e.lon], {
      pane: 'radarPane', radius: e.level === 'damage' ? 5 : 3.5, color: '#ffffff', weight: 1,
      fillColor: TYPE_COLOR.hail, fillOpacity: e.level === 'damage' ? 0.85 : 0.5,
    }).bindPopup(eventPopup(e)).addTo(S.L.radar);
  }
  applyLayerVisibility();
}

function applyLayerVisibility() {
  for (const k of ['zips', 'warnings', 'reports', 'radar']) {
    const on = S.layerOn[k];
    if (on && !S.map.hasLayer(S.L[k])) S.L[k].addTo(S.map);
    if (!on && S.map.hasLayer(S.L[k])) S.map.removeLayer(S.L[k]);
  }
}

function renderLayersControl() {
  const items = [['zips', 'ZIP code status'], ['warnings', 'NWS warnings'], ['reports', 'Storm reports & stations'], ['radar', 'Radar hail signatures']];
  $('#layers').innerHTML = `<b>Map layers</b>` + items.map(([k, label]) =>
    `<label><input type="checkbox" data-layer="${k}" ${S.layerOn[k] ? 'checked' : ''}/> ${label}</label>`).join('');
  $$('#layers input').forEach((inp) => inp.addEventListener('change', () => {
    S.layerOn[inp.dataset.layer] = inp.checked;
    store.set('mss-layers', S.layerOn);
    applyLayerVisibility();
  }));
}

function renderLegend() {
  $('#legend').innerHTML = `<details ${window.innerHeight > 760 ? 'open' : ''}><summary>Legend</summary><div class="legend-body">
    <div class="row">${STATUS_ICON.target}<span class="sw target"></span> Target — likely damage</div>
    <div class="row">${STATUS_ICON.watch}<span class="sw watch"></span> Watch — worth monitoring</div>
    <div class="row"><span style="width:16px"></span><span class="sw warn"></span> NWS warning area</div>
    <div class="sep"></div>
    ${TYPES.map((t) => `<div class="row">${glyph(t)} ${CONFIG.thresholds[t].label}</div>`).join('')}
    <div class="row muted" style="font-size:11px">Darker shading = higher score · ringed icon = damage level</div></div></details>`;
}

// ---------------------------------------------------------------- sidebar
function renderTop() {
  const d = S.data;
  const bad = d.sources.filter((s) => s.status === 'failed');
  const stale = d.sources.filter((s) => s.status === 'stale');
  const dot = bad.length ? 'bad' : stale.length ? 'stale' : '';
  const daily = d.origin === 'daily' ? d.generatedAt : d.dailyGeneratedAt;
  $('#updated').innerHTML = d.origin === 'refresh'
    ? `<span class="dot ${dot}"></span><strong>Refreshed ${esc(whenText(d.generatedAt))}</strong><br>Daily update: ${daily ? esc(whenText(daily)) : '—'} · next 6:00 AM`
    : `<span class="dot ${dot}"></span><strong>Updated ${esc(whenText(d.generatedAt))}</strong><br>Next daily update 6:00 AM`;
  $('#updated').title = d.sources.map((s) => `${s.name}: ${s.status}${s.error ? ' (' + s.error + ')' : ''}`).join('\n');

  const banner = $('#banner');
  const ageH = (Date.now() - new Date(daily || d.generatedAt).getTime()) / 3600000;
  if (d.replay) { banner.hidden = false; banner.textContent = `Replay mode: showing the 7 days ending ${fmtDT.format(new Date(d.asOf))}.`; }
  else if (ageH > 26 && d.origin !== 'refresh') { banner.hidden = false; banner.textContent = `The daily update hasn't run since ${fmtDT.format(new Date(daily || d.generatedAt))}. Click “Refresh now” for current storm data.`; }
  else if (bad.length) { banner.hidden = false; banner.textContent = `Some sources could not be reached on the last update: ${bad.map((s) => s.name).join(', ')}. Results may be incomplete.`; }
  else banner.hidden = true;
}

function renderKpis() {
  const vs = Object.entries(S.view);
  const tgt = vs.filter(([, v]) => v.status === 'target');
  const wat = vs.filter(([, v]) => v.status === 'watch');
  const homes = tgt.reduce((s, [z]) => s + (S.props[z]?.homes || 0), 0);
  const tr = S.data.trends;
  let best = null;
  for (const [kw, s] of Object.entries(tr?.stats || {})) if (!best || s.changePct > best.s.changePct) best = { kw, s };
  const warnings = (S.data.warnings || []).length;
  $('#kpis').innerHTML = `
    <div class="kpi target"><div class="label">${STATUS_ICON.target} Target ZIPs</div><div class="value">${tgt.length}</div><div class="sub">${num(homes)} homes</div></div>
    <div class="kpi watch"><div class="label">${STATUS_ICON.watch} Watch ZIPs</div><div class="value">${wat.length}</div><div class="sub">worth monitoring</div></div>
    <div class="kpi warn"><div class="label">NWS warnings</div><div class="value">${warnings}</div><div class="sub">issued in last 7 days</div></div>
    <div class="kpi search"><div class="label">Search interest</div>${best
      ? `<div class="value">${best.s.changePct > 0 ? '+' : ''}${best.s.changePct}%</div><div class="sub">“${esc(best.kw)}” vs prior 4 wks${tr.stale ? ' · stale' : ''}</div>`
      : '<div class="value">—</div><div class="sub">Google Trends unavailable</div>'}</div>`;
}

function renderFilters() {
  const counts = Object.fromEntries(TYPES.map((t) => [t, Object.values(S.data.zips).filter((r) => r.byType?.[t]).length]));
  $('#type-filters').innerHTML = TYPES.map((t) =>
    `<button class="chip" type="button" data-type="${t}" aria-pressed="${S.filters.types.has(t)}" title="ZIP codes touched by ${t}">${glyph(t)} ${CONFIG.thresholds[t].label} <span class="n">${counts[t]}</span></button>`).join('');
  const sc = { target: 0, watch: 0 };
  for (const v of Object.values(S.view)) if (sc[v.status] != null) sc[v.status]++;
  $('#status-filters').innerHTML = ['target', 'watch'].map((s) =>
    `<button class="chip" type="button" data-status="${s}" aria-pressed="${S.filters.status.has(s)}">${STATUS_ICON[s]} ${STATUS_LABEL[s]} <span class="n">${sc[s]}</span></button>`).join('');
  $$('#type-filters .chip').forEach((b) => b.addEventListener('click', () => {
    const t = b.dataset.type;
    if (S.filters.types.has(t)) S.filters.types.delete(t); else S.filters.types.add(t);
    if (!S.filters.types.size) S.filters.types.add(t);
    rerender();
  }));
  $$('#status-filters .chip').forEach((b) => b.addEventListener('click', () => {
    const s = b.dataset.status;
    if (S.filters.status.has(s)) S.filters.status.delete(s); else S.filters.status.add(s);
    if (!S.filters.status.size) S.filters.status.add(s);
    rerender();
  }));
}

function driverChips(v, max = 3) {
  return v.drivers.slice(0, max).map((d) => `<span>${glyph(d.type)} ${esc(magText(d.type, d))}${d.kind === 'model' ? '*' : ''}</span>`).join('');
}

function renderList() {
  const rows = Object.keys(S.view).filter(shown)
    .sort((a, b) => (S.view[b].status === 'target') - (S.view[a].status === 'target') || S.view[b].score - S.view[a].score || (S.props[b].homes || 0) - (S.props[a].homes || 0) || a.localeCompare(b));
  const el = $('#zip-list');
  if (!rows.length) {
    el.innerHTML = `<div class="empty">No ZIP codes reached Watch or Target in the last 7 days for the selected storm types.<br>That's good news for homeowners — check back after the next storm.</div>`;
    return;
  }
  el.innerHTML = `<div class="list-head"><span>${rows.length} ZIP codes · ranked by score</span><span>* = model estimate</span></div>` +
    rows.map((zip, i) => {
      const v = S.view[zip], p = S.props[zip];
      return `<button class="zip-row ${S.selected === zip ? 'selected' : ''}" type="button" data-zip="${zip}">
        <span class="rank">${i + 1}</span>
        <span class="main">
          <span class="title">${STATUS_ICON[v.status]} ${zip} <span class="town">${esc(p.name)}${p.inAreaPct < 50 ? ' · edge of area' : ''}</span></span>
          <span class="drivers">${driverChips(v)}</span>
        </span>
        <span class="score" title="Score ${v.score} of 100"><span class="num">${v.score}</span><span class="bar"><i class="${v.status}" style="width:${v.score}%"></i></span></span>
      </button>`;
    }).join('');
  $$('.zip-row', el).forEach((b) => b.addEventListener('click', () => selectZip(b.dataset.zip)));
}

function renderDetail() {
  const zip = S.selected;
  const panel = $('#panel-detail');
  if (!zip) { panel.hidden = true; return; }
  panel.hidden = S.tab !== 'zips';
  const p = S.props[zip], v = S.view[zip], r = S.data.zips[zip];
  const events = (S.data.events || []).filter((e) => e.zips?.includes(zip) && S.filters.types.has(e.type)).sort((a, b) => b.score - a.score);
  const warnings = (S.data.warnings || []).filter((w) => r.warningIds?.includes(w.id));
  const reco = v.status === 'target'
    ? `<strong>Good candidate for free inspection outreach</strong>Damage-level ${esc(v.drivers.filter((d) => d.level === 'damage').map((d) => d.type).join(' and '))} touched this ZIP in the last 7 days. ${p.homes ? `About ${num(p.homes)} homes.` : ''}`
    : v.status === 'watch'
      ? `<strong>Keep an eye on it</strong>Storms here came close to the damage thresholds. Consider outreach if more reports come in or neighbors report damage.`
      : `<strong>No meaningful storm signal</strong>Nothing reached the watch thresholds here in the last 7 days.`;
  panel.innerHTML = `<div class="detail">
    <button class="back" type="button" id="back-btn">← All ZIP codes</button>
    <h2>${zip} ${esc(p.name)}</h2>
    <div class="meta">${esc(p.county)} County · ${p.distMi} mi from Englewood · ${num(p.homes)} homes · ${num(p.population)} people${p.inAreaPct < 100 ? ` · ${p.inAreaPct}% inside service area` : ''}</div>
    <div style="margin-top:10px;display:flex;gap:10px;align-items:center">
      <span class="status-pill ${v.status}">${STATUS_ICON[v.status]} ${STATUS_LABEL[v.status]}</span>
      ${v.status !== 'none' ? `<span><b style="font-size:18px">${v.score}</b> <span class="muted">/ 100 score</span></span>` : ''}
    </div>
    <div class="reco">${reco}</div>
    ${v.drivers.length ? `<h3>Why</h3>${v.drivers.map((d) => `
      <div class="driver-card">${glyph(d.type)}
        <div><div class="d1">${esc(magText(d.type, d))}</div><div class="d2">${esc(KIND_LABEL[d.kind] || d.kind)} · ${esc(whenText(d.time))} · ${esc(ago(d.time))}</div><div class="d2">${esc(d.desc)}</div></div>
        <span class="level ${d.level}">${d.level === 'damage' ? 'Damage' : 'Watch'}</span>
      </div>`).join('')}` : ''}
    ${warnings.length ? `<h3>NWS warnings covering this ZIP</h3>${warnings.map((w) => `
      <div class="warn-item"><b>${esc(w.event)}</b>${esc(w.headline || '')}<div class="muted">Issued ${esc(whenText(w.issued))}${w.ends ? ` · until ${esc(whenText(w.ends))}` : ''}${w.cancelled ? ' · later cancelled' : ''}</div></div>`).join('')}` : ''}
    ${events.length ? `<h3>Storm evidence (${events.length})</h3>${events.slice(0, 30).map((e) => `
      <div class="ev">${glyph(e.type)}<div><div class="desc">${esc(e.desc)}</div><div class="t">${esc(e.place || '')}${e.place ? ' · ' : ''}${esc(whenText(e.time))} · ${esc(KIND_LABEL[e.kind] || '')}</div></div></div>`).join('')}
      ${events.length > 30 ? `<p class="muted">+ ${events.length - 30} more</p>` : ''}` : ''}
  </div>`;
  $('#back-btn').addEventListener('click', () => selectZip(null));
}

function selectZip(zip, { fly = true } = {}) {
  const prev = S.selected;
  S.selected = zip;
  if (prev && S.layerByZip[prev]) S.layerByZip[prev].setStyle(zipStyle(prev));
  if (zip) {
    if (S.tab !== 'zips') setTab('zips');
    const layer = S.layerByZip[zip];
    layer.setStyle(zipStyle(zip));
    layer.bringToFront();
    if (fly) S.map.flyToBounds(layer.getBounds(), { maxZoom: 12, padding: [40, 40], duration: 0.6 });
  }
  $('#panel-zips').hidden = !!zip || S.tab !== 'zips';
  renderDetail();
  if (!zip) renderList();
  $('#sidebar .tab-panel:not([hidden])')?.scrollTo(0, 0);
}

// ---------------------------------------------------------------- trends
function sparkline(series, i) {
  const W = 360, H = 44, n = series.length;
  const vals = series.map((p) => p.values[i] ?? 0);
  const max = Math.max(10, ...vals);
  const x = (k) => (k / (n - 1)) * W, y = (v) => H - 2 - (v / max) * (H - 6);
  const path = vals.map((v, k) => `${k ? 'L' : 'M'}${x(k).toFixed(1)},${y(v).toFixed(1)}`).join('');
  const x7 = x(Math.max(0, n - 7));
  return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" data-i="${i}" role="img" aria-label="Daily search interest, last 90 days">
    <rect x="${x7}" y="0" width="${W - x7}" height="${H}" fill="#7ebec5" opacity=".18"/>
    <line x1="0" x2="${W}" y1="${H - 2}" y2="${H - 2}" stroke="#e4e3df" vector-effect="non-scaling-stroke"/>
    <path d="${path}" fill="none" stroke="#1c7f8a" stroke-width="2" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>
    <line class="xh" x1="0" x2="0" y1="0" y2="${H}" stroke="#1f1f1f" stroke-width="1" vector-effect="non-scaling-stroke" visibility="hidden"/>
  </svg>`;
}

function renderTrends() {
  const tr = S.data.trends;
  const el = $('#panel-trends');
  if (!tr?.series?.length) {
    el.innerHTML = `<div class="trends"><p class="note">Google Trends could not be reached on the last daily update. It will try again tomorrow at 6 AM.</p></div>`;
    return;
  }
  el.innerHTML = `<div class="trends">
    <p class="note">Google searches in the ${esc(tr.geoLabel)} over the last 90 days. Values are relative (100 = the busiest day for any of these terms). Shaded = last 7 days, compared with the 4 weeks before. A jump of ${CONFIG.trends.jumpPct}%+ raises an alert and adds ${CONFIG.trends.maxBoost} points to storm-hit ZIPs.${tr.stale ? ` <b>Last fetched ${esc(whenText(tr.fetchedAt))}; today's fetch failed.</b>` : ` Fetched ${esc(whenText(tr.fetchedAt))}.`}</p>
    ${tr.keywords.map((kw, i) => {
      const s = tr.stats[kw];
      const up = s.jumping;
      return `<div class="trend-row">
        <span class="kw">${esc(kw)}</span>
        <span class="chg ${up ? 'up' : 'flat'}">${up ? '▲ ' : ''}${s.changePct > 0 ? '+' : ''}${s.changePct}%${up ? ' jump' : ''}</span>
        <div class="spark">${sparkline(tr.series, i)}<div class="spark-tip" hidden></div></div>
        <span class="nums">Last 7 days avg ${s.last7} · prior 4 weeks avg ${s.prior28}</span>
      </div>`;
    }).join('')}
  </div>`;
  $$('.spark', el).forEach((wrap) => {
    const svg = $('svg', wrap), tip = $('.spark-tip', wrap), xh = $('.xh', svg);
    const i = Number(svg.dataset.i), n = tr.series.length;
    const move = (ev) => {
      const r = svg.getBoundingClientRect();
      const k = Math.max(0, Math.min(n - 1, Math.round(((ev.clientX - r.left) / r.width) * (n - 1))));
      const p = tr.series[k];
      const X = (k / (n - 1)) * 360;
      xh.setAttribute('x1', X); xh.setAttribute('x2', X); xh.setAttribute('visibility', 'visible');
      tip.hidden = false;
      tip.style.left = `${(k / (n - 1)) * 100}%`;
      tip.textContent = `${fmtD.format(new Date(p.date + 'T12:00:00Z'))}: ${p.values[i]}${p.partial ? ' (partial)' : ''}`;
    };
    svg.addEventListener('pointermove', move);
    svg.addEventListener('pointerleave', () => { tip.hidden = true; xh.setAttribute('visibility', 'hidden'); });
  });
}

// ---------------------------------------------------------------- sources
function renderSources() {
  const T = CONFIG.thresholds;
  const icon = {
    ok: '<svg class="status-icon" viewBox="0 0 16 16" aria-label="OK"><circle cx="8" cy="8" r="7" fill="#0ca30c"/><path d="m4.8 8.2 2.2 2.2 4.2-4.6" fill="none" stroke="#fff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    stale: STATUS_ICON.watch,
    failed: STATUS_ICON.target,
  };
  $('#panel-sources').innerHTML = `<div class="sources">
    ${S.data.sources.map((s) => `<div class="src"><span>${icon[s.status] || '•'}</span><div>
      <div class="n">${esc(s.name)}</div><div class="d">${esc(s.detail)}</div>
      <div class="s">${s.status === 'ok' ? `${num(s.count)} items · fetched ${esc(whenText(s.fetchedAt))}`
        : s.status === 'stale' ? `Unavailable now — using last good data (${num(s.count)} items)` : `Could not be reached${s.error ? ': ' + esc(s.error) : ''}`}</div>
    </div></div>`).join('')}
    <div class="how">
      <h3>How ZIP codes are rated</h3>
      Every storm in the last 7 days is matched to the ZIP codes it touched. <b>Target</b> = at least one storm reached the damage line; <b>Watch</b> = at least one reached the watch line.
      <table><thead><tr><th>Storm</th><th>Watch</th><th>Damage</th></tr></thead><tbody>
        <tr><td>${glyph('hail')} Hail size</td><td>${T.hail.watch}"</td><td>${T.hail.damage}"+</td></tr>
        <tr><td>${glyph('wind')} Wind gust</td><td>${T.wind.watch} mph</td><td>${T.wind.damage} mph+</td></tr>
        <tr><td>${glyph('snow')} Snow in 24 hrs</td><td>${T.snow.watch}" or ice-dam conditions</td><td>${T.snow.damage}"+</td></tr>
        <tr><td>${glyph('rain')} Rain in 1 hr</td><td>${T.rain.watch}"</td><td>${T.rain.damage}"+ or flash flooding</td></tr>
      </tbody></table>
      <h3>Score (0–100)</h3>
      Ranks ZIPs within each group. It grows with how far a storm went past the line, how trustworthy the evidence is (storm reports and stations 100%, radar 75%, weather model 70%), and how recent it was (full weight for 2 days, 75% by day 7). Other storm types add a little, and a jump in Denver-metro roofing searches adds ${CONFIG.trends.maxBoost} points. ZIP codes that sit mostly outside the 50-mile circle count at reduced weight. No storm type is favored over another.
    </div>
  </div>`;
}

// ---------------------------------------------------------------- alerts
function unreadCount() { return (S.data.alerts || []).filter((a) => !S.read.has(a.id)).length; }

function renderAlertsBadge() {
  const n = unreadCount();
  const b = $('#alerts-badge');
  b.hidden = !n;
  b.textContent = n > 99 ? '99+' : n;
  $('#alerts-btn').setAttribute('aria-label', `Alerts (${n} unread)`);
  if ('setAppBadge' in navigator) (n ? navigator.setAppBadge(n) : navigator.clearAppBadge()).catch?.(() => {});
}

function renderAlerts() {
  const list = S.data.alerts || [];
  const kindIcon = { threshold: (a) => (a.severity === 'high' ? STATUS_ICON.target : STATUS_ICON.watch), warning: () => WARN_ICON, trends: () => TREND_ICON };
  const kindTag = { threshold: 'Storm threshold', warning: 'NWS warning', trends: 'Search trend' };
  $('#alert-list').innerHTML = list.length ? list.map((a) => `
    <div class="alert ${S.read.has(a.id) ? '' : 'unread'}" data-id="${esc(a.id)}">
      <div>${kindIcon[a.kind]?.(a) || ''}</div>
      <div>
        <div class="ti">${esc(a.title)}</div>
        <div class="bo">${esc(a.body)}</div>
        <div class="ft"><span class="tag">${kindTag[a.kind] || ''}</span><span>${esc(whenText(a.time))}</span>${a.origin === 'refresh' ? '<span class="tag">from Refresh now</span>' : ''}
          ${a.zips?.length || a.warningId ? `<button type="button" data-show="${esc(a.id)}">Show on map</button>` : ''}</div>
      </div>
    </div>`).join('') : `<div class="empty">No alerts in the last 7 days.</div>`;
  $$('#alert-list [data-show]').forEach((b) => b.addEventListener('click', () => showAlert(b.dataset.show)));
  $$('#alert-list .alert').forEach((el) => el.addEventListener('click', () => markRead([el.dataset.id])));
}

function markRead(ids) {
  ids.forEach((id) => S.read.add(id));
  const live = new Set((S.data.alerts || []).map((a) => a.id));
  S.read = new Set([...S.read].filter((id) => live.has(id)));
  store.set('mss-read', [...S.read]);
  renderAlerts();
  renderAlertsBadge();
}

function showAlert(id) {
  const a = S.data.alerts.find((x) => x.id === id);
  if (!a) return;
  markRead([id]);
  if (a.kind === 'threshold' && a.zips.length === 1) { selectZip(a.zips[0]); return; }
  const zips = a.zips.filter((z) => S.layerByZip[z]);
  if (!zips.length) return;
  if (a.kind === 'warning') { S.layerOn.warnings = true; renderLayersControl(); applyLayerVisibility(); }
  const b = L.latLngBounds([]);
  zips.forEach((z) => b.extend(S.layerByZip[z].getBounds()));
  S.map.flyToBounds(b, { padding: [40, 40], maxZoom: 12, duration: 0.6 });
  if (window.innerWidth < 1100) $('#drawer').hidden = true;
}

// ---------------------------------------------------------------- tabs, render
function setTab(tab) {
  S.tab = tab;
  $$('.tab').forEach((t) => { const on = t.dataset.tab === tab; t.classList.toggle('active', on); t.setAttribute('aria-selected', on); });
  $('#panel-zips').hidden = tab !== 'zips' || !!S.selected;
  $('#panel-detail').hidden = tab !== 'zips' || !S.selected;
  $('#panel-trends').hidden = tab !== 'trends';
  $('#panel-sources').hidden = tab !== 'sources';
}

function rerender() {
  computeViews();
  renderFilters();
  renderKpis();
  renderList();
  renderDetail();
  renderMapData();
}

function renderAll() {
  computeViews();
  renderTop();
  renderKpis();
  renderFilters();
  renderList();
  renderDetail();
  renderTrends();
  renderSources();
  renderAlerts();
  renderAlertsBadge();
  renderMapData();
}

let toastTimer;
function toast(msg, ms = 4000) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  if (ms) toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}

// ---------------------------------------------------------------- data loading & refresh
async function getJson(url) {
  const r = await fetch(url, { cache: 'no-store' });
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r.json();
}

async function refreshNow() {
  if (S.refreshing) return;
  S.refreshing = true;
  const btn = $('#refresh-btn');
  btn.disabled = true; btn.classList.add('spinning'); $('span', btn).textContent = 'Checking…';
  const done = new Set();
  toast('Checking NWS, NOAA radar and Open-Meteo…', 0);
  try {
    const res = await runScan({
      zips: S.zips, zones: S.zones, asOf: new Date(), trends: S.data?.trends || null, prev: S.data, origin: 'refresh',
      onProgress: (id) => { done.add(id); toast(`Checking weather sources… ${done.size} of 5 done`, 0); },
    });
    res.dailyGeneratedAt = S.pub?.generatedAt || S.data?.dailyGeneratedAt || null;
    S.data = res;
    if (!store.set('mss-refresh', res)) localStorage.removeItem('mss-refresh');
    renderAll();
    const n = res.newAlertIds.length;
    toast(n ? `Updated — ${n} new alert${n > 1 ? 's' : ''}` : 'Updated — no new alerts since the last check');
    if (n) $('#drawer').hidden = false;
  } catch (e) {
    toast(`Refresh failed: ${e.message}`, 7000);
  } finally {
    S.refreshing = false;
    btn.disabled = false; btn.classList.remove('spinning'); $('span', btn).textContent = 'Refresh now';
  }
}

async function checkForDaily() {
  try {
    const pub = await getJson(`data/latest.json?ts=${Date.now()}`);
    if (!S.pub || pub.generatedAt !== S.pub.generatedAt) {
      const newer = !S.data || new Date(pub.asOf) > new Date(S.data.asOf);
      S.pub = pub;
      if (newer) {
        S.data = pub;
        localStorage.removeItem('mss-refresh');
        renderAll();
        toast('New daily update loaded');
      }
    }
  } catch { /* offline: keep what we have */ }
}

async function boot() {
  const [zips, zones, pub] = await Promise.all([
    getJson('data/zips.geojson'),
    getJson('data/nws-zones.json'),
    getJson(`data/latest.json?ts=${Date.now()}`).catch(() => null),
  ]);
  S.zips = zips; S.zones = zones; S.pub = pub;
  for (const f of zips.features) S.props[f.properties.zip] = f.properties;
  const local = store.get('mss-refresh', null);
  S.data = local && (!pub || new Date(local.asOf) > new Date(pub.asOf)) ? local : pub;
  if (local && S.data === pub) localStorage.removeItem('mss-refresh');

  initMap();
  wireUi();
  if (!S.data) {
    S.data = { sources: [], zips: {}, events: [], warnings: [], alerts: [], origin: 'refresh', generatedAt: new Date().toISOString() };
    await refreshNow();
  } else renderAll();

  setInterval(checkForDaily, 60 * 60 * 1000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) checkForDaily(); });
}

function wireUi() {
  $('#refresh-btn').addEventListener('click', refreshNow);
  $('#alerts-btn').addEventListener('click', () => { $('#drawer').hidden = !$('#drawer').hidden; });
  $('#drawer-close').addEventListener('click', () => { $('#drawer').hidden = true; });
  $('#mark-read').addEventListener('click', () => markRead((S.data.alerts || []).map((a) => a.id)));
  $$('.tab').forEach((t) => t.addEventListener('click', () => setTab(t.dataset.tab)));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { if (!$('#drawer').hidden) $('#drawer').hidden = true; else if (S.selected) selectZip(null); }
  });

  // Chrome "Install app" support
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    S.installEvt = e;
    if ($('#install-btn')) return;
    const b = document.createElement('button');
    b.id = 'install-btn'; b.type = 'button'; b.className = 'btn'; b.textContent = 'Install app';
    b.title = 'Install Storm & Search as a desktop app';
    b.addEventListener('click', async () => { S.installEvt?.prompt(); await S.installEvt?.userChoice; b.remove(); });
    $('.top-actions').prepend(b);
  });
  window.addEventListener('appinstalled', () => $('#install-btn')?.remove());
}

if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});

boot().catch((e) => {
  console.error(e);
  $('#updated').textContent = 'Could not load data';
  toast(`Could not start: ${e.message}`, 0);
});
