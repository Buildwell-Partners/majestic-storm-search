# Majestic Exteriors — Storm & Search

An internal tool for the Majestic Exteriors team. It shows which Denver-area ZIP codes had
hail, wind, snow or rain in the **last 7 days** that could have damaged roofs or siding, so
the team knows where to offer free inspections.

- **Service area:** 50 miles around Englewood, CO (195 ZIP codes)
- **Updates:** automatically every day at **6:00 AM Mountain**, plus a **Refresh now** button in the app
- **Cost:** $0. It uses only free data sources and free GitHub hosting.

App: **https://buildwell-partners.github.io/majestic-storm-search/**

## Install it as a desktop app (Chrome or Edge)

1. Open the app link above in Chrome.
2. Click the **Install** icon at the right end of the address bar (a monitor with a down arrow),
   or click **Install app** in the app's header, or use ⋮ menu → *Cast, save and share* → *Install page as app*.
3. It now has its own window, a desktop/Start-menu icon, and an alert count on the taskbar icon.

## What you see

| Area | What it shows |
|---|---|
| **Map** | ZIP codes shaded **red = Target** (damage-level storm) and **amber = Watch**. Darker = higher score. Ringed icons are damage-level storm reports; blue dots are radar hail detections; dashed outlines are NWS warning areas. |
| **ZIP codes** | Ranked list with the storm that drove each rating. Click one for the full evidence. Filter by storm type or status. |
| **Search trends** | Denver-metro Google searches for *roof repair, hail damage roof, siding repair, roof inspection, roofer near me* over 90 days. |
| **Data sources** | Whether each source worked on the last update, plus how ratings work. |
| **Alerts (bell)** | New alerts when a ZIP reaches Watch or Target, when the NWS issues a warning for the area, or when roofing searches jump 25%+. |

## Damage thresholds

| Storm | Watch | Target (damage) |
|---|---|---|
| Hail size | 0.75" | 1"+ |
| Wind gust | 50 mph | 58 mph+ |
| Snow in 24 hrs | 5", or ice-dam conditions | 8"+ |
| Rain in 1 hr | 0.5" | 1"+ or flash flooding |

All settings (thresholds, radius, keywords, scoring weights) are in
[`docs/js/core/config.js`](docs/js/core/config.js).

**Score (0–100)** ranks ZIPs within each group. It rises with how far a storm exceeded the
threshold, how reliable the evidence is (storm reports and stations 100%, radar 75%, weather
model 70%), and how recent it was. Other storm types add a little, a jump in roofing searches
adds 5 points, and ZIPs that mostly sit outside the 50-mile circle count at reduced weight.
No storm type is favored.

## Data sources (all free)

| Source | Used for |
|---|---|
| NWS Local Storm Reports (via Iowa Environmental Mesonet) | Spotter, public and mesonet reports of hail size, gusts, snow totals, flooding |
| NOAA NEXRAD hail signatures (NCEI Severe Weather Data Inventory) | Radar-estimated hail between spotter reports |
| Open-Meteo weather model | Hourly wind gusts, rain and snowfall for every ZIP |
| NWS airport stations (KDEN, KAPA, KBJC, KBKF, KCFO, KEIK, KLMO, KBDU) | Measured gusts and rain |
| NWS alerts API | Severe thunderstorm, tornado, high wind, winter storm and flash flood warnings |
| Google Trends | Denver-metro search interest (metro-level only; Google has no neighborhood data) |
| US Census ZCTA boundaries + GeoNames | ZIP code shapes, home counts and town names |

**About Google Trends:** Google has no official free API. The daily job uses the public
endpoints the Trends website uses, which Google sometimes rate-limits. When that happens the app
keeps the last good result and marks it "stale".

## How it runs

```
GitHub Actions (6 AM daily) ──► pipeline/update.mjs ──► docs/data/latest.json ──► GitHub Pages
                                     │                                               │
                                     └── docs/js/core/*  (shared code) ◄─────────────┘ app "Refresh now"
```

- `pipeline/update.mjs`: the daily job. It fetches every source, scores ZIPs, builds alerts and writes `docs/data/latest.json`.
- `pipeline/trends.mjs`: fetches Google Trends (runs in the daily job only, because Google blocks browser requests).
- `pipeline/build-base.mjs`: one-time build of ZIP and NWS zone boundaries (`docs/data/zips.geojson`, `docs/data/nws-zones.json`).
- `docs/`: the app (plain HTML/JS with the Leaflet map library, nothing to build).
- `.github/workflows/daily.yml`: the schedule, which also redeploys the site when code changes.

To run an update by hand: GitHub → **Actions** → *Daily storm update* → **Run workflow**.

## Working on it locally

Requires Node.js 20+.

```powershell
node pipeline/update.mjs          # pull live data into docs/data/latest.json
node pipeline/serve.mjs           # open http://localhost:8080
```

To replay a past storm without touching the live data:

```powershell
node pipeline/update.mjs --as-of 2025-06-19T12:00:00Z --fresh --out replay/latest.json
```

To rebuild the ZIP boundaries (rarely needed), download the free
[GeoNames US postal code file](https://download.geonames.org/export/zip/US.zip), unzip it, then:

```powershell
node pipeline/build-base.mjs --geonames path/to/US.txt
```

## Known limits (MVP)

- Storm reports depend on people and sensors reporting. Radar and model data fill gaps but are estimates.
- Large mountain ZIP codes can pick up storms from areas with few homes. Check the evidence in the ZIP detail.
- Alerts appear in the app only. "Read" status is saved per computer.
- Map tiles © OpenStreetMap contributors. Town names © GeoNames (CC BY 4.0).
