// Small geometry helpers shared by the browser app and the Node pipeline.
// Everything works on GeoJSON [lon, lat] coordinates. For distance math we
// project to a flat "miles" plane centred on the service area, which is
// accurate to well under 1% across a 50-mile radius.

const MI_PER_DEG_LAT = 69.0;
let ORIGIN = { lat: 39.6478, lon: -104.9878 };
let MI_PER_DEG_LON = MI_PER_DEG_LAT * Math.cos((ORIGIN.lat * Math.PI) / 180);

export function setOrigin(lat, lon) {
  ORIGIN = { lat, lon };
  MI_PER_DEG_LON = MI_PER_DEG_LAT * Math.cos((lat * Math.PI) / 180);
}

export function project([lon, lat]) {
  return [(lon - ORIGIN.lon) * MI_PER_DEG_LON, (lat - ORIGIN.lat) * MI_PER_DEG_LAT];
}

export function haversineMi(lat1, lon1, lat2, lon2) {
  const t = Math.PI / 180;
  const a =
    Math.sin(((lat2 - lat1) * t) / 2) ** 2 +
    Math.cos(lat1 * t) * Math.cos(lat2 * t) * Math.sin(((lon2 - lon1) * t) / 2) ** 2;
  return 3958.8 * 2 * Math.asin(Math.sqrt(a));
}

/** Returns an array of polygons; each polygon is an array of rings of [lon,lat]. */
export function polygonsOf(geometry) {
  if (!geometry) return [];
  if (geometry.type === 'Polygon') return [geometry.coordinates];
  if (geometry.type === 'MultiPolygon') return geometry.coordinates;
  if (geometry.type === 'GeometryCollection') return geometry.geometries.flatMap(polygonsOf);
  return [];
}

/** Pre-project a GeoJSON geometry into miles-space for repeated tests. */
export function prepare(geometry) {
  const polys = polygonsOf(geometry).map((rings) => rings.map((ring) => ring.map(project)));
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const rings of polys) for (const [x, y] of rings[0] || []) {
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
  }
  return { polys, bbox: [minX, minY, maxX, maxY] };
}

function pointInRing([x, y], ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Point (projected) inside prepared geometry (respects holes). */
export function pointInPrepared(pt, prep) {
  const [x, y] = pt, b = prep.bbox;
  if (x < b[0] || x > b[2] || y < b[1] || y > b[3]) return false;
  for (const rings of prep.polys) {
    if (!rings.length || !pointInRing(pt, rings[0])) continue;
    let inHole = false;
    for (let h = 1; h < rings.length; h++) if (pointInRing(pt, rings[h])) { inHole = true; break; }
    if (!inHole) return true;
  }
  return false;
}

function segDist([px, py], [ax, ay], [bx, by]) {
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  const cx = ax + t * dx, cy = ay + t * dy;
  return Math.hypot(px - cx, py - cy);
}

/** Distance in miles from a [lon,lat] point to a prepared polygon (0 if inside). */
export function distanceToPrepared(lonlat, prep, maxMi = Infinity) {
  const pt = project(lonlat);
  const b = prep.bbox;
  // quick reject using bbox distance
  const bx = Math.max(b[0] - pt[0], 0, pt[0] - b[2]);
  const by = Math.max(b[1] - pt[1], 0, pt[1] - b[3]);
  if (Math.hypot(bx, by) > maxMi) return Infinity;
  if (pointInPrepared(pt, prep)) return 0;
  let best = Infinity;
  for (const rings of prep.polys) for (const ring of rings)
    for (let i = 1; i < ring.length; i++) {
      const d = segDist(pt, ring[i - 1], ring[i]);
      if (d < best) best = d;
    }
  return best;
}

function segsCross(a, b, c, d) {
  const o = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const d1 = o(c, d, a), d2 = o(c, d, b), d3 = o(a, b, c), d4 = o(a, b, d);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

/** True if two prepared geometries overlap at all. */
export function preparedIntersect(A, B) {
  const a = A.bbox, b = B.bbox;
  if (a[2] < b[0] || b[2] < a[0] || a[3] < b[1] || b[3] < a[1]) return false;
  for (const rings of A.polys) for (const p of rings[0] || []) if (pointInPrepared(p, B)) return true;
  for (const rings of B.polys) for (const p of rings[0] || []) if (pointInPrepared(p, A)) return true;
  for (const ra of A.polys) for (const ringA of ra) for (const rb of B.polys) for (const ringB of rb)
    for (let i = 1; i < ringA.length; i++) for (let j = 1; j < ringB.length; j++)
      if (segsCross(ringA[i - 1], ringA[i], ringB[j - 1], ringB[j])) return true;
  return false;
}

/** Douglas–Peucker simplification of a ring (tolerance in degrees). */
export function simplifyRing(ring, tol) {
  if (ring.length <= 4) return ring;
  const keep = new Uint8Array(ring.length);
  keep[0] = keep[ring.length - 1] = 1;
  const stack = [[0, ring.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop();
    let maxD = 0, idx = -1;
    for (let i = s + 1; i < e; i++) {
      const d = segDist(ring[i], ring[s], ring[e]);
      if (d > maxD) { maxD = d; idx = i; }
    }
    if (maxD > tol && idx > 0) { keep[idx] = 1; stack.push([s, idx], [idx, e]); }
  }
  const out = ring.filter((_, i) => keep[i]);
  return out.length >= 4 ? out : ring;
}

export function simplifyGeometry(geometry, tol, precision = 5) {
  const f = 10 ** precision;
  const r = (ring) => simplifyRing(ring, tol).map(([x, y]) => [Math.round(x * f) / f, Math.round(y * f) / f]);
  if (geometry.type === 'Polygon') return { type: 'Polygon', coordinates: geometry.coordinates.map(r) };
  if (geometry.type === 'MultiPolygon')
    return { type: 'MultiPolygon', coordinates: geometry.coordinates.map((p) => p.map(r)) };
  return geometry;
}
