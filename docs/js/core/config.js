// Central settings for Majestic Storm & Search.
// Change thresholds here; the daily job and the in-app "Refresh now" both read this file.

export const CONFIG = {
  appName: 'Storm & Search',
  center: { name: 'Englewood, CO', lat: 39.6478, lon: -104.9878 },
  radiusMi: 50,
  lookbackDays: 7,
  timezone: 'America/Denver',
  dailyRunHourLocal: 6, // 6:00 AM Mountain

  // Damage thresholds. "watch" = worth keeping an eye on, "damage" = likely roof/siding damage.
  // "extreme" is only used to rank storms above the damage line (severity tops out there).
  thresholds: {
    hail: { label: 'Hail', measure: 'hail size', unit: 'in', watch: 0.75, damage: 1.0, extreme: 2.5 },
    wind: { label: 'Wind', measure: 'wind gust', unit: 'mph', watch: 50, damage: 58, extreme: 90 },
    snow: { label: 'Snow', measure: 'snow in 24 hrs', unit: 'in', watch: 5, damage: 8, extreme: 18 },
    rain: { label: 'Rain', measure: 'rain in 1 hr', unit: 'in/hr', watch: 0.5, damage: 1.0, extreme: 2.0 },
  },
  // Spotter rain reports are storm totals, not hourly rates.
  rainReportTotal: { watch: 1.0, damage: 2.0, extreme: 4.0 },
  // Ice-dam conditions (watch level): this much snow in the 7 days AND this many
  // consecutive days with highs at or below freezing.
  iceDam: { minSnow7dIn: 6, minFreezingDays: 3 },

  // How much each kind of evidence is trusted when ranking.
  confidence: { report: 1.0, station: 1.0, radar: 0.75, model: 0.7 },
  // How far around a point report we assume the impact reached (miles).
  footprintMi: { hail: 3, wind: 5, snow: 5, rain: 3, radar: 2, station: 6 },
  // Older storms rank a little lower: full weight for 2 days, sliding to 75% at day 7.
  recency: { fullDays: 2, minFactor: 0.75 },
  // Radar hail signatures are only used when the radar is at least this sure there is hail.
  radarMinProb: 50,

  sources: {
    nwsAlertsArea: 'CO',
    lsrWfos: ['BOU', 'PUB'], // NWS Boulder and Pueblo offices cover the 50-mile circle
    stations: ['KDEN', 'KAPA', 'KBJC', 'KBKF', 'KCFO', 'KEIK', 'KLMO', 'KBDU'],
  },

  // NWS warnings we care about, and which damage type they point to.
  warningEvents: {
    'Severe Thunderstorm Warning': ['hail', 'wind'],
    'Tornado Warning': ['wind', 'hail'],
    'Extreme Wind Warning': ['wind'],
    'High Wind Warning': ['wind'],
    'Winter Storm Warning': ['snow'],
    'Blizzard Warning': ['snow', 'wind'],
    'Ice Storm Warning': ['snow'],
    'Heavy Snow Warning': ['snow'],
    'Snow Squall Warning': ['snow'],
    'Flash Flood Warning': ['rain'],
  },

  trends: {
    geo: 'US-CO-751', // Denver metro (Nielsen DMA 751)
    geoLabel: 'Denver metro',
    keywords: ['roof repair', 'hail damage roof', 'siding repair', 'roof inspection', 'roofer near me'],
    timeframe: 'today 3-m',
    jumpPct: 25, // last 7 days vs. the 28 days before
    minBaseline: 3, // ignore jumps from almost-zero interest
    maxBoost: 5, // score points added to storm-hit ZIPs while search interest is jumping
  },
};

export const TYPES = ['hail', 'wind', 'snow', 'rain'];
