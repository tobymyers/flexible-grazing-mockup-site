/* Riparian exclusion mockup — app shell.
 * Halter-style demo map. No framework, no build step. See SPEC.md §5.
 */
'use strict';

/* ---------------- Constants ---------------- */

// Client-side basemap key by design (SPEC trap #13): Toby must add a referrer
// restriction in the ArcGIS dashboard before this URL circulates.
// The basemap key lives in config.js (kept out of git — see config.example.js).
const ARCGIS_KEY = window.ARCGIS_KEY || '';
const BASEMAP_STYLE = 'https://basemapstyles-api.arcgis.com/arcgis/rest/services/styles/v2/styles/arcgis/imagery?token=' + ARCGIS_KEY;

// Real data lands in data/. Until it exists, fetches fall back to stub-data/
// (tiny fake shapes) with zero code changes.
const DATA_ROOT = 'data';
const STUB_ROOT = 'stub-data';

const LAYER_FILES = ['exclusion', 'water_gaps', 'paddock', 'allotments', 'ownership', 'springs', 'roads', 'water', 'funding', 'pastures'];

// Taylor's main test area (Toby, 16 Nov 2026): where Red Canyon Creek meets
// the Little Popo Agie, Orchard Draw on the west, Red Canyon Rim on the east.
const TAYLOR_TEST_VIEW = { center: [-108.6749, 42.6787], zoom: 14.2 };

const REGIONS = {
  // Red Canyon, Zumwalt and Las Piletas: the ground-truth sites. Their keep-out zones come from
  // the national recipe in stream mode, drawn as in the field-test app and cut into ~300 m
  // pieces of at most 100 corners (06 gis data/proto_recipe_zones.py, 24 Nov 2026). The recipe
  // covers only the ground-truth box, so Red Canyon's zones stop at the edge of the pastures.
  'red-canyon': { label: 'Red Canyon', center: [-108.724, 42.621], zoom: 11.6,
                  detail: { center: [-108.628, 42.667], zoom: 15.4 },
                  files: { exclusion: 'exclusion_recipe' }, dataVer: 'recipe-stream-1', maxCorners: 100 },
  'zumwalt':    { label: 'Zumwalt Prairie', center: [-116.949, 45.581], zoom: 11.8,
                  detail: { center: [-116.949, 45.581], zoom: 11.8 },
                  files: { exclusion: 'exclusion_recipe' }, dataVer: 'recipe-stream-1', maxCorners: 100 },
  'las-piletas': { label: 'Las Piletas', center: [-120.097, 35.286], zoom: 12.2,
                   detail: { center: [-120.097, 35.286], zoom: 12.2 },
                   files: { exclusion: 'exclusion_recipe' }, dataVer: 'recipe-stream-1', maxCorners: 100 },
  // Matador Cattle Company's Beaverhead Ranch (pastures from the ranch, Nov 2026); Colin tests it
  // with the rancher in December. Same recipe as the field-test app (national-v3, stream mode).
  // Whole-ranch view frames all pastures; the app opens on the busiest blue (west side).
  'matador-beaverhead': { label: 'Matador Beaverhead', center: [-111.977, 44.635], zoom: 10.2,
                          detail: { center: [-112.05, 44.615], zoom: 12.6 },
                          files: { exclusion: 'exclusion_recipe' }, dataVer: 'recipe-stream-v3', maxCorners: 100 },
  'bear-lake':  { label: 'Bear Lake',  center: [-111.302, 41.999], zoom: 12.2,
                  detail: { center: [-111.392, 42.124], zoom: 15.1 } },
  'holland':    { label: 'Big Hole (Holland)', center: [-113.03, 45.29], zoom: 11.6,
                  // opens on Reservoir Creek (Custodial + AMP), the allotment the demo uses
                  detail: { center: [-113.080, 45.158], zoom: 13.6 } },
  'martinell':  { label: 'Centennial (Martinell)', center: [-111.82, 44.71], zoom: 12.0,
                  detail: { center: [-111.79, 44.72], zoom: 14.5 } },
  // Red Canyon on the ranch's own pastures: one data set, three versions of
  // the two-method rule, so the manager can say which is closest (Nov 2026)
  'rc-taylor-a': { label: 'Red Canyon pastures: A (tight)', center: [-108.724, 42.621], zoom: 11.6,
                   detail: TAYLOR_TEST_VIEW },
  'rc-taylor-b': { label: 'Red Canyon pastures: B (middle)', center: [-108.724, 42.621], zoom: 11.6,
                   detail: TAYLOR_TEST_VIEW },
  'rc-taylor-c': { label: 'Red Canyon pastures: C (wide)', center: [-108.724, 42.621], zoom: 11.6,
                   detail: TAYLOR_TEST_VIEW }
};

// Browser-storage key for one region. A region whose keep-out zones were swapped for new data
// (dataVer) gets fresh keys, so edits, gaps, reviews and payments tied to the old zone ids
// never land on the new shapes. The old saved data stays in the browser, untouched.
function rkey(prefix, region) {
  const v = REGIONS[region] && REGIONS[region].dataVer;
  return prefix + region + (v ? '@' + v : '');
}

const GAP_HALF_M = 15; // half of the 30 m gap width, for point→square seals

/* ---------------- State ---------------- */

let map;
let currentRegion = 'martinell';
const regionData = {};      // region -> {layer: FeatureCollection}
const gapOpenState = {};    // region -> {gapId: bool}
let usedStubData = false;
let geolocate;

/* ---------------- Data loading ---------------- */

async function fetchLayer(region, layer) {
  // demo bundle mode (chat-only artifact): data comes from the imported file
  if (window.__BUNDLE && window.__BUNDLE.data && window.__BUNDLE.data[region] && window.__BUNDLE.data[region][layer]) {
    return JSON.parse(JSON.stringify(window.__BUNDLE.data[region][layer]));
  }
  for (const root of [DATA_ROOT, STUB_ROOT]) {
    try {
      const file = (REGIONS[region] && REGIONS[region].files && REGIONS[region].files[layer]) || layer;
      const res = await fetch(`${root}/${region}/${file}.geojson`);
      if (res.ok) {
        if (root === STUB_ROOT) usedStubData = true;
        return await res.json();
      }
    } catch (e) { /* offline or missing — try next root / give up quietly */ }
  }
  return { type: 'FeatureCollection', features: [] };
}

async function loadRegion(region) {
  if (regionData[region]) return regionData[region];
  const out = {};
  const results = await Promise.all(LAYER_FILES.map(l => fetchLayer(region, l)));
  LAYER_FILES.forEach((l, i) => { out[l] = results[i]; });
  // Toby places every water gap himself — ignore any shipped/default gaps,
  // and restore the gaps he placed earlier on this device.
  out.water_gaps.features = out.water_gaps.features.filter(
    f => String(f.properties && f.properties.id).startsWith('user-'));
  try {
    const saved = JSON.parse(localStorage.getItem(rkey('userGaps:', region)));
    if (saved && Array.isArray(saved.feats)) {
      out.water_gaps.features = saved.feats;
      gapOpenState[region] = saved.state || {};
    }
  } catch (e) { /* no saved gaps, or storage unavailable — start clean */ }
  // Keep the untouched pipeline shape for "Start over", and restore the
  // rancher's saved seasonal boundary edits if any exist on this device.
  out.exclusionPristine = JSON.parse(JSON.stringify(out.exclusion));
  try {
    let edit = JSON.parse(localStorage.getItem(rkey('riparianEdit:', region)));
    if (edit && Array.isArray(edit.features)) edit = migrateSnapshot(edit, out.exclusionPristine);
    if (edit && edit.changed) {
      out.exclusion = applyEditOverlay(out.exclusionPristine, edit);
      out.editSavedAt = edit.savedAt;
    }
  } catch (e) { /* no saved edits — use the suggested boundary */ }
  regionData[region] = out;
  // seed gap open/closed state from the data (default: open)
  gapOpenState[region] = gapOpenState[region] || {};
  for (const f of out.water_gaps.features) {
    const id = f.properties.id;
    if (!(id in gapOpenState[region])) {
      gapOpenState[region][id] = f.properties.open !== false;
    }
  }
  // grazing windows whose days are over close themselves
  const over = expireGrazing(region);
  if (over.length) setTimeout(() => over.forEach((m, i) => setTimeout(() => toast(m, 4000), i * 4200)), 1500);
  return out;
}

/* ---------------- Gap geometry helpers ---------------- */

function polygonCentroid(geom) {
  const ring = geom.type === 'MultiPolygon' ? geom.coordinates[0][0] : geom.coordinates[0];
  let x = 0, y = 0;
  for (const c of ring) { x += c[0]; y += c[1]; }
  return [x / ring.length, y / ring.length];
}

function squareAround(lon, lat, halfM) {
  const dLat = halfM / 111320;
  const dLon = halfM / (111320 * Math.cos(lat * Math.PI / 180));
  return {
    type: 'Polygon',
    coordinates: [[
      [lon - dLon, lat - dLat], [lon + dLon, lat - dLat],
      [lon + dLon, lat + dLat], [lon - dLon, lat + dLat],
      [lon - dLon, lat - dLat]
    ]]
  };
}

// From raw water_gaps features build two collections: icon points, and seal
// polygons — the precomputed "closed" patch drawn in red atop the exclusion
// layer (visual seal, no geometry math on the phone). The pipeline ships each
// gap as a Point ("wg-a1") plus a plug polygon ("wg-a1-plug"); pair them by
// id. A lone point gets a synthesized 30 m square; a lone polygon stands on
// its own with its centroid as the icon anchor.
function buildGapCollections(region) {
  const raw = regionData[region].water_gaps.features;
  const state = gapOpenState[region];
  const pts = raw.filter(f => f.geometry.type === 'Point');
  const polys = raw.filter(f => f.geometry.type !== 'Point');
  const usedPoly = new Set();
  const gaps = [];
  for (const f of pts) {
    const pid = f.properties.id;
    const seal =
      polys.find(q => q.properties.id === pid + '-plug') ||
      polys.find(q => !usedPoly.has(q.properties.id) && q.properties.name === f.properties.name) ||
      null;
    if (seal) usedPoly.add(seal.properties.id);
    const c = f.geometry.coordinates;
    gaps.push({
      id: pid, name: f.properties.name, width_m: f.properties.width_m || 30,
      center: c,
      sealGeom: seal ? seal.geometry : squareAround(c[0], c[1], GAP_HALF_M)
    });
  }
  for (const q of polys) {
    if (usedPoly.has(q.properties.id)) continue;
    gaps.push({
      id: q.properties.id, name: q.properties.name, width_m: q.properties.width_m || 30,
      center: polygonCentroid(q.geometry), sealGeom: q.geometry
    });
  }
  const points = [], seals = [], toes = [];
  for (const g of gaps) {
    const open = state[g.id] !== false;
    const props = { id: g.id, name: g.name || 'Water gap', width_m: g.width_m, open };
    const src = raw.find(x => x.properties.id === g.id);
    if (src) { props.lane_ft = src.properties.lane_ft; props.lane_to = src.properties.lane_to; props.shape = src.properties.shape; props.acres = src.properties.acres; }
    points.push({ type: 'Feature', properties: props, geometry: { type: 'Point', coordinates: g.center } });
    seals.push({ type: 'Feature', properties: props, geometry: g.sealGeom });
    // the far-end handle shows while placing or when the gap's card is open
    if (props.lane_to && props.shape !== 'custom' && (g.id === 'user-pending' || g.id === selectedGapId)) {
      toes.push({ type: 'Feature', properties: { id: g.id }, geometry: { type: 'Point', coordinates: props.lane_to } });
    }
  }
  return {
    points: { type: 'FeatureCollection', features: points },
    seals: { type: 'FeatureCollection', features: seals },
    toes: { type: 'FeatureCollection', features: toes }
  };
}

/* ---------------- Map setup ---------------- */

function makeDropletImage(fillColor) {
  const s = 44, r = window.devicePixelRatio || 1;
  const cv = document.createElement('canvas');
  cv.width = s * r; cv.height = s * r;
  const g = cv.getContext('2d');
  g.scale(r, r);
  g.beginPath();
  g.moveTo(22, 5);
  g.bezierCurveTo(28, 15, 34, 21, 34, 27);
  g.arc(22, 27, 12, 0, Math.PI, false);
  g.bezierCurveTo(10, 21, 16, 15, 22, 5);
  g.closePath();
  g.fillStyle = fillColor;
  g.fill();
  g.lineWidth = 2.5;
  g.strokeStyle = '#ffffff';
  g.stroke();
  return { img: g.getImageData(0, 0, s * r, s * r), ratio: r };
}

function firstSymbolFont() {
  try {
    const found = [];
    for (const lyr of map.getStyle().layers) {
      if (lyr.type === 'symbol' && lyr.layout && lyr.layout['text-font']) {
        const f = lyr.layout['text-font'];
        if (Array.isArray(f)) found.push(...f.filter(x => typeof x === 'string'));
        else if (typeof f === 'string') found.push(f);
      }
    }
    const reg = found.find(f => /regular/i.test(f));
    if (reg) return [reg];
    if (found.length) return [found[0]];
  } catch (e) { /* fall through */ }
  return [window.__BUNDLE ? 'Open Sans Regular' : 'Arial Regular'];
}

function addSourcesAndLayers() {
  const d = regionData[currentRegion];
  const gaps = buildGapCollections(currentRegion);

  map.addSource('ownership', { type: 'geojson', data: d.ownership });
  map.addSource('allotments', { type: 'geojson', data: d.allotments });
  map.addSource('pastures', { type: 'geojson', data: d.pastures });
  map.addSource('exclusion', { type: 'geojson', data: d.exclusion });
  map.addSource('gap-seals', { type: 'geojson', data: gaps.seals });
  map.addSource('gap-points', { type: 'geojson', data: gaps.points });
  map.addSource('gap-toes', { type: 'geojson', data: gaps.toes });
  map.addSource('paddock', { type: 'geojson', data: d.paddock });
  map.addSource('springs', { type: 'geojson', data: d.springs });

  const ownerStr = ['downcase', ['to-string', ['coalesce', ['get', 'owner'], ['get', 'name'], '']]];

  // Ownership: muted tints. BLM yellow, state blue, USFWS purple, private untinted.
  map.addLayer({
    id: 'ownership-fill', type: 'fill', source: 'ownership',
    layout: { visibility: 'none' },
    paint: {
      'fill-color': ['case',
        ['in', 'blm', ownerStr], 'rgba(255, 214, 79, 0.22)',
        ['in', 'bureau of land', ownerStr], 'rgba(255, 214, 79, 0.22)',
        ['in', 'usfws', ownerStr], 'rgba(171, 71, 188, 0.25)',
        ['in', 'fish and wildlife', ownerStr], 'rgba(171, 71, 188, 0.25)',
        ['in', 'state', ownerStr], 'rgba(66, 165, 245, 0.22)',
        ['in', 'ranch land', ownerStr], 'rgba(124, 179, 66, 0.25)',
        'rgba(0,0,0,0)']
    }
  });

  // Ranch pastures (only regions that ship a pasture map): pale yellow
  // fence lines + names, like the rancher's own map.
  map.addLayer({
    id: 'pastures-line', type: 'line', source: 'pastures',
    paint: { 'line-color': '#ffe27a', 'line-width': 1.6, 'line-opacity': 0.95 }
  });
  map.addLayer({
    id: 'pastures-label', type: 'symbol', source: 'pastures', minzoom: 11.5,
    layout: {
      'text-field': ['get', 'name'],
      'text-font': firstSymbolFont(),
      'text-size': 12,
      'symbol-placement': 'point'
    },
    paint: {
      'text-color': '#fff1b8',
      'text-halo-color': 'rgba(0,0,0,0.85)',
      'text-halo-width': 1.4
    }
  });

  // Allotments: thin orange outlines + name labels.
  map.addLayer({
    id: 'allotments-line', type: 'line', source: 'allotments',
    paint: { 'line-color': '#ff9d2e', 'line-width': 1.5, 'line-opacity': 0.9 }
  });
  map.addLayer({
    id: 'allotments-label', type: 'symbol', source: 'allotments',
    layout: {
      'text-field': ['get', 'name'],
      'text-font': firstSymbolFont(),
      'text-size': 13,
      'symbol-placement': 'point'
    },
    paint: {
      'text-color': '#ffc46b',
      'text-halo-color': 'rgba(0,0,0,0.85)',
      'text-halo-width': 1.4
    }
  });

  // Exclusion: translucent light-blue fill, solid edge (calm, not aggressive).
  map.addLayer({
    id: 'exclusion-fill', type: 'fill', source: 'exclusion',
    paint: {
      // ghosts (too_small + irrigated) = faint blue with dotted edge;
      // narrow fades; everything else solid blue
      'fill-color': '#6fb3e8',
      'fill-opacity': ['case',
        ['==', ['get', 'enforce'], 'too_small'], 0.12,
        ['==', ['get', 'enforce'], 'irrigated'], 0.12,
        ['==', ['get', 'enforce'], 'narrow'], 0.14,
        0.3]
    }
  });
  map.addLayer({
    id: 'exclusion-line', type: 'line', source: 'exclusion',
    filter: ['all', ['!=', ['get', 'enforce'], 'narrow'], ['!=', ['get', 'enforce'], 'too_small'], ['!=', ['get', 'enforce'], 'irrigated'], ['!=', ['get', 'graze_on'], true]],
    paint: { 'line-color': '#4f9fd9', 'line-width': 2 }
  });
  map.addLayer({
    id: 'exclusion-line-narrow', type: 'line', source: 'exclusion',
    filter: ['==', ['get', 'enforce'], 'narrow'],
    paint: { 'line-color': '#7fb8d8', 'line-width': 1.5, 'line-dasharray': [1.5, 1.5] }
  });
  map.addLayer({
    id: 'exclusion-line-established', type: 'line', source: 'exclusion',
    filter: ['all', ['==', ['get', 'established'], '2026'], ['!=', ['get', 'graze_on'], true]],   // grazing reaches draw dashed instead
    paint: { 'line-color': '#d9a03a', 'line-width': 3 }
  });
  // Grazing allowed: hatched amber over the zone, dashed amber edge
  // Grazing allowed: the fence line goes dashed gold, like a gate left
  // open. The blue stays: it is still the riparian area.
  map.addLayer({
    id: 'exclusion-graze-line', type: 'line', source: 'exclusion',
    filter: ['==', ['get', 'graze_on'], true],
    paint: { 'line-color': '#e0a83c', 'line-width': 4, 'line-dasharray': [3, 2] }
  });
  map.addSource('review-highlight', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addLayer({
    id: 'review-highlight-line', type: 'line', source: 'review-highlight',
    paint: { 'line-color': '#ffffff', 'line-width': 4, 'line-opacity': 0.9, 'line-dasharray': [1.2, 1] }
  });
  map.addLayer({
    id: 'exclusion-line-toosmall', type: 'line', source: 'exclusion',
    filter: ['any', ['==', ['get', 'enforce'], 'too_small'], ['==', ['get', 'enforce'], 'irrigated']],
    paint: { 'line-color': '#7fb8d8', 'line-width': 2, 'line-dasharray': [0.6, 1.6] }
  });

  // Water gaps. OPEN = a real hole cut out of the exclusion polygons (see
  // displayedExclusionFC) — the ground shows through; only a dashed white
  // gate outline marks where it is. CLOSED = no cut; a subtle solid outline.
  map.addLayer({
    id: 'gap-fill', type: 'fill', source: 'gap-seals',
    filter: ['==', ['get', 'open'], false],
    paint: { 'fill-color': '#6fb3e8', 'fill-opacity': 0.12 }
  });
  map.addLayer({
    id: 'gap-line-open', type: 'line', source: 'gap-seals',
    filter: ['==', ['get', 'open'], true],
    paint: { 'line-color': '#ffffff', 'line-width': 2.5, 'line-dasharray': [2, 1.5] }
  });
  map.addLayer({
    id: 'gap-line-closed', type: 'line', source: 'gap-seals',
    filter: ['==', ['get', 'open'], false],
    paint: { 'line-color': '#4f9fd9', 'line-width': 2.5 }
  });

  // Paddock: white/yellow line with a soft glow.
  map.addLayer({
    id: 'paddock-glow', type: 'line', source: 'paddock',
    paint: { 'line-color': '#fff8c4', 'line-width': 7, 'line-opacity': 0.25, 'line-blur': 2 }
  });
  map.addLayer({
    id: 'paddock-line', type: 'line', source: 'paddock',
    paint: { 'line-color': '#f6f0b8', 'line-width': 2.5 }
  });

  // Springs: small light-blue dots.
  map.addLayer({
    id: 'springs-dot', type: 'circle', source: 'springs',
    paint: {
      'circle-radius': 4.5,
      'circle-color': '#7fe3ff',
      'circle-stroke-color': '#ffffff',
      'circle-stroke-width': 1.5
    }
  });

  // Brush stroke live preview (boundary edit mode)
  map.addSource('brush-stroke', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addLayer({
    id: 'brush-stroke-line', type: 'line', source: 'brush-stroke',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': '#5aa9e8', 'line-width': BRUSH_RADIUS_PX * 2, 'line-opacity': 0.35 }
  });

  // Data-source labels: every feature says where its data really came from
  // (the "source" property written by the pipeline). Toggleable in the sheet.
  const srcLabelPaint = {
    'text-color': '#d8ecff',
    'text-halo-color': 'rgba(0,0,0,0.85)',
    'text-halo-width': 1.3
  };
  map.addLayer({
    id: 'ownership-source-label', type: 'symbol', source: 'ownership',
    minzoom: 11,
    layout: {
      visibility: 'none',
      'text-field': ['concat', ['get', 'name'], ' · ', ['get', 'source']],
      'text-font': firstSymbolFont(),
      'text-size': 10,
      'symbol-placement': 'point'
    },
    paint: { ...srcLabelPaint, 'text-color': '#ffe9a8' }
  });
  map.addLayer({
    id: 'springs-source-label', type: 'symbol', source: 'springs',
    minzoom: 13.5,
    layout: {
      'text-field': 'Potential Spring',
      'text-font': firstSymbolFont(),
      'text-size': 10,
      'text-offset': [0, 1.1],
      'text-anchor': 'top'
    },
    paint: { ...srcLabelPaint, 'text-color': '#bff0ff' }
  });

  map.addLayer({
    id: 'gap-name-label', type: 'symbol', source: 'gap-points',
    minzoom: 14.5,
    layout: {
      'text-field': ['get', 'name'],
      'text-font': firstSymbolFont(),
      'text-size': 11,
      'text-offset': [0, 1.6],
      'text-anchor': 'top'
    },
    paint: {
      'text-color': '#bfe0ff',
      'text-halo-color': 'rgba(0,0,0,0.85)',
      'text-halo-width': 1.3
    }
  });

  // Far-end lane handle: a white square you drag to the real water.
  map.addLayer({
    id: 'gap-toe-handle', type: 'circle', source: 'gap-toes',
    paint: {
      'circle-radius': 9,
      'circle-color': '#ffffff',
      'circle-stroke-color': '#2979ff',
      'circle-stroke-width': 3
    }
  });

  // Droplet markers on top.
  map.addLayer({
    id: 'gap-icons', type: 'symbol', source: 'gap-points',
    layout: {
      'icon-image': ['case', ['get', 'open'], 'drop-open', 'drop-closed'],
      'icon-size': 0.75,
      'icon-allow-overlap': true
    }
  });
}

// Exclusion as displayed: the pristine pipeline polygons minus every OPEN
// water gap (a real geometry cut via turf.difference, so the ground shows
// through the gap — no layers stacked on top). Closed gaps cut nothing.
function displayedExclusionFC(region) {
  const orig = regionData[region].exclusion;
  const state = gapOpenState[region];
  const cutters = [];
  const gaps = buildGapCollections(region);
  for (const s of gaps.seals.features) {
    if (state[s.properties.id] !== false) cutters.push(s); // open gaps cut
  }
  if (!cutters.length || typeof turf === 'undefined') return orig;
  const feats = orig.features.map(f => {
    let g = f;
    for (const c of cutters) {
      try {
        if (turf.booleanIntersects(g, c)) {
          const diff = turf.difference(turf.featureCollection([g, c]));
          if (diff) { diff.properties = f.properties; g = diff; }
        }
      } catch (e) { /* keep the un-cut feature rather than crash */ }
    }
    return g;
  }).filter(Boolean);
  return { type: 'FeatureCollection', features: feats };
}

function refreshRegionSources() {
  if (!map.getSource('exclusion')) return;
  const d = regionData[currentRegion];
  const gaps = buildGapCollections(currentRegion);
  map.getSource('ownership').setData(d.ownership);
  map.getSource('allotments').setData(d.allotments);
  map.getSource('pastures').setData(d.pastures);
  map.getSource('exclusion').setData(displayedExclusionFC(currentRegion));
  map.getSource('gap-seals').setData(gaps.seals);
  map.getSource('gap-points').setData(gaps.points);
  map.getSource('gap-toes').setData(gaps.toes);
  map.getSource('paddock').setData(d.paddock);
  map.getSource('springs').setData(d.springs);
}

function refreshGapSources() {
  // sources exist only after the style loads; data edits made before that
  // are picked up by addSourcesAndLayers anyway
  if (!map.getSource('gap-seals')) return;
  const gaps = buildGapCollections(currentRegion);
  map.getSource('gap-seals').setData(gaps.seals);
  map.getSource('gap-points').setData(gaps.points);
  map.getSource('gap-toes').setData(gaps.toes);
  map.getSource('exclusion').setData(displayedExclusionFC(currentRegion));
}

/* ---------------- UI helpers ---------------- */

const $ = (sel) => document.querySelector(sel);

let toastTimer;
function toast(msg, ms) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, ms || 2600);
}

// Map-first (Toby-approved 3 Sep): nothing floats at rest. The map is the
// app; cards only exist while something is tapped. "showHintCard" now means
// "return to rest" — every existing caller keeps working.
function showHintCard() {
  if (selectedGapId) { selectedGapId = null; try { refreshGapSources(); } catch (e) {} }
  const c = $('#card');
  if (c) c.hidden = true;
  $('#card-body').innerHTML = '';
}

function revealCard() {
  const c = $('#card');
  if (c) c.hidden = false;
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

let lastZoneId = null;

function showExclusionCard(props) {
  revealCard();
  lastZoneId = props.id;
  const acres = (props.acres != null) ? Math.round(props.acres).toLocaleString() : null;
  const attrs = [];
  if (props.strm_type) attrs.push('dominant Strm_Type: ' + esc(props.strm_type));
  if (props.veg_pct != null) attrs.push('mesic persistence (Veg_Pct): ' + Math.round(props.veg_pct) + '%');
  let narrowNote = '';
  if (props.enforce === 'narrow') {
    narrowNote =
      '<p class="card-sub" style="color:#ffd28a"><b>Narrow zone</b>: this piece is under 25 m wide everywhere. ' +
      'Collar GPS error plus the warning band need about 25&ndash;30 m to hold a boundary reliably ' +
      '(Nofence 25 m rule; AZ Extension 100 ft; USDA burn study used a 30 m cue buffer).</p>' +
      '<div class="gap-toggle"><button id="ex-widen-btn" class="sel-open">Widen to a size collars can hold</button></div>';
  } else if (props.enforce === 'too_small') {
    narrowNote =
      '<p class="card-sub" style="color:#ffd28a"><b>Too small for collars</b>: this spot is under 10 m wide. ' +
      'No collar system has ever held a boundary that tight, so it is not part of the keep-out area. ' +
      'If it matters (a seep, a spring), widen it: the whole widened circle becomes the keep-out.</p>' +
      '<div class="gap-toggle"><button id="ex-widen-btn" class="sel-open">Widen to protect this spot</button></div>';
  } else if (props.enforce === 'irrigated' && props.ghost_note) {
    // dotted zones that are not about irrigation (hay meadow named by the
    // ranch, or a spot where the two mapping methods disagree)
    narrowNote =
      '<p class="card-sub" style="color:#bfe0ff"><b>' + esc(props.ghost_title || 'Your call') + '</b>: ' +
      esc(props.ghost_note) + '</p>' +
      '<div class="gap-toggle"><button id="ex-promote-btn" class="sel-open">Add to exclusion</button></div>';
  } else if (props.enforce === 'irrigated') {
    narrowNote =
      '<p class="card-sub" style="color:#bfe0ff"><b>Watered ground</b>: this land is green because it gets ' +
      'irrigated (satellite irrigation map, 2+ of the last 10 years' +
      (props.irr_freq != null ? ', watered in ' + Math.round(props.irr_freq * 10) + ' of 10' : '') +
      '). It is not part of the keep-out area by default. If it should be, add it.</p>' +
      '<div class="gap-toggle"><button id="ex-promote-btn" class="sel-open">Add to exclusion</button></div>';
  } else if (props.enforce === 'included') {
    narrowNote =
      '<p class="card-sub" style="color:#9fe3b9"><b>Added by you</b>: ' +
      (props.ghost_kind ? 'ground' : 'watered ground') + ' you chose to include in the keep-out area.</p>' +
      '<div class="gap-toggle"><button id="ex-demote-btn">Remove again</button></div>';
  } else if (props.enforce === 'widened') {
    narrowNote =
      '<p class="card-sub" style="color:#9fe3b9"><b>Widened by you</b>: grown by 15 m on every side so the ' +
      'boundary is at least 30 m across, wide enough for collars to hold.</p>' +
      '<div class="gap-toggle"><button id="ex-unwiden-btn">Undo widening</button></div>';
  }
  const isGuard = !!props.spring_guard;
  const est = props.established === '2026';
  const lifecycle = (['ok', 'included', 'widened'].includes(props.enforce || 'ok') && !isGuard);
  const edited = !!props._edited;
  const grazing = lifecycle && est && grazeActive(props);
  const reach = lifecycle ? reachOf(props.id) : [];
  const badge = lifecycle
    ? (grazing ? `<span class="zone-badge graze">Grazing allowed &middot; ${grazeDaysLeft(props)} day${grazeDaysLeft(props) === 1 ? '' : 's'} left</span>`
       : est ? '<span class="zone-badge gold">Established 2026</span>'
       : edited ? '<span class="zone-badge mid">Edited &middot; not yet established</span>'
       : '<span class="zone-badge prop">Proposed</span>')
    : '';
  // one primary action (the next lifecycle step); opening a reach for
  // grazing is uncommon, so it sits as a quiet link, not a button
  let primary = '', secondary = '', links = '';
  if (lifecycle) {
    if (grazing) {
      // grazing is opened and closed from My areas; the card only shows it
      primary = '<div class="gap-toggle"><button id="ex-edit-btn" class="sel-open">Adjust boundary</button></div>';
      links = '<p class="card-sub">Open and close grazing from My areas.</p>';
    } else if (est) {
      primary = '<div class="gap-toggle"><button id="ex-edit-btn" class="sel-open">Adjust boundary</button></div>';
      links = '<button id="ex-unest-btn" class="link-btn">Un-mark established</button>';
    } else {
      primary = '<div class="gap-toggle"><button id="ex-est-btn" class="sel-open">Mark established for 2026</button></div>';
      secondary = '<div class="gap-toggle"><button id="ex-edit-btn">Adjust boundary</button></div>';
    }
  } else {
    secondary = '<div class="gap-toggle"><button id="ex-edit-btn" class="sel-open">Adjust boundary</button></div>';
  }
  const reachLine = ' &middot; ' + (reach.length > 1 ? reachAcres(reach).toLocaleString() + ' acres' : (acres ? acres + ' acres' : ''));
  // private land only: one quiet line, no colors on the map, no nudge to draw bigger
  const nrcsLine = (lifecycle && reach.length && onPrivateLand(reach[0]))
    ? `<button id="ex-nrcs" class="nrcs-line"><span>Potential NRCS funding: ${nrcsLineText(reach)}<small>Codes 528 + 472</small></span><i class="chev">&#8250;</i></button>`
    : '';
  const payOffer = lifecycle && reach.length ? (currentOffer(props.id) || offersForReach(props.id)[0] || null) : null;
  let payLine = '', payBadge = '';
  if (payOffer) {
    const t = payLineText(payOffer);
    payLine = `<button id="ex-pay" class="nrcs-line"><span>${esc(t.main)}<small>${esc(t.sub)}</small></span><i class="chev">&#8250;</i></button>`;
    if (paymentStatus(payOffer) === 'accepted') payBadge = `<span class="zone-badge pay">Payment accepted &middot; ${fmtAmount(payOffer.properties.amount)}</span>`;
  }
  $('#card-body').innerHTML =
    '<button class="card-close" aria-label="Close">&times;</button>' +
    `<p class="card-kicker">${isGuard ? 'Spring guard' : 'Exclusion zone'}</p>` +
    `<p class="card-main">${esc(props.name || 'Creek bottom')}${lifecycle ? reachLine : (acres ? ' &middot; ' + acres + ' acres' : '')}</p>` +
    badge + payBadge +
    (isGuard
      ? '<p class="card-sub">A ready-made circle around a mapped spring, sized so collars can hold it. ' +
        'If this spring is not real any more, remove it.</p>' +
        '<div class="gap-toggle"><button id="ex-guard-off">Remove this guard</button></div>'
      : '') +
    '<details class="data-details"><summary>Where this comes from</summary>' +
    '<p class="card-sub">Drawn from 40 years of satellite pictures: a spot counts when it was green in at least 5 of the last 10 summers and is not irrigated farm ground. ' +
    'Data: Univ. of Montana mesic maps, USGS water maps, IrrMapper irrigation maps.' +
    (attrs.length ? '<br>This piece: ' + attrs.join('; ') + '.' : '') +
    (props.source ? '<br>Source tag: ' + esc(props.source) : '') + '</p></details>' +
    narrowNote +
    primary + secondary + nrcsLine + payLine + links;
  $('.card-close').onclick = showHintCard;
  const nbtn = $('#ex-nrcs');
  if (nbtn) nbtn.onclick = () => openNrcsSheet(props.id);
  const pbtn2 = $('#ex-pay');
  if (pbtn2) pbtn2.onclick = () => openDeferSheet(props.id, 'view');
  $('#ex-edit-btn').onclick = enterBoundaryEdit;
  const wbtn = $('#ex-widen-btn');
  if (wbtn) wbtn.onclick = () => widenFeature(props.id);
  const ubtn = $('#ex-unwiden-btn');
  if (ubtn) ubtn.onclick = () => unwidenFeature(props.id);
  const pbtn = $('#ex-promote-btn');
  if (pbtn) pbtn.onclick = () => setEnforce(props.id, 'included', 'Added to the keep-out area.');
  const dbtn = $('#ex-demote-btn');
  if (dbtn) dbtn.onclick = () => setEnforce(props.id, 'irrigated', 'Back to watered-ground status.');
  const gbtn = $('#ex-guard-off');
  if (gbtn) gbtn.onclick = () => removeSpringGuard(props.id);
  const ebtn = $('#ex-est-btn');
  if (ebtn) ebtn.onclick = () => setEstablished(props.id, '2026', 'Established for the 2026 season.');
  const ubtn2 = $('#ex-unest-btn');
  if (ubtn2) ubtn2.onclick = () => setEstablished(props.id, null, 'Un-marked.');
  const gon = $('#ex-graze-on');
  if (gon) gon.onclick = () => openGrazeSheet(props.id);
}

function setEstablished(fid, val, msg) {
  // lifecycle works on the whole reach (every panel touching this one)
  const reach = reachOf(fid);
  if (!reach.length) return;
  for (const f of reach) { if (val) f.properties.established = val; else delete f.properties.established; }
  if (!val) { closeGrazing(fid, true); const ep = endDeferredPayment(fid, 'Un-marked'); if (ep && msg) msg += ' The ' + fmtAmount(ep.properties.amount) + ' payment ended.'; }
  persistSeasonEdit(currentRegion);
  refreshGapSources();
  showExclusionCard(reach.find(x => x.properties.id === fid).properties);
  if (msg) toast(msg);
}

function removeSpringGuard(fid) {
  const feats = regionData[currentRegion].exclusion.features;
  const i = feats.findIndex(x => x.properties.id === fid);
  if (i < 0) return;
  feats.splice(i, 1);
  persistSeasonEdit(currentRegion);
  refreshGapSources();
  showHintCard();
  toast('Spring guard removed.');
}

// Flip a feature between ghost and included (no geometry change), persisted
// with the seasonal edit.
function setEnforce(fid, val, msg, quiet) {
  const f = regionData[currentRegion].exclusion.features.find(x => x.properties.id === fid);
  if (!f) return;
  f.properties.enforce = val;
  if (val === 'included') {
    // shape a collar can hold, lanes kept; remember the raw outline so
    // "Remove again" can put it back exactly
    f.properties._origGeom = f.geometry;
    snapFeatureToCollar(fid);
  } else if (val === 'irrigated') {
    const d = regionData[currentRegion];
    d.exclusion.features = d.exclusion.features.filter(x => !x.properties.id.startsWith(fid + '-'));
    const orig = pristineFeature(currentRegion, fid);
    if (orig) { f.geometry = orig.geometry; f.properties = orig.properties; }
    else if (f.properties._origGeom) {
      f.geometry = f.properties._origGeom;
      delete f.properties._origGeom;
      delete f.properties.pts;
      delete f.properties.established;
      f.properties.acres = Math.round(turf.area(f) / 4046.8564 * 10) / 10;
    }
  }
  persistSeasonEdit(currentRegion);
  refreshGapSources();
  if (quiet) return;
  const shown = regionData[currentRegion].exclusion.features.find(x => x.properties.id === fid) || f;
  showExclusionCard(shown.properties);
  toast(msg);
}

/* ---------------- Saved-season chip + guided review tour ---------------- */

function updateSeasonChip() {
  const chip = $('#season-chip');
  if (!chip) return;
  const d = regionData[currentRegion];
  if (d && d.editSavedAt) {
    chip.textContent = 'Your 2026 area · saved ' + new Date(d.editSavedAt).toLocaleDateString();
    chip.hidden = false;
    chip.onclick = showSeasonCard;
  } else {
    chip.hidden = true;
  }
}

function showSpringCard(props) {
  revealCard();
  $('#card-body').innerHTML =
    '<button class="card-close" aria-label="Close">&times;</button>' +
    '<p class="card-kicker">Potential Spring</p>' +
    `<p class="card-main">${esc(props.name || 'Potential spring')}</p>` +
    '<p class="card-sub">USGS spring point, some are outdated. If real, exclude.</p>' +
    (props.source ? `<p class="card-sub" style="opacity:.7">Source tag: ${esc(props.source)}</p>` : '');
  $('.card-close').onclick = showHintCard;
}

function showSeasonCard() {
  revealCard();
  const d = regionData[currentRegion];
  const feats = d.exclusion.features;
  const enforced = feats.filter(f => f.properties.enforce !== 'too_small' && f.properties.enforce !== 'irrigated');
  const totalAc = Math.round(enforced.reduce((a, f) => a + (f.properties.acres || 0), 0));
  const widened = feats.filter(f => f.properties.enforce === 'widened').length;
  $('#card-body').innerHTML =
    '<button class="card-close" aria-label="Close">&times;</button>' +
    '<p class="card-kicker">Your 2026 riparian area</p>' +
    `<p class="card-main">${totalAc.toLocaleString()} acres excluded</p>` +
    `<p class="card-sub">Saved ${new Date(d.editSavedAt).toLocaleDateString()} on this device.` +
    (widened ? ` ${widened} small spot${widened > 1 ? 's' : ''} widened to protect.` : '') +
    ' This map IS your saved version. What you see is what is saved.</p>' +
    '<div class="gap-toggle">' +
    '<button id="sc-edit" class="sel-open">Adjust boundary</button>' +
    '<button id="sc-reset">Back to suggested</button>' +
    '</div>';
  $('.card-close').onclick = showHintCard;
  $('#sc-edit').onclick = enterBoundaryEdit;
  $('#sc-reset').onclick = () => {
    const dd = regionData[currentRegion];
    dd.exclusion.features = JSON.parse(JSON.stringify(dd.exclusionPristine.features));
    dd.editSavedAt = null;
    try { localStorage.removeItem(rkey('riparianEdit:', currentRegion)); } catch (e) {}
    refreshGapSources();
    updateSeasonChip();
    showHintCard();
    toast('Back to the suggested boundary.');
  };
}

// The review tour: fly the rancher to every spot that needs a real decision.
// Watered ground and small wet spots (in or out?), and narrow pieces (widen
// or keep?). Big healthy zones need no decision, so they are not in the tour.
// Each decision is remembered per device.
function reviewedIds(region) {
  try { return new Set(JSON.parse(localStorage.getItem(rkey('reviewed:', region))) || []); }
  catch (e) { return new Set(); }
}

function buildReviewList(region) {
  const d = regionData[region];
  if (!d) return [];
  const done = reviewedIds(region);
  const feats = d.exclusion.features.filter(f => !done.has(f.properties.id));
  const byAcres = (a, b) => (b.properties.acres || 0) - (a.properties.acres || 0);
  const pick = (flag, n, reason, kind) =>
    feats.filter(f => f.properties.enforce === flag && (f.properties.ghost_kind || '') === (kind || ''))
      .sort(byAcres).slice(0, n)
      .map(f => ({ f, reason: f.properties.ghost_note ? f.properties.ghost_note + ' Add it to the keep-out area, or leave it out.' : reason }));
  return [
    ...pick('irrigated', 5, '', 'check'),
    ...pick('irrigated', 3, '', 'meadow'),
    ...pick('irrigated', 4, 'Watered ground, green because it gets irrigated. It is left out unless you add it. Add it to the keep-out area, or leave it out.'),
    ...pick('too_small', 4, 'A small wet spot, under 10 m wide. Collars cannot hold it as is. Widen it to protect it, or leave it out.'),
    ...pick('narrow', 2, 'A narrow piece of the keep-out area, under 25 m wide. Collars may not hold a line this tight. Widen it, or keep it as is.')
  ].slice(0, 12);
}

let reviewList = [], reviewIdx = 0;

function startReview() {
  reviewList = buildReviewList(currentRegion);
  reviewIdx = 0;
  if (!reviewList.length) { toast('Nothing left to check. Nice.'); showHintCard(); return; }
  goReviewItem();
}

function clearReviewHighlight() {
  try { map.getSource('review-highlight').setData({ type: 'FeatureCollection', features: [] }); } catch (e) {}
}

function goReviewItem() {
  if (reviewIdx >= reviewList.length) {
    clearReviewHighlight();
    showHintCard();
    // the queue refills with the next-biggest spots, so only say "all
    // checked" when it is actually empty (skipped spots come back too)
    const more = buildReviewList(currentRegion).length;
    toast(more
      ? 'Done for now. The next spots to check are in My areas.'
      : 'All checked. Nice work.', 3600);
    return;
  }
  const item = reviewList[reviewIdx];
  const f = item.f;
  const p = f.properties;
  try {
    map.getSource('review-highlight').setData({ type: 'FeatureCollection', features: [f] });
    const bb = turf.bbox(f);
    map.fitBounds([[bb[0], bb[1]], [bb[2], bb[3]]], { padding: 90, maxZoom: 17, duration: 900 });
  } catch (e) {}
  revealCard();
  // Compact card on purpose: the point is to LOOK at the map, not read.
  // Two decision buttons per spot; each label says exactly what happens.
  // Any decision records the spot as reviewed and moves to the next one.
  let actLabel, passLabel, passToast;
  if (p.enforce === 'too_small') {
    actLabel = 'Widen to protect'; passLabel = 'Leave it out';
    passToast = 'Left out. Nothing changes here.';
  } else if (p.enforce === 'irrigated') {
    actLabel = 'Add to exclusion'; passLabel = 'Leave it out';
    passToast = 'Left out. Nothing changes here.';
  } else { // narrow
    actLabel = 'Widen'; passLabel = 'Keep as is';
    passToast = 'Kept as is.';
  }
  $('#card-body').innerHTML =
    '<button class="card-close" id="rv-stop" aria-label="Stop checking">&times;</button>' +
    `<p class="card-kicker">Check ${reviewIdx + 1} of ${reviewList.length}</p>` +
    `<p class="card-sub" style="margin-top:2px">${item.reason}</p>` +
    '<div class="gap-toggle">' +
    `<button id="rv-act" class="sel-open">${actLabel}</button>` +
    `<button id="rv-pass">${passLabel}</button>` +
    '</div>' +
    '<button id="rv-later" class="rv-later">Decide later</button>';
  const markReviewed = () => {
    try {
      const done = reviewedIds(currentRegion);
      done.add(p.id);
      localStorage.setItem(rkey('reviewed:', currentRegion), JSON.stringify([...done]));
    } catch (e) {}
  };
  const advance = () => { reviewIdx += 1; goReviewItem(); };
  // After a decision we STAY on the spot so the color change is visible
  // (dotted turns solid blue, the widen circle grows). Next moves on.
  const showResult = (txt, mapChanged) => {
    clearReviewHighlight(); // decided: it now looks like any other zone
    revealCard();
    $('#card-body').innerHTML =
      '<button class="card-close" id="rv-stop" aria-label="Stop checking">&times;</button>' +
      `<p class="card-kicker">Check ${reviewIdx + 1} of ${reviewList.length}</p>` +
      `<p class="card-main">&#10003; ${txt}</p>` +
      (mapChanged ? '<p class="card-sub">The change shows on the map.</p>' : '') +
      '<div class="gap-toggle"><button id="rv-next" class="sel-open">Next spot</button></div>';
    $('#rv-next').onclick = advance;
    $('#rv-stop').onclick = () => { clearReviewHighlight(); showHintCard(); };
  };
  $('#rv-act').onclick = () => {
    if (p.enforce === 'irrigated') {
      setEnforce(p.id, 'included', '', true);
      markReviewed();
      showResult('Added to the exclusion.', true);
      return;
    }
    widenFeature(p.id, true);
    // widenFeature can fail (bad geometry); only proceed if it worked
    if (p.enforce === 'widened') {
      markReviewed();
      showResult('Widened. Collars can hold it now.', true);
    } else goReviewItem();
  };
  $('#rv-pass').onclick = () => {
    markReviewed();
    showResult(passToast, false);
  };
  $('#rv-later').onclick = () => { reviewIdx += 1; goReviewItem(); };
  $('#rv-stop').onclick = () => { clearReviewHighlight(); showHintCard(); };
}


/* ---------------- Collar shape rules (mirror of 06 gis data/collar.py) ----------------
 * Cow room 40 m: a closing pass fills every dead-end pasture pocket narrower
 * than 80 m. Fence line 25 m: edges straightened to 25 m, no corner sharper
 * than 80 degrees on either side, at most 30 points per piece (long pieces are
 * cut across their width like fence panels). Runs on every rancher edit so
 * what you see is the shape a collar can hold. Keep in step with collar.py. */
const COLLAR = { close: 40, simplify: 25, minDeg: 80, chamfer: 40, maxPts: 30, laneHalf: 20 };

function _toLocal(coords, o) {
  const kx = 111320 * Math.cos(o[1] * Math.PI / 180), ky = 110540;
  return coords.map(c => [(c[0] - o[0]) * kx, (c[1] - o[1]) * ky]);
}
function _fromLocal(pts, o) {
  const kx = 111320 * Math.cos(o[1] * Math.PI / 180), ky = 110540;
  return pts.map(p => [Math.round((p[0] / kx + o[0]) * 1e6) / 1e6, Math.round((p[1] / ky + o[1]) * 1e6) / 1e6]);
}
function _ringArea(r) {
  let s = 0;
  for (let i = 0; i < r.length; i++) { const a = r[i], b = r[(i + 1) % r.length]; s += a[0] * b[1] - b[0] * a[1]; }
  return s / 2;
}
function _ccw(r) { return _ringArea(r) >= 0 ? r : r.slice().reverse(); }
function _closeRing(r) { return r.concat([r[0]]); }
function _simplifyRingM(ring, tol) {
  if (ring.length < 4) return ring;
  try {
    const s = turf.simplify(turf.polygon([_closeRing(ring)]), { tolerance: tol, highQuality: true });
    const out = s.geometry.coordinates[0].slice(0, -1);
    return out.length >= 3 ? out : ring;
  } catch (e) { return ring; }
}
function _fixCornersM(ring) {
  ring = _ccw(_simplifyRingM(ring, 3));
  for (let pass = 0; pass < 10; pass++) {
    if (ring.length < 3) break;
    const n = ring.length, out = [];
    let changed = false;
    for (let i = 0; i < n; i++) {
      const a = ring[(i - 1 + n) % n], b = ring[i], c = ring[(i + 1) % n];
      const v1 = [a[0] - b[0], a[1] - b[1]], v2 = [c[0] - b[0], c[1] - b[1]];
      const l1 = Math.hypot(v1[0], v1[1]), l2 = Math.hypot(v2[0], v2[1]);
      if (l1 < 1e-9 || l2 < 1e-9) { changed = true; continue; }
      const cos = Math.max(-1, Math.min(1, (v1[0] * v2[0] + v1[1] * v2[1]) / (l1 * l2)));
      const sharp = Math.acos(cos) * 180 / Math.PI;   // same either side of the line
      if (sharp >= COLLAR.minDeg) { out.push(b); continue; }
      const tt = Math.min(COLLAR.chamfer, 0.5 * l1, 0.5 * l2);
      if (tt < 1) { changed = true; continue; }        // micro-corner: drop it
      out.push([b[0] + v1[0] / l1 * tt, b[1] + v1[1] / l1 * tt]);
      out.push([b[0] + v2[0] / l2 * tt, b[1] + v2[1] / l2 * tt]);
      changed = true;
    }
    if (!out.length) break;
    const keep = [out[0]];
    for (const p of out.slice(1)) {
      const q = keep[keep.length - 1];
      if (Math.hypot(p[0] - q[0], p[1] - q[1]) > 0.5) keep.push(p);
    }
    ring = keep;
    if (!changed) break;
  }
  return ring;
}
// Cut across the width: enter perpendicular to one edge, leave as close to
// perpendicular as possible on the far side, so the seam corners stay wide.
function _cutLineM(ring) {
  const n = ring.length;
  if (n < 6) return null;
  let best = null;
  for (let i = 0; i < n; i++) {
    const A = ring[i], B = ring[(i + 1) % n];
    const ex = B[0] - A[0], ey = B[1] - A[1], L = Math.hypot(ex, ey);
    if (L < 10) continue;
    const P = [(A[0] + B[0]) / 2, (A[1] + B[1]) / 2];
    const nx = -ey / L, ny = ex / L;                 // inward normal (CCW)
    let hit = null;
    for (let j = 0; j < n; j++) {
      const gap = Math.min(((j - i) % n + n) % n, ((i - j) % n + n) % n);
      if (gap < 3) continue;
      const Aj = ring[j], Bj = ring[(j + 1) % n];
      const fx = Bj[0] - Aj[0], fy = Bj[1] - Aj[1];
      const den = fx * ny - fy * nx;
      if (Math.abs(den) < 1e-9) continue;
      const dx = Aj[0] - P[0], dy = Aj[1] - P[1];
      const s = (dx * fy - dy * fx) / den, u = (dx * ny - dy * nx) / den;
      if (s > 5 && u >= 0 && u <= 1 && (!hit || s < hit.s)) {
        const Lj = Math.hypot(fx, fy);
        const dev = Math.abs(90 - Math.acos(Math.min(1, Math.abs((nx * fx + ny * fy) / Lj))) * 180 / Math.PI);
        hit = { s, dev };
      }
    }
    if (!hit) continue;
    // prefer cuts that leave both seam corners within 10 deg of square (no
    // seam corner ever needs clipping); among those, the shortest
    const score = (hit.dev <= 10 ? 0 : 1e9) + hit.s * (1 + hit.dev / 30);
    if (!best || score < best.score) best = { score, A: P, B: [P[0] + nx * hit.s, P[1] + ny * hit.s] };
  }
  return best;
}
function _halfPlanes(A, B) {
  let vx = B[0] - A[0], vy = B[1] - A[1];
  const L = Math.hypot(vx, vy);
  if (L < 1e-6) return null;
  vx /= L; vy /= L;
  const nx = -vy, ny = vx, R = 20000;
  const a = [A[0] - vx * R, A[1] - vy * R], b = [B[0] + vx * R, B[1] + vy * R];
  const left = turf.polygon([[a, b, [b[0] + nx * R, b[1] + ny * R], [a[0] + nx * R, a[1] + ny * R], a]]);
  const right = turf.polygon([[a, b, [b[0] - nx * R, b[1] - ny * R], [a[0] - nx * R, a[1] - ny * R], a]]);
  return [left, right];
}
function _splitMaxM(ring, depth) {
  depth = depth || 0;
  if (ring.length <= COLLAR.maxPts) return [ring];
  if (depth > 14) {            // last resort: straighten harder until it fits
    let tol = COLLAR.simplify;
    while (ring.length > COLLAR.maxPts && tol < 400) { tol *= 1.5; ring = _simplifyRingM(ring, tol); }
    return [ring];
  }
  let cut = _cutLineM(ring);
  if (!cut) {
    const xs = ring.map(p => p[0]), ys = ring.map(p => p[1]);
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
    const wide = (Math.max(...xs) - Math.min(...xs)) >= (Math.max(...ys) - Math.min(...ys));
    cut = wide ? { A: [cx, cy - 1], B: [cx, cy + 1] } : { A: [cx - 1, cy], B: [cx + 1, cy] };
  }
  const planes = _halfPlanes(cut.A, cut.B);
  if (!planes) return [ring];
  const poly = turf.polygon([_closeRing(ring)]);
  const pieces = [];
  for (const hp of planes) {
    let x = null;
    try { x = turf.intersect(turf.featureCollection([poly, hp])); } catch (e) { x = null; }
    if (!x) continue;
    for (const p of turf.flatten(x).features) {
      const r = p.geometry.coordinates[0].slice(0, -1);
      if (r.length >= 3 && Math.abs(_ringArea(r)) > 25) pieces.push(r);
    }
  }
  if (pieces.length < 2) return [ring];
  // Seam rule: a corner clipped off one panel at the seam is handed to the
  // neighbouring panel, so no wedge of pasture ever opens between panels.
  const fixed = pieces.map(r => _fixCornersM(r));
  for (let i = 0; i < pieces.length; i++) {
    let wedge = null;
    try { wedge = turf.difference(turf.featureCollection([turf.polygon([_closeRing(pieces[i])]), turf.polygon([_closeRing(fixed[i])])])); } catch (e) { wedge = null; }
    if (!wedge || turf.area(wedge) < 1) continue;
    for (let j = 0; j < fixed.length; j++) {
      if (j === i) continue;
      try {
        const pj = turf.polygon([_closeRing(fixed[j])]);
        if (!turf.booleanIntersects(turf.buffer(pj, 0.5, { units: 'meters', steps: 1 }), wedge)) continue;
        const u = turf.union(turf.featureCollection([pj, wedge]));
        if (!u) continue;
        const parts = turf.flatten(u).features.map(f => f.geometry.coordinates[0].slice(0, -1));
        parts.sort((x, y) => Math.abs(_ringArea(y)) - Math.abs(_ringArea(x)));
        if (parts[0] && parts[0].length >= 3) fixed[j] = _ccw(parts[0]);
      } catch (e) { /* keep as is */ }
    }
  }
  const out = [];
  for (const r of fixed) for (const q of _splitMaxM(r, depth + 1)) out.push(q);
  return out;
}

// Feature (lon/lat polygon) -> array of collar-ready Features. The first
// keeps the original id; extra panels get "-2", "-3", ...
function collarizeFeature(f) {
  let g;
  try {
    g = turf.buffer(f, COLLAR.close, { units: 'meters', steps: 2 });   // cow room: fill pockets < 80 m
    g = g && turf.buffer(g, -COLLAR.close, { units: 'meters', steps: 2 });
  } catch (e) { g = null; }
  if (!g) return [f];
  const o = turf.centroid(f).geometry.coordinates;
  const rings = [];
  for (const p of turf.flatten(g).features) {
    let ring = _toLocal(p.geometry.coordinates[0].slice(0, -1), o);   // outer ring only: no holes
    ring = _ccw(_simplifyRingM(ring, COLLAR.simplify));
    if (Math.abs(_ringArea(ring)) < 400) continue;
    for (const r of _splitMaxM(_fixCornersM(ring))) rings.push(r);
  }
  if (!rings.length) return [f];
  return rings.map((r, i) => {
    const feat = {
      type: 'Feature',
      properties: Object.assign({}, f.properties, { id: i ? f.properties.id + '-' + (i + 1) : f.properties.id, pts: r.length }),
      geometry: { type: 'Polygon', coordinates: [_closeRing(_fromLocal(r, o))] }
    };
    feat.properties.acres = Math.round(turf.area(feat) / 4046.8564 * 10) / 10;
    return feat;
  });
}

// Road lanes are kept as they were unless you painted over the road: any
// lane ground the shaping ADDED (not the rancher) is opened again.
function _reopenLanes(piece, before) {
  const roads = (regionData[currentRegion].roads || { features: [] }).features;
  let out = piece;
  for (const rd of roads) {
    try {
      if (!turf.booleanIntersects(out, rd)) continue;
      const lane = turf.buffer(rd, COLLAR.laneHalf, { units: 'meters', steps: 2 });
      let added = turf.difference(turf.featureCollection([lane, before]));
      if (!added) continue;
      const cut = turf.difference(turf.featureCollection([out, added]));
      if (cut) out = Object.assign(cut, { properties: out.properties });
    } catch (e) { /* keep as is */ }
  }
  return out;
}

// A water gap is a hole in the fence. Two rules keep it real: it has to open
// onto the pasture (at least 30 m of fence line inside it, one gap width), and the
// fence that is left must still pass the corner rule, so a gap drawn at a
// slant does not leave the collar a sharp corner. Returns null when the shape
// touches no zone, else { geom, mouthM }.
const GAP_MOUTH_M = 30;   // the standard gap width: a gap opens at least this much fence
function shapeGapToFence(plugGeom) {
  const d = regionData[currentRegion];
  const plug = { type: 'Feature', properties: {}, geometry: plugGeom };
  const zones = d.exclusion.features.filter(f => !['irrigated', 'too_small'].includes(f.properties.enforce));
  const hits = zones.filter(f => { try { return turf.booleanIntersects(f, plug); } catch (e) { return false; } });
  if (!hits.length) return null;
  // the touching panels plus their neighbours, merged, so panel seams do not count as fence
  const ids = new Set(hits.map(f => f.properties.id));
  for (const f of zones) {
    if (ids.has(f.properties.id)) continue;
    if (hits.some(h => { try { return turf.booleanIntersects(f, h); } catch (e) { return false; } })) ids.add(f.properties.id);
  }
  let u = null;
  for (const f of zones) {
    if (!ids.has(f.properties.id)) continue;
    try { u = u ? turf.union(turf.featureCollection([u, f])) : f; } catch (e) {}
  }
  if (!u) return null;
  // mouth: fence line that falls inside the gap
  let mouthM = 0;
  try {
    const lines = turf.flatten(turf.polygonToLine(u)).features;
    for (const ln of lines) {
      let parts;
      try { parts = turf.lineSplit(ln, plug).features; } catch (e) { parts = []; }
      if (!parts.length) parts = [ln];
      for (const p of parts) {
        const len = turf.length(p, { units: 'kilometers' }) * 1000;
        if (len < 0.5) continue;
        const mid = turf.along(p, len / 2000, { units: 'kilometers' });
        if (turf.booleanPointInPolygon(mid, plug)) mouthM += len;
      }
    }
  } catch (e) { mouthM = 0; }
  if (mouthM < GAP_MOUTH_M) return { geom: plugGeom, mouthM };
  // corner rule on what is left of the fence around the gap
  let cut;
  try { cut = turf.difference(turf.featureCollection([u, plug])); } catch (e) { cut = null; }
  if (!cut) return { geom: plugGeom, mouthM };
  const o = turf.centroid(plug).geometry.coordinates;
  const fixedPolys = [];
  for (const p of turf.flatten(cut).features) {
    const ring = _fixCornersM(_toLocal(p.geometry.coordinates[0].slice(0, -1), o));
    if (ring.length < 3) continue;
    fixedPolys.push({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [_closeRing(_fromLocal(ring, o))] } });
  }
  let fixed = null;
  for (const p of fixedPolys) { try { fixed = fixed ? turf.union(turf.featureCollection([fixed, p])) : p; } catch (e) {} }
  if (!fixed) return { geom: plugGeom, mouthM };
  let out = plug;
  try {
    const near = turf.buffer(plug, COLLAR.chamfer + 5, { units: 'meters', steps: 2 });
    // corners the pass shaved off the fence join the gap; notch corners it filled leave the gap
    const shaved = turf.difference(turf.featureCollection([cut, fixed]));
    if (shaved) {
      for (const p of turf.flatten(shaved).features) {
        if (turf.area(p) < 150 || !turf.booleanIntersects(p, near)) continue;   // simplify drift, not a corner
        try { out = turf.union(turf.featureCollection([out, p])); } catch (e) {}
      }
    }
    const inside = turf.intersect(turf.featureCollection([out, u]));
    const outsideZones = turf.difference(turf.featureCollection([out, u]));
    let hole = inside ? turf.difference(turf.featureCollection([inside, fixed])) : null;
    let merged = null;
    for (const p of [outsideZones, hole]) { if (!p) continue; try { merged = merged ? turf.union(turf.featureCollection([merged, p])) : p; } catch (e) {} }
    if (merged) out = merged;
  } catch (e) { out = plug; }
  const polys = turf.flatten(out).features.filter(p => p.geometry.type === 'Polygon').sort((x, y) => turf.area(y) - turf.area(x));
  if (!polys.length) return { geom: plugGeom, mouthM };
  return { geom: { type: 'Polygon', coordinates: [polys[0].geometry.coordinates[0]] }, mouthM };
}
const GAP_MOUTH_MSG = 'A water gap has to open onto the pasture. Draw it across the fence line, with at least 30 m of fence inside it.';

// Replace one feature in the region's list with its collar-ready pieces.
// Returns { pieces, changed } where changed = the drawing moved noticeably.
function snapFeatureToCollar(fid, opts) {
  opts = opts || {};
  const d = regionData[currentRegion];
  const idx = d.exclusion.features.findIndex(x => x.properties.id === fid);
  if (idx < 0) return { pieces: [], changed: false };
  const before = d.exclusion.features[idx];
  const areaBefore = turf.area(before);
  let pieces = collarizeFeature(before);
  if (opts.keepLanes !== false) pieces = pieces.map(p => _reopenLanes(p, before));
  // narrow flag, same test as the pipeline: nothing left after a 12.5 m erosion
  for (const p of pieces) {
    const e = p.properties.enforce;
    if (e === 'ok' || e === 'narrow' || e === undefined) {
      let thin = false;
      try { thin = !turf.buffer(p, -12.5, { units: 'meters', steps: 2 }); } catch (err) { thin = false; }
      p.properties.enforce = thin ? 'narrow' : 'ok';
    }
  }
  const areaAfter = pieces.reduce((s, p) => s + turf.area(p), 0);
  const changed = Math.abs(areaAfter - areaBefore) > 0.08 * Math.max(areaBefore, 1) + 400;
  d.exclusion.features.splice(idx, 1, ...pieces);
  return { pieces, changed };
}

/* ---------------- Potential NRCS funding (private land only) ----------------
   Two NRCS practice codes a private landowner could be paid under, from the
   Montana payment schedule as read by Erica Paddock (NRCS Dillon) on 9 Sep 2026:
   528 Prescribed Grazing, high-production deferment, $49.25 an acre a year;
   472 Access Control, $0.15 a foot of fence a year. Paid until the creek
   recovers, 5 years at most; we show a 3 year contract. Nothing here is a
   promise. Public land (BLM, State, USFS, USFWS) never qualifies. */
const NRCS = { acreRate: 49.25, footRate: 0.15, years: 3 };
const PUBLIC_OWNERS = /^(BLM|State|USFS|USFWS|Forest|Fish|Tribal|NPS|BOR)/i;
function onPrivateLand(f) {
  const own = regionData[currentRegion] && regionData[currentRegion].ownership;
  if (!own || !f) return true;
  let pt;
  try { pt = turf.pointOnFeature(f); } catch (e) { return true; }
  for (const o of own.features) {
    if (!PUBLIC_OWNERS.test(o.properties.name || '')) continue;
    try { if (turf.booleanPointInPolygon(pt, o)) return false; } catch (e) {}
  }
  return true;
}
// feet of fence around a set of panels: shared seams count once
function fenceFeet(feats) {
  let merged = null;
  if (feats.length === 1) merged = feats[0];
  else { try { merged = turf.union(turf.featureCollection(feats)); } catch (e) { merged = null; } }
  const list = merged ? [merged] : feats;
  let m = 0;
  for (const f of list) { try { m += turf.length(turf.polygonToLine(f), { units: 'kilometers' }) * 1000; } catch (e) {} }
  return Math.round(m * 3.28084);
}
function nrcsEstimate(feats) {
  const ac = feats.reduce((s, f) => s + (f.properties.acres || 0), 0);
  const ft = fenceFeet(feats);
  const a528 = ac * NRCS.acreRate, a472 = ft * NRCS.footRate;
  return { ac, ft, a528, a472, perYear: a528 + a472, total: (a528 + a472) * NRCS.years };
}
function fmtMoney(n, step) { return '$' + (Math.round(n / step) * step).toLocaleString(); }
function nrcsLineText(feats) { return 'approx. ' + fmtMoney(nrcsEstimate(feats).perYear, 100) + ' / year'; }
function openNrcsSheet(fid) {
  const reach = reachOf(fid);
  if (!reach.length) return;
  const e = nrcsEstimate(reach);
  const miles = (e.ft / 5280).toFixed(1);
  $('#nrcs-body').innerHTML =
    `<p class="nrcs-lead">approx. ${fmtMoney(e.perYear, 100)} / year for up to ${NRCS.years} years</p>` +
    `<div class="nrcs-row"><span>Riparian exclusion</span><b>${Math.round(e.ac).toLocaleString()} acres</b></div>` +
    `<div class="nrcs-row"><span>Virtual fence line</span><b>${e.ft.toLocaleString()} ft (${miles} mi)</b></div>` +
    `<div class="nrcs-row"><span>528 Prescribed Grazing<small>Livestock deferment, high production &middot; $49.25 / acre</small></span><b>${fmtMoney(e.a528, 10)} / year</b></div>` +
    `<div class="nrcs-row"><span>472 Access Control<small>Temporary fence, paid by length &middot; $0.15 / ft</small></span><b>${fmtMoney(e.a472, 10)} / year</b></div>` +
    '<p class="sheet-sub nrcs-note">Paid each year until the creek recovers, likely 3 years maximum. ' +
    'In Montana this likely applies to private land only. ' +
    'Whether 528 can be used for both virtual fence and a riparian exclusion is being checked with the state office.</p>';
  openSheet($('#nrcs-sheet'));
  $('#nrcs-close').onclick = closeSheets;
}

/* ---------------- Deferred grazing payment ----------------
   A funder (TNC, Foundation for America's Public Lands) pays a fixed amount
   for keeping a reach established for the whole season. Offers ship in
   data/<region>/funding.geojson as points; each resolves to the zone under
   it, and applies to that zone's reach. Accepting happens in My areas. The
   payment ends the moment the reach stops being established: grazing days
   opened, un-marked, or the boundary changed. Money never changes the map. */
const PAY_KEY = (r) => rkey('deferPay:', r);
let payState = {};
function loadPayState(region) {
  if (payState[region]) return payState[region];
  let st = {};
  try { st = JSON.parse(localStorage.getItem(PAY_KEY(region))) || {}; } catch (e) { st = {}; }
  payState[region] = st;
  return st;
}
function savePayState(region) {
  try { localStorage.setItem(PAY_KEY(region), JSON.stringify(payState[region] || {})); } catch (e) {}
}
function fmtDate(iso, year) {
  const d = new Date(iso + (iso.length === 10 ? 'T12:00:00' : ''));
  return d.toLocaleDateString(undefined, year ? { month: 'short', day: 'numeric', year: 'numeric' } : { month: 'short', day: 'numeric' });
}
function fmtAmount(n) { return '$' + Math.round(n).toLocaleString(); }
// the zone under an offer's point (lifecycle zones only)
function offerZone(offer) {
  if (offer._zone !== undefined) return offer._zone;
  const zones = regionData[currentRegion].exclusion.features.filter(f =>
    ['ok', 'included', 'widened'].includes(f.properties.enforce || 'ok') && !f.properties.spring_guard);
  let hit = null;
  try { hit = zones.find(z => turf.booleanPointInPolygon(offer, z)) || null; } catch (e) { hit = null; }
  offer._zone = hit ? hit.properties.id : null;
  return offer._zone;
}
// every offer that applies to this zone's reach, newest season first
function offersForReach(fid) {
  const d = regionData[currentRegion];
  if (!d || !d.funding) return [];
  const ids = new Set(reachOf(fid).map(f => f.properties.id));
  return d.funding.features.filter(o => ids.has(offerZone(o)))
    .sort((x, y) => (y.properties.season || 0) - (x.properties.season || 0));
}
function paymentStatus(offer) {
  const p = offer.properties;
  if (p.status === 'paid') return 'paid';
  const st = loadPayState(currentRegion)[p.id];
  if (st && st.ended) return 'ended';
  if (st && st.accepted) return 'accepted';
  return 'offered';
}
// the one offer that can still be acted on this season
function currentOffer(fid) {
  return offersForReach(fid).find(o => ['offered', 'accepted'].includes(paymentStatus(o))) || null;
}
function acceptDeferredPayment(fid) {
  const offer = currentOffer(fid);
  if (!offer || paymentStatus(offer) !== 'offered') return;
  const st = loadPayState(currentRegion);
  st[offer.properties.id] = { accepted: new Date().toISOString() };
  savePayState(currentRegion);
  closeSheets();
  openAreasSheet();
  toast('Payment accepted. ' + fmtAmount(offer.properties.amount) + ' pays ' + fmtDate(offer.properties.season_end) + ' if the reach stays closed.');
}
// called wherever a reach stops being established; returns the ended offer or null
function endDeferredPayment(fid, reason) {
  const offer = currentOffer(fid);
  if (!offer || paymentStatus(offer) !== 'accepted') return null;
  const st = loadPayState(currentRegion);
  st[offer.properties.id] = Object.assign(st[offer.properties.id] || {}, { ended: new Date().toISOString(), reason });
  savePayState(currentRegion);
  return offer;
}
function payLineText(offer) {
  const p = offer.properties, amt = fmtAmount(p.amount);
  switch (paymentStatus(offer)) {
    case 'paid': return { main: `Deferred grazing payment: ${amt} paid ${fmtDate(p.paid_on, true)}`, sub: `From ${p.funder}, ${p.season} season` };
    case 'accepted': return { main: `Deferred grazing payment accepted: ${amt}`, sub: `From ${p.funder}. Pays ${fmtDate(p.season_end)} by direct deposit.` };
    case 'ended': { const st = loadPayState(currentRegion)[p.id]; return { main: 'Deferred grazing payment ended', sub: `${st.reason} ${fmtDate(st.ended)}. The ${amt} from ${p.funder} will not be paid.` }; }
    default: return { main: `Deferred grazing payment: ${amt} from ${p.funder}`, sub: `Keep cows out through ${fmtDate(p.season_end)}. Accept from My areas.` };
  }
}
function openDeferSheet(fid, mode) {
  const offers = offersForReach(fid);
  const offer = currentOffer(fid) || offers[0];
  if (!offer) return;
  const p = offer.properties, status = paymentStatus(offer);
  const reach = reachOf(fid);
  const zone = reach.find(x => x.properties.id === fid) || reach[0];
  const est = zone && zone.properties.established === '2026';
  const back = !$('#areas-sheet').hidden;
  const line = payLineText(offer);
  $('#defer-body').innerHTML =
    `<p class="nrcs-lead">${fmtAmount(p.amount)} from ${esc(p.funder)}</p>` +
    `<div class="nrcs-row"><span>Reach</span><b>${esc(zone ? zone.properties.name : 'Reach')} &middot; ${reachAcres(reach).toLocaleString()} acres</b></div>` +
    `<div class="nrcs-row"><span>Season</span><b>through ${fmtDate(p.season_end, true)}</b></div>` +
    `<div class="nrcs-row"><span>What counts<small>The reach stays marked established all season. No grazing days opened. The boundary is not shrunk.</small></span></div>` +
    `<div class="nrcs-row"><span>How it is checked<small>The collar records show the reach stayed closed.</small></span></div>` +
    `<div class="nrcs-row"><span>How it pays<small>Direct deposit within 30 days after the season ends.</small></span></div>` +
    (mode === 'accept' && status === 'offered'
      ? `<div class="nrcs-row"><span>Pays to</span><b>ranch checking &middot;&middot;&middot;4821</b></div>` +
        (est ? '' : '<p class="sheet-sub nrcs-note">Mark the reach established first.</p>')
      : `<p class="sheet-sub nrcs-note">${esc(line.main)}. ${esc(line.sub)}</p>`);
  const acc = $('#defer-accept');
  acc.hidden = !(mode === 'accept' && status === 'offered');
  acc.disabled = !est;
  acc.onclick = () => acceptDeferredPayment(fid);
  $('#defer-close').onclick = () => { closeSheets(); if (back) openSheet($('#areas-sheet')); };
  openSheet($('#defer-sheet'));
}

/* ---------------- Grazing days ----------------
   A zone that is established can be opened for a set number of days
   (the year's plan: rest / 5 days / 30 days once in 3 years). While open,
   every panel of the reach carries graze_on and the collar would treat it
   as pasture. Closes itself when the days are over. */
const GRAZE_DAYS = { '5': 5, '30': 30 };
function reachAcres(reach) { return Math.round(reach.reduce((s, f) => s + (f.properties.acres || 0), 0)); }
function grazeActive(p) { return !!p.graze_until && new Date(p.graze_until).getTime() > Date.now(); }
function grazeDaysLeft(p) { return Math.max(1, Math.ceil((new Date(p.graze_until).getTime() - Date.now()) / 86400000)); }
function fmtDay(iso) { return new Date(new Date(iso).getTime() - 60000).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }); }  // last day of the window
function grazeNextYear(p) {
  const log = p.graze_log || [];
  if (!log.length) return null;
  const last = Math.max(...log);
  return last + 3 > new Date().getFullYear() ? { last, next: last + 3 } : null;
}
// every zone panel touching this one, and the ones touching those: the reach
function reachOf(fid) {
  const feats = regionData[currentRegion].exclusion.features.filter(f =>
    !f.properties.spring_guard && !['too_small', 'irrigated'].includes(f.properties.enforce));
  const start = feats.find(f => f.properties.id === fid);
  if (!start) return [];
  const bb = new Map(feats.map(f => { try { return [f.properties.id, turf.bbox(f)]; } catch (e) { return [f.properties.id, null]; } }));
  const seen = new Set([fid]);
  const queue = [start];
  const out = [];
  while (queue.length) {
    const f = queue.shift();
    out.push(f);
    const b = bb.get(f.properties.id);
    if (!b) continue;
    for (const g of feats) {
      if (seen.has(g.properties.id)) continue;
      const c = bb.get(g.properties.id);
      if (!c || c[0] > b[2] + 1e-5 || c[2] < b[0] - 1e-5 || c[1] > b[3] + 1e-5 || c[3] < b[1] - 1e-5) continue;
      let touch = false;
      try { touch = turf.booleanIntersects(f, g); } catch (e) {}
      if (touch) { seen.add(g.properties.id); queue.push(g); }
    }
  }
  return out;
}
function allowGrazing(fid, days) {
  if (!days) return;
  const reach = reachOf(fid);
  if (!reach.length) return;
  // N days counting today: window ends at midnight after day N
  const until = new Date();
  until.setHours(0, 0, 0, 0);
  until.setDate(until.getDate() + days);
  const gid = 'gz-' + Date.now();
  const yr = new Date().getFullYear();
  const endedPay = endDeferredPayment(fid, 'Grazing opened');
  for (const f of reach) {
    const p = f.properties;
    p.graze_until = until.toISOString();
    p.graze_days = days;
    p.graze_id = gid;
    p.graze_on = true;
    if (days === 30) p.graze_log = Array.from(new Set([...(p.graze_log || []), yr]));
  }
  persistSeasonEdit(currentRegion);
  refreshGapSources();
  if (!$('#areas-sheet').hidden) openAreasSheet(); else showExclusionCard(reach.find(x => x.properties.id === fid).properties);
  toast('Grazing allowed \u00b7 ' + days + ' days.' + (endedPay ? ' The ' + fmtAmount(endedPay.properties.amount) + ' payment ended.' : ''));
}
// small chooser: 5 days this year, or 30 days one year in three
function openGrazeSheet(fid) {
  const f = regionData[currentRegion].exclusion.features.find(x => x.properties.id === fid);
  if (!f) return;
  const nx = grazeNextYear(f.properties);
  const b30 = $('#graze-30');
  b30.disabled = !!nx;
  b30.querySelector('small').textContent = nx ? `Grazed ${nx.last} \u00b7 next ${nx.next}` : 'Rest the other two years';
  const back = !$('#areas-sheet').hidden;
  const live = currentOffer(fid);
  const note = $('#graze-note');
  if (note) {
    const on = live && paymentStatus(live) === 'accepted';
    note.hidden = !on;
    if (on) note.textContent = 'Opening grazing ends the ' + fmtAmount(live.properties.amount) + ' deferred grazing payment from ' + live.properties.funder + '.';
  }
  const done = (days) => { closeSheets(); if (back) openSheet($('#areas-sheet')); allowGrazing(fid, days); };
  $('#graze-5').onclick = () => done(5);
  b30.onclick = () => { if (!nx) done(30); };
  $('#graze-cancel').onclick = () => { closeSheets(); if (back) openSheet($('#areas-sheet')); };
  openSheet($('#graze-sheet'));
}
function closeGrazing(fid, quiet) {
  const feats = regionData[currentRegion].exclusion.features;
  const f = feats.find(x => x.properties.id === fid);
  if (!f) return;
  const gid = f.properties.graze_id;
  for (const g of feats) {
    const p = g.properties;
    if (g === f || (gid && p.graze_id === gid)) { delete p.graze_until; delete p.graze_days; delete p.graze_id; delete p.graze_on; }
  }
  persistSeasonEdit(currentRegion);
  refreshGapSources();
  if (quiet) return;
  if (!$('#areas-sheet').hidden) openAreasSheet(); else showExclusionCard(f.properties);
  toast('Grazing closed.');
}
// on load: windows whose days are over close themselves
function expireGrazing(region) {
  const d = regionData[region];
  if (!d) return [];
  const msgs = [];
  const seen = new Set();
  let changed = false;
  for (const f of d.exclusion.features) {
    const p = f.properties;
    if (!p.graze_until || new Date(p.graze_until).getTime() > Date.now()) continue;
    if (!seen.has(p.graze_id)) {
      seen.add(p.graze_id);
      msgs.push('Grazing closed at ' + (p.name || 'this zone') + '. The ' + p.graze_days + ' days are over.');
    }
    delete p.graze_until; delete p.graze_days; delete p.graze_id; delete p.graze_on;
    changed = true;
  }
  if (changed) persistSeasonEdit(region);
  return msgs;
}

/* ---------------- Saved edits: an overlay on the shipped data ----------------
   Only what the rancher changed is saved, keyed by feature id, on top of the
   data the app ships. So a new data drop shows up everywhere they did not
   touch, and "back to original" always means the current shipped shape.
   (Before 9 Sep 2026 the whole layer was snapshotted, which froze every
   device on the data it first saw.) */
function editOverlay(region) {
  const d = regionData[region];
  const pristine = new Map(d.exclusionPristine.features.map(f => [f.properties.id, JSON.stringify(f)]));
  const changed = {};
  const seen = new Set();
  for (const f of d.exclusion.features) {
    const id = f.properties.id;
    seen.add(id);
    if (pristine.get(id) !== JSON.stringify(f)) changed[id] = f;
  }
  const removed = Array.from(pristine.keys()).filter(id => !seen.has(id));
  return { season: '2026', savedAt: Date.now(), changed, removed };
}
function applyEditOverlay(pristineFC, edit) {
  const removed = new Set(edit.removed || []);
  const changed = edit.changed || {};
  const used = new Set();
  const out = [];
  for (const f of pristineFC.features) {
    const id = f.properties.id;
    if (removed.has(id)) continue;
    if (changed[id]) { out.push(changed[id]); used.add(id); } else out.push(f);
  }
  for (const id of Object.keys(changed)) if (!used.has(id)) out.push(changed[id]);   // pieces the rancher made
  return { type: 'FeatureCollection', features: out };
}
// old whole-layer snapshots: keep only the features the rancher acted on
function migrateSnapshot(snapshot, pristineFC) {
  const ids = new Set(pristineFC.features.map(f => f.properties.id));
  const acted = (f) => {
    const p = f.properties || {};
    return ['included', 'widened'].includes(p.enforce) || !!p.established || !!p.graze_on || !!p._edited || !ids.has(p.id);
  };
  const changed = {};
  for (const f of snapshot.features) if (acted(f)) changed[f.properties.id] = f;
  return { season: snapshot.season || '2026', savedAt: snapshot.savedAt || Date.now(), changed, removed: [] };
}
// the shipped shape of a feature in the current data drop (null for pieces the rancher made)
function pristineFeature(region, fid) {
  const p = regionData[region].exclusionPristine.features.find(x => x.properties.id === fid);
  return p ? JSON.parse(JSON.stringify(p)) : null;
}
function persistSeasonEdit(region) {
  const edit = editOverlay(region);
  const any = Object.keys(edit.changed).length || edit.removed.length;
  try {
    if (any) localStorage.setItem(rkey('riparianEdit:', region), JSON.stringify(edit));
    else localStorage.removeItem(rkey('riparianEdit:', region));
    regionData[region].editSavedAt = any ? edit.savedAt : null;
  } catch (e) { /* storage unavailable — change is session-only */ }
  updateSeasonChip();
}

// Widen a too-small/narrow piece by 15 m on every side, guaranteeing the
// result is at least 30 m across everywhere — collar-enforceable. The
// original shape is kept on the feature so widening can be undone.
function widenFeature(fid, quiet) {
  const f = regionData[currentRegion].exclusion.features.find(x => x.properties.id === fid);
  if (!f) return;
  let grown;
  try { grown = turf.buffer(f, 15, { units: 'meters', steps: 8 }); }
  catch (e) { toast('Could not widen this piece.'); return; }
  // never widen across a road (Toby, 3 Sep: Jacobs Canyon Rd case)
  try {
    const roads = (regionData[currentRegion].roads || { features: [] }).features;
    for (const rd of roads) {
      if (!turf.booleanIntersects(grown, rd)) continue;
      const cut = turf.difference(turf.featureCollection([grown, turf.buffer(rd, 6, { units: 'meters' })]));
      if (cut) grown = cut;
    }
  } catch (e) { /* roads unavailable — widen as-is */ }
  f.properties._origGeom = f.geometry;
  f.properties._origEnforce = f.properties.enforce;
  f.geometry = grown.geometry;
  f.properties.enforce = 'widened';
  f.properties.acres = Math.round(turf.area(f) / 4046.8564 * 10) / 10;
  snapFeatureToCollar(fid);
  for (const p of regionData[currentRegion].exclusion.features) {
    if (p.properties.id === fid || p.properties.id.startsWith(fid + '-')) p.properties.enforce = 'widened';
  }
  persistSeasonEdit(currentRegion);
  refreshGapSources();
  if (quiet) return;
  showExclusionCard(f.properties);
  toast('Widened. Collars can hold this now.');
}

function unwidenFeature(fid) {
  const f = regionData[currentRegion].exclusion.features.find(x => x.properties.id === fid);
  if (!f || !f.properties._origGeom) return;
  const orig = pristineFeature(currentRegion, fid);
  if (orig) { f.geometry = orig.geometry; f.properties = orig.properties; }
  else {
    f.geometry = f.properties._origGeom;
    f.properties.enforce = f.properties._origEnforce || 'too_small';
    delete f.properties._origGeom;
    delete f.properties._origEnforce;
    f.properties.acres = Math.round(turf.area(f) / 4046.8564 * 10) / 10;
  }
  persistSeasonEdit(currentRegion);
  refreshGapSources();
  showExclusionCard(f.properties);
  toast('Back to the original size.');
}

function showGapCard(props) {
  revealCard();
  selectedGapId = String(props.id).startsWith('user-') ? props.id : null;
  refreshGapSources();
  const open = gapOpenState[currentRegion][props.id] !== false;
  $('#card-body').innerHTML =
    '<button class="card-close" aria-label="Close">&times;</button>' +
    '<p class="card-kicker">Water gap</p>' +
    `<p class="card-main">${esc(props.name || 'Water gap')}</p>` +
    `<p class="card-sub" id="gap-status">${open
      ? (props.shape === 'custom'
        ? 'Open. Cows can walk in here to drink. Your shape' + (props.acres ? ', ' + props.acres + ' acres.' : '.')
        : props.lane_ft
        ? 'Open. A ' + props.lane_ft + ' ft lane lets cows walk down to the water.'
        : 'Open. Cows can walk in here to drink. The gap is about 100 feet wide.')
      : 'Closed. Cows cannot reach the water here.'}</p>` +
    '<div class="gap-toggle">' +
    `<button id="gap-open-btn" class="${open ? 'sel-open' : ''}">Open</button>` +
    `<button id="gap-close-btn" class="${open ? '' : 'sel-closed'}">Closed</button>` +
    '</div>' +
    (String(props.id).startsWith('user-')
      ? '<div class="gap-toggle"><button id="gap-shape-btn">Adjust shape</button><button id="gap-rename-btn">Rename</button></div>' +
        '<button id="gap-del-btn" class="gap-remove">Remove this gap</button>'
      : '');
  $('.card-close').onclick = showHintCard;
  const shp = $('#gap-shape-btn');
  if (shp) shp.onclick = () => enterBoundaryEdit(props.id);
  $('#gap-open-btn').onclick = () => setGap(props, true);
  $('#gap-close-btn').onclick = () => setGap(props, false);
  const del = $('#gap-del-btn');
  if (del) del.onclick = () => removeUserGap(props);
  const rn = $('#gap-rename-btn');
  if (rn) rn.onclick = () => {
    $('#card-body').querySelector('.gap-toggle').outerHTML =
      '<div class="gap-toggle"><input id="gap-name-input" type="text" maxlength="40" ' +
      `value="${esc(props.name || '')}"><button id="gap-name-save" class="sel-open">Save</button></div>`;
    const inp = $('#gap-name-input');
    inp.focus(); inp.select();
    $('#gap-name-save').onclick = () => {
      const nm = inp.value.trim() || 'Water gap';
      const f = regionData[currentRegion].water_gaps.features.find(x => x.properties.id === props.id);
      if (f) f.properties.name = nm;
      props.name = nm;
      saveUserGaps(currentRegion);
      refreshGapSources();
      showGapCard(props);
      toast('Saved.');
    };
  };
}

function saveUserGaps(region) {
  try {
    localStorage.setItem(rkey('userGaps:', region), JSON.stringify({
      feats: regionData[region].water_gaps.features,
      state: gapOpenState[region]
    }));
  } catch (e) { /* private mode or storage full — gaps just won't persist */ }
}

function setGap(props, open) {
  gapOpenState[currentRegion][props.id] = open;
  refreshGapSources();
  saveUserGaps(currentRegion);
  showGapCard(props);
  toast(open ? 'Gap open. Cows can drink here.' : 'Gap closed. The line is sealed.');
}

/* ---------------- Rancher-placed water gaps ----------------
   UX (per field research): tap the + button, then tap anywhere near the blue
   fence line. The gap snaps to the nearest point on the exclusion boundary
   (48 px tolerance — glove-friendly). Tap again to move it. Done keeps it,
   Cancel throws it away. Fixed 30 m width; nothing small to drag. */

let placingGap = false;
let editSelectMode = false;
let selectedGapId = null;
let pendingGapCenter = null;
let userGapCounter = 0;

function exclusionRings() {
  const rings = [];
  for (const f of regionData[currentRegion].exclusion.features) {
    const g = f.geometry;
    const polys = g.type === 'MultiPolygon' ? g.coordinates : [g.coordinates];
    for (const poly of polys) for (const ring of poly) rings.push(ring);
  }
  return rings;
}

// Nearest point on the exclusion boundary to the tap, in screen pixels.
function snapToBoundary(pointPx, tolPx) {
  let best = null, bestD = tolPx;
  for (const ring of exclusionRings()) {
    let a = map.project(ring[0]);
    for (let i = 1; i < ring.length; i++) {
      const b = map.project(ring[i]);
      const abx = b.x - a.x, aby = b.y - a.y;
      const len2 = abx * abx + aby * aby;
      let t = len2 ? ((pointPx.x - a.x) * abx + (pointPx.y - a.y) * aby) / len2 : 0;
      t = Math.max(0, Math.min(1, t));
      const px = a.x + t * abx, py = a.y + t * aby;
      const d = Math.hypot(pointPx.x - px, pointPx.y - py);
      if (d < bestD) { bestD = d; best = { x: px, y: py }; }
      a = b;
    }
  }
  return best ? map.unproject([best.x, best.y]) : null;
}

// A water gap is a lane TO water (Toby-approved 3 Sep pm): 30 m wide, from
// the fence line to the nearest mapped water line, stopping at the channel.
// If water is farther than ~155 m (500 ft) or unmapped, fall back to the
// classic 30 m square notch.
// Square-cornered 30 m wide rectangle from the fence point to the water end.
function laneRect(center, to) {
  const A = turf.point(center);
  const B = turf.point(to);
  const brg = turf.bearing(A, B);
  const km = 0.015; // 15 m half-width
  const c1 = turf.destination(A, km, brg - 90).geometry.coordinates;
  const c2 = turf.destination(A, km, brg + 90).geometry.coordinates;
  const c3 = turf.destination(B, km, brg + 90).geometry.coordinates;
  const c4 = turf.destination(B, km, brg - 90).geometry.coordinates;
  return { type: 'Polygon', coordinates: [[c1, c2, c3, c4, c1]] };
}

// Best guess for where the lane should end: nearest mapped water line. The
// guess can be wrong (flowlines drift from the visible channel), so the far
// end is a draggable handle the rancher pulls to the real water.
function guessWaterTo(center) {
  const water = (regionData[currentRegion].water || { features: [] }).features;
  let best = null, bestKm = 0.155;
  const from = turf.point(center);
  for (const w of water) {
    try {
      const np = turf.nearestPointOnLine(w, from, { units: 'kilometers' });
      if (np.properties.dist < bestKm) { bestKm = np.properties.dist; best = np; }
    } catch (e) {}
  }
  if (!best || bestKm < 0.01) return null;
  return best.geometry.coordinates;
}

function buildGapPlugGeometry(center, to) {
  if (to === undefined) to = guessWaterTo(center);
  if (!to) {
    return { geom: squareAround(center[0], center[1], GAP_HALF_M), laneFt: null, to: null };
  }
  return {
    geom: laneRect(center, to),
    laneFt: Math.round(turf.distance(turf.point(center), turf.point(to), { units: 'kilometers' }) * 3280.84),
    to
  };
}

function pendingFeature() {
  return regionData[currentRegion].water_gaps.features
    .find(f => f.properties.id === 'user-pending');
}

function showPlacementCard() {
  revealCard();
  const has = !!pendingGapCenter;
  const f = has && pendingFeature();
  const lane = f && f.properties.lane_ft;
  $('#card-body').innerHTML =
    '<p class="card-kicker">New water gap</p>' +
    `<p class="card-main">${has
      ? (lane ? 'A ' + lane + ' ft lane down to the water.' : 'A 100 ft opening in the line.')
      : 'Tap the fence line where cows should walk in.'}</p>` +
    (has ? '<p class="card-sub">Drag the drop to move it. If the lane stops short, pull the white handle to the water.</p>' : '') +
    '<div class="gap-toggle">' +
    (has ? '<button id="gap-done-btn" class="sel-open">Place gap</button>' : '') +
    '<button id="gap-cancel-btn">Cancel</button>' +
    '</div>';
  if (has) $('#gap-done-btn').onclick = finishGapPlacement;
  $('#gap-cancel-btn').onclick = cancelGapPlacement;
}

function enterGapPlacement() {
  if (placingGap || editMode) return;
  placingGap = true;
  pendingGapCenter = null;
  map.touchZoomRotate.disableRotation();
  if (map.getZoom() < 14.5) map.easeTo({ zoom: 15, essential: true });
  showPlacementCard();
}

function upsertPendingGap(center) {
  pendingGapCenter = center;
  const feats = regionData[currentRegion].water_gaps.features;
  const prev = pendingFeature();
  const keepTo = prev && prev.properties.lane_custom ? prev.properties.lane_to : undefined;
  const plugInfo = buildGapPlugGeometry(center, keepTo);
  let f = pendingFeature();
  if (!f) {
    f = {
      type: 'Feature',
      properties: { id: 'user-pending', name: 'My water gap', width_m: 30, open: true, source: 'placed by you' },
      geometry: { type: 'Point', coordinates: center }
    };
    feats.push(f);
    gapOpenState[currentRegion]['user-pending'] = true;
  } else {
    f.geometry.coordinates = center;
  }
  f.properties.lane_ft = plugInfo.laneFt;
  f.properties.lane_to = plugInfo.to || null;
  let plug = feats.find(x => x.properties.id === 'user-pending-plug');
  if (!plug) {
    plug = { type: 'Feature', properties: { id: 'user-pending-plug', name: 'My water gap', width_m: 30, open: true, source: 'placed by you' }, geometry: plugInfo.geom };
    feats.push(plug);
  } else {
    plug.geometry = plugInfo.geom;
  }
  refreshGapSources();
}

function handlePlacementTap(e) {
  const snapped = snapToBoundary(e.point, 48);
  if (!snapped) {
    if (!pendingGapCenter) toast('Tap right on the blue line.');
    return;
  }
  upsertPendingGap([snapped.lng, snapped.lat]);
  showPlacementCard();
}

// One-time seed when entering placement: put the preview on the fence line
// nearest the screen center, then leave it alone. Move it by dragging the
// drop or tapping another spot on the line (Toby, 3 Sep: the map should pan
// freely; the gap must never move on its own).
// Gaps saved before lanes existed are point-only squares; upgrade them to
// the lane shape once water data is available.
function migrateLegacyGaps() {
  const d = regionData[currentRegion];
  if (!d || !d.water) return;
  const feats = d.water_gaps.features;
  let changed = false;
  for (const f of feats.filter(x => x.geometry.type === 'Point' && String(x.properties.id).startsWith('user-'))) {
    if (feats.some(x => x.properties.id === f.properties.id + '-plug')) continue;
    const info = buildGapPlugGeometry(f.geometry.coordinates);
    f.properties.lane_ft = info.laneFt;
    feats.push({ type: 'Feature', properties: { id: f.properties.id + '-plug', name: f.properties.name, width_m: 30, open: true, source: 'placed by you' }, geometry: info.geom });
    changed = true;
  }
  if (changed) { saveUserGaps(currentRegion); refreshGapSources(); }
}

function finishGapPlacement() {
  const f = pendingFeature();
  if (f) {
    userGapCounter += 1;
    const newId = 'user-' + Date.now();
    f.properties.id = newId;
    f.properties.name = 'My water gap ' + userGapCounter;
    const plug = regionData[currentRegion].water_gaps.features.find(x => x.properties.id === 'user-pending-plug');
    if (plug) { plug.properties.id = newId + '-plug'; plug.properties.name = f.properties.name; }
    gapOpenState[currentRegion][newId] = true;
    delete gapOpenState[currentRegion]['user-pending'];
  }
  exitGapPlacement();
  refreshGapSources();
  saveUserGaps(currentRegion);
  if (f) { showGapCard(f.properties); toast('Water gap saved.'); }
}

function cancelGapPlacement() {
  const feats = regionData[currentRegion].water_gaps.features;
  for (const pid of ['user-pending', 'user-pending-plug']) {
    const i = feats.findIndex(x => x.properties.id === pid);
    if (i >= 0) feats.splice(i, 1);
  }
  delete gapOpenState[currentRegion]['user-pending'];
  exitGapPlacement();
  refreshGapSources();
  showHintCard();
}

function exitGapPlacement() {
  placingGap = false;
  pendingGapCenter = null;
  map.touchZoomRotate.enableRotation();
}

/* Drag-to-move: press a droplet and drag — the gap slides along, snapping to
   the exclusion boundary (standard marker-drag; no modifier keys). */
let draggingGapId = null;

function wireGapDragging() {
  const start = (e) => {
    if (editMode) return;
    const f = e.features && e.features[0];
    if (!f || !String(f.properties.id).startsWith('user-')) return;
    if (placingGap && f.properties.id !== 'user-pending') return;
    e.preventDefault();
    draggingGapId = f.properties.id;
    dragStartSnapshot = JSON.stringify(regionData[currentRegion].water_gaps.features);
    map.dragPan.disable();
    map.getCanvas().style.cursor = 'grabbing';
  };
  const move = (e) => {
    if (!draggingGapId) return;
    const snapped = snapToBoundary(e.point, 120) || e.lngLat;
    const feat = regionData[currentRegion].water_gaps.features.find(
      x => x.properties.id === draggingGapId);
    if (feat && feat.properties.shape === 'custom') {
      const from = feat.geometry.coordinates;
      const dx = snapped.lng - from[0], dy = snapped.lat - from[1];
      feat.geometry.coordinates = [snapped.lng, snapped.lat];
      const plug = regionData[currentRegion].water_gaps.features.find(
        x => x.properties.id === draggingGapId + '-plug');
      if (plug) plug.geometry.coordinates = plug.geometry.coordinates.map(ring => ring.map(c => [c[0] + dx, c[1] + dy]));
      refreshGapSources();
    } else if (feat) {
      feat.geometry.coordinates = [snapped.lng, snapped.lat];
      const keepTo = feat.properties.lane_custom ? feat.properties.lane_to : undefined;
      const plugInfo = buildGapPlugGeometry([snapped.lng, snapped.lat], keepTo);
      feat.properties.lane_ft = plugInfo.laneFt;
      feat.properties.lane_to = plugInfo.to || null;
      const plug = regionData[currentRegion].water_gaps.features.find(
        x => x.properties.id === draggingGapId + '-plug');
      if (plug) plug.geometry = plugInfo.geom;
      refreshGapSources();
    }
  };
  const end = () => {
    if (!draggingGapId) return;
    const gid = draggingGapId;
    draggingGapId = null;
    map.dragPan.enable();
    map.getCanvas().style.cursor = '';
    const d = regionData[currentRegion];
    const feat = d.water_gaps.features.find(x => x.properties.id === gid);
    const plug = d.water_gaps.features.find(x => x.properties.id === gid + '-plug');
    if (feat && plug && feat.properties.shape === 'custom') {
      const fence = shapeGapToFence(plug.geometry);
      if (fence && fence.mouthM < GAP_MOUTH_M) {
        // an island of access inside the zone is not a gap: put it back
        if (dragStartSnapshot) d.water_gaps.features = JSON.parse(dragStartSnapshot);
        refreshGapSources();
        toast(GAP_MOUTH_MSG, 5000);
        return;
      }
      if (fence) { plug.geometry = fence.geom; refreshGapSources(); }
    }
    saveUserGaps(currentRegion);
    toast('Water gap moved.');
  };
  // far-end handle drag: aim and stretch the lane to the real water
  let draggingToeId = null;
  const toeStart = (e) => {
    if (editMode) return;
    const f = e.features && e.features[0];
    if (!f) return;
    e.preventDefault();
    draggingToeId = f.properties.id;
    map.dragPan.disable();
    map.getCanvas().style.cursor = 'grabbing';
  };
  const toeMove = (e) => {
    if (!draggingToeId) return;
    const feat = regionData[currentRegion].water_gaps.features.find(
      x => x.properties.id === draggingToeId);
    if (!feat) return;
    const to = [e.lngLat.lng, e.lngLat.lat];
    feat.properties.lane_to = to;
    feat.properties.lane_custom = true;
    feat.properties.lane_ft = Math.round(turf.distance(
      turf.point(feat.geometry.coordinates), turf.point(to), { units: 'kilometers' }) * 3280.84);
    const plug = regionData[currentRegion].water_gaps.features.find(
      x => x.properties.id === draggingToeId + '-plug');
    if (plug) plug.geometry = laneRect(feat.geometry.coordinates, to);
    refreshGapSources();
  };
  const toeEnd = () => {
    if (!draggingToeId) return;
    const wasPending = draggingToeId === 'user-pending';
    draggingToeId = null;
    map.dragPan.enable();
    map.getCanvas().style.cursor = '';
    if (!wasPending) saveUserGaps(currentRegion);
    toast('Lane adjusted.');
  };
  map.on('mousedown', 'gap-toe-handle', toeStart);
  map.on('touchstart', 'gap-toe-handle', toeStart);
  map.on('mousemove', toeMove);
  map.on('touchmove', toeMove);
  map.on('mouseup', toeEnd);
  map.on('touchend', toeEnd);

  map.on('mousedown', 'gap-icons', start);
  map.on('touchstart', 'gap-icons', start);
  map.on('mousemove', move);
  map.on('touchmove', move);
  map.on('mouseup', end);
  map.on('touchend', end);
  map.on('mouseenter', 'gap-icons', () => { map.getCanvas().style.cursor = 'grab'; });
  map.on('mouseleave', 'gap-icons', () => { if (!draggingGapId) map.getCanvas().style.cursor = ''; });
}

/* ---------------- Boundary editing: highlighter & eraser ----------------
   Per UX research (2 Sep 2026): ranchers reshape the machine-suggested zone
   by PAINTING area in (green brush) or scribbling it out (orange eraser) —
   the medical-segmentation-correction pattern. No vertices, ever. One finger
   paints; pinch zooms (zoom = precision). Undo per stroke; Save stores the
   result as this season's riparian area on the device. */

const BRUSH_RADIUS_PX = 28; // 56 px diameter — gloved-thumb floor
let editMode = null;        // null | 'add' | 'erase'
let strokePts = [];
let strokeActive = false;
let editUndoStack = [];
let editEntrySnapshot = null;
let editTouchedIds = new Set();
let editGapId = null;        // set while the brush edits a water gap's shape
let dragStartSnapshot = null; // water gaps as they were when a drag began

function metersPerPixel() {
  const c = map.getCenter();
  const a = map.unproject([0, 300]);
  const b2 = map.unproject([1, 300]);
  return turf.distance([a.lng, a.lat], [b2.lng, b2.lat], { units: 'kilometers' }) * 1000 || 1;
}

function updateBrushLabel() {
  const el = $('#eb-brush-label');
  if (!el) return;
  const m = Math.round(BRUSH_RADIUS_PX * 2 * metersPerPixel());
  el.innerHTML = 'Brush &asymp; ' + m + ' m on the ground &middot; pinch to zoom for a finer brush';
}

function cleanedParts(feat, minSqm) {
  // drop slivers smaller than ~a GPS error circle
  const flat = turf.flatten(feat);
  const keep = flat.features.filter(p => turf.area(p) >= minSqm);
  if (!keep.length) return null;
  if (keep.length === 1) { keep[0].properties = feat.properties; return keep[0]; }
  return {
    type: 'Feature', properties: feat.properties,
    geometry: { type: 'MultiPolygon', coordinates: keep.map(p => p.geometry.coordinates) }
  };
}

function applyStroke() {
  const pts = strokePts;
  strokePts = [];
  map.getSource('brush-stroke').setData({ type: 'FeatureCollection', features: [] });
  if (!pts.length) return;
  const rM = BRUSH_RADIUS_PX * metersPerPixel();
  let swath;
  try {
    swath = pts.length < 2
      ? turf.circle([pts[0].lng, pts[0].lat], rM / 1000, { steps: 16, units: 'kilometers' })
      : turf.buffer(turf.lineString(pts.map(p => [p.lng, p.lat])), rM, { units: 'meters', steps: 8 });
  } catch (e) { return; }

  const d = regionData[currentRegion];
  if (editGapId) {
    // painting a water gap's shape: grow = more opening, shrink = close some up
    editUndoStack.push(JSON.stringify(d.water_gaps.features));
    if (editUndoStack.length > 20) editUndoStack.shift();
    let plug = d.water_gaps.features.find(x => x.properties.id === editGapId + '-plug');
    if (!plug) {
      const seal = buildGapCollections(currentRegion).seals.features.find(x => x.properties.id === editGapId);
      if (!seal) return;
      plug = { type: 'Feature', properties: { id: editGapId + '-plug', name: seal.properties.name }, geometry: seal.geometry };
      d.water_gaps.features.push(plug);
    }
    try {
      const cur = { type: 'Feature', properties: {}, geometry: plug.geometry };
      const out = editMode === 'add'
        ? turf.union(turf.featureCollection([cur, swath]))
        : turf.difference(turf.featureCollection([cur, swath]));
      if (out) {
        const big = turf.flatten(out).features.sort((x, y) => turf.area(y) - turf.area(x))[0];
        if (big && turf.area(big) > 50) plug.geometry = big.geometry;
      }
    } catch (e) { /* keep the shape as it was */ }
    refreshGapSources();
    return;
  }
  editUndoStack.push(JSON.stringify(d.exclusion.features));
  if (editUndoStack.length > 20) editUndoStack.shift();

  const feats = d.exclusion.features;
  const hit = feats.filter(f => { try { return turf.booleanIntersects(f, swath); } catch (e) { return false; } });

  for (const f of hit) editTouchedIds.add(f.properties.id);
  if (editMode === 'add') {
    if (!hit.length) {
      const nid = 'edit-' + Date.now();
      editTouchedIds.add(nid);
      feats.push({
        type: 'Feature',
        properties: { id: nid, kind: 'exclusion', name: 'Added by you', acres: null, editable: true, source: 'rancher edit (brush)' },
        geometry: swath.geometry
      });
    } else {
      let merged = swath;
      for (const f of hit) { try { merged = turf.union(turf.featureCollection([merged, f])); } catch (e) {} }
      merged.properties = hit[0].properties;
      const keepRest = feats.filter(f => !hit.includes(f));
      keepRest.push(merged);
      d.exclusion.features = keepRest;
    }
  } else { // erase
    const next = [];
    for (const f of feats) {
      if (!hit.includes(f)) { next.push(f); continue; }
      let diff = null;
      try { diff = turf.difference(turf.featureCollection([f, swath])); } catch (e) { next.push(f); continue; }
      if (diff) {
        diff.properties = f.properties;
        const cleaned = cleanedParts(diff, 50);
        if (cleaned) next.push(cleaned);
      }
    }
    d.exclusion.features = next;
  }
  refreshGapSources();
}

// Count every corner of a feature, every ring, closing corner included (as the
// recipe export counts them).
function cornerCount(f) {
  const g = f.geometry;
  const polys = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
  return polys.reduce((n, p) => n + p.reduce((m, r) => m + r.length, 0), 0);
}
// Straighten a feature until it has at most max corners, starting at 1 m and
// growing 25 % a step. Holes are kept. Returns true if the shape changed.
function capCorners(f, max) {
  if (cornerCount(f) <= max) return false;
  let tolM = 1;
  while (tolM < 300) {
    let s = null;
    try { s = turf.simplify(f, { tolerance: tolM / 111320, highQuality: true }); } catch (e) { s = null; }
    if (s && cornerCount(s) <= max) { f.geometry = s.geometry; return true; }
    tolM *= 1.25;
  }
  return false;
}

function setEditMode(mode) {
  editMode = mode;
  $('#eb-add').classList.toggle('sel', mode === 'add');
  $('#eb-erase').classList.toggle('sel', mode === 'erase');
  map.setPaintProperty('brush-stroke-line', 'line-color', mode === 'add' ? '#5aa9e8' : '#e8e4da');
}

function enterBoundaryEdit(gapId) {
  if (editMode) return;
  editGapId = (typeof gapId === 'string') ? gapId : null;
  if (map.getZoom() < 13.5) map.easeTo({ zoom: 14, essential: true });
  const d = regionData[currentRegion];
  editEntrySnapshot = JSON.stringify(editGapId ? d.water_gaps.features : d.exclusion.features);
  editUndoStack = [];
  editTouchedIds = new Set();
  map.dragPan.disable();
  $('#edit-bar').hidden = false;
  $('#bottom-row').style.display = 'none';
  $('#eb-add').textContent = editGapId ? 'Grow gap' : 'Grow exclusion';
  $('#eb-erase').textContent = editGapId ? 'Shrink gap' : 'Shrink exclusion';
  if (editGapId) selectedGapId = editGapId;
  setEditMode('add');
  updateBrushLabel();
  map.on('zoom', updateBrushLabel);
  toast('Drag one finger to paint. Pinch to zoom.');
}

function exitBoundaryEdit() {
  editMode = null;
  strokeActive = false;
  strokePts = [];
  map.getSource('brush-stroke').setData({ type: 'FeatureCollection', features: [] });
  map.dragPan.enable();
  map.off('zoom', updateBrushLabel);
  $('#edit-bar').hidden = true;
  $('#bottom-row').style.display = '';
  const gid = editGapId;
  editGapId = null;
  if (gid) {
    const pt = buildGapCollections(currentRegion).points.features.find(x => x.properties.id === gid);
    if (pt) { showGapCard(pt.properties); return; }
  }
  showHintCard();
}

function wireBoundaryEditing() {
  $('#eb-add').onclick = () => setEditMode('add');
  $('#eb-erase').onclick = () => setEditMode('erase');
  $('#eb-undo').onclick = () => {
    const prev = editUndoStack.pop();
    if (!prev) { toast('Nothing to undo.'); return; }
    if (editGapId) regionData[currentRegion].water_gaps.features = JSON.parse(prev);
    else regionData[currentRegion].exclusion.features = JSON.parse(prev);
    refreshGapSources();
  };
  $('#eb-reset').onclick = () => {
    const d = regionData[currentRegion];
    if (editGapId) {
      editUndoStack.push(JSON.stringify(d.water_gaps.features));
      d.water_gaps.features = JSON.parse(editEntrySnapshot);
      refreshGapSources();
      toast('Back to the shape you started with.');
      return;
    }
    editUndoStack.push(JSON.stringify(d.exclusion.features));
    d.exclusion.features = JSON.parse(JSON.stringify(d.exclusionPristine.features));
    refreshGapSources();
    toast('Back to the suggested boundary.');
  };
  $('#eb-cancel').onclick = () => {
    if (editGapId) regionData[currentRegion].water_gaps.features = JSON.parse(editEntrySnapshot);
    else regionData[currentRegion].exclusion.features = JSON.parse(editEntrySnapshot);
    refreshGapSources();
    exitBoundaryEdit();
  };
  $('#eb-save').onclick = () => {
    const d = regionData[currentRegion];
    if (editGapId) {
      // the gap snaps to the same collar rules as a zone; one polygon only
      const gid = editGapId;
      const plug = d.water_gaps.features.find(x => x.properties.id === gid + '-plug');
      const pt = d.water_gaps.features.find(x => x.properties.id === gid);
      if (plug) {
        const before = turf.area(plug);
        const pieces = collarizeFeature({ type: 'Feature', properties: { id: gid + '-plug' }, geometry: plug.geometry });
        const big = pieces.sort((x, y) => turf.area(y) - turf.area(x))[0];
        const fence = big ? shapeGapToFence(big.geometry) : null;
        if (fence && fence.mouthM < GAP_MOUTH_M) { toast(GAP_MOUTH_MSG, 5000); return; }   // keep editing
        if (fence) plug.geometry = fence.geom; else if (big) plug.geometry = big.geometry;
        const ac = Math.round(turf.area(plug) / 4046.8564 * 10) / 10;
        if (pt) {
          pt.properties.shape = 'custom';
          pt.properties.acres = ac;
          delete pt.properties.lane_ft; delete pt.properties.lane_to; delete pt.properties.lane_custom;
          // keep the drop inside the shape
          try { if (!turf.booleanPointInPolygon(pt, plug)) pt.geometry.coordinates = turf.pointOnFeature(plug).geometry.coordinates; } catch (e) {}
        }
        saveUserGaps(currentRegion);
        refreshGapSources();
        exitBoundaryEdit();
        const moved = Math.abs(turf.area(plug) - before) > 0.08 * Math.max(before, 1) + 200;
        toast(ac > 5 ? 'Saved. That is more pasture than a gap: ' + ac + ' acres.'
          : (moved ? 'Saved. Your shape was adjusted to collar rules.' : 'Water gap saved.'));
      } else exitBoundaryEdit();
      return;
    }
    // every zone you touched snaps to the collar shape rules (pad, straight
    // edges, no sharp corners, 30 points max). New panels inherit "touched".
    // Recipe regions (maxCorners set) skip the collar rules: they fill pockets
    // and drop holes, which undid shrinks and pulled the wide recipe pieces off
    // their neighbours. There the painted shape is kept, holes and all, and is
    // only straightened if it has more than maxCorners corners (Toby, 24 Nov 2026).
    let adjusted = 0;
    const maxCorners = REGIONS[currentRegion] && REGIONS[currentRegion].maxCorners;
    if (maxCorners) {
      for (const fid of Array.from(editTouchedIds)) {
        const f = d.exclusion.features.find(x => x.properties.id === fid);
        if (!f) continue;
        if (capCorners(f, maxCorners)) adjusted += 1;
        f.properties.acres = Math.round(turf.area(f) / 4046.8564 * 10) / 10;
        if (!f.properties.enforce) f.properties.enforce = 'ok';
      }
    }
    for (const fid of maxCorners ? [] : Array.from(editTouchedIds)) {
      const f = d.exclusion.features.find(x => x.properties.id === fid);
      if (!f || f.properties.enforce === 'irrigated' || f.properties.enforce === 'too_small') continue;
      const res = snapFeatureToCollar(fid);
      for (const p of res.pieces) editTouchedIds.add(p.properties.id);
      if (res.changed) adjusted += 1;
    }
    // lifecycle: touched zones become "edited"; an established zone that
    // changed loses its established mark (approval must match the shape)
    let changedEstablished = false;
    let closedGrazing = false;
    for (const f of d.exclusion.features) {
      if (!editTouchedIds.has(f.properties.id)) continue;
      if (f.properties.graze_on) { closeGrazing(f.properties.id, true); closedGrazing = true; }
      f.properties._edited = true;
      if (f.properties.established === '2026') {
        endDeferredPayment(f.properties.id, 'Boundary changed');
        for (const r of reachOf(f.properties.id)) delete r.properties.established;   // approval is per reach
        changedEstablished = true;
      }
    }
    persistSeasonEdit(currentRegion);
    refreshGapSources();
    exitBoundaryEdit();
    const zone = lastZoneId && d.exclusion.features.find(x => x.properties.id === lastZoneId);
    if (zone) showExclusionCard(zone.properties);
    toast(changedEstablished
      ? (closedGrazing ? 'This zone changed. Grazing closed. Mark it established again when it looks right.'
                       : 'This zone changed. Mark it established again when it looks right.')
      : (adjusted ? 'Saved. Your shape was adjusted to collar rules.' : 'Changes saved.'));
  };

  // One finger paints. TWO fingers move the map (so wide riparian areas can
  // be edited screen by screen without leaving edit mode). On desktop, hold
  // Shift and drag to move the map.
  let panMid = null;
  const midOf = (pts) => ({ x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 });
  const clearStroke = () => {
    strokeActive = false; strokePts = [];
    map.getSource('brush-stroke').setData({ type: 'FeatureCollection', features: [] });
  };
  const begin = (e) => {
    if (!editMode) return;
    if (e.originalEvent && e.originalEvent.shiftKey) { clearStroke(); return; } // desktop pan
    if (e.points && e.points.length > 1) { clearStroke(); panMid = midOf(e.points); return; }
    e.preventDefault && e.preventDefault();
    strokeActive = true;
    strokePts = [e.lngLat];
  };
  const moveStroke = (e) => {
    if (!editMode) return;
    if (e.originalEvent && e.originalEvent.shiftKey && e.originalEvent.buttons) {
      clearStroke();
      map.panBy([-e.originalEvent.movementX, -e.originalEvent.movementY], { duration: 0 });
      return;
    }
    if (e.points && e.points.length > 1) {
      clearStroke();
      const mid = midOf(e.points);
      if (panMid) map.panBy([panMid.x - mid.x, panMid.y - mid.y], { duration: 0 });
      panMid = mid;
      return;
    }
    if (!strokeActive) return;
    strokePts.push(e.lngLat);
    if (strokePts.length > 1) {
      map.getSource('brush-stroke').setData(turf.lineString(strokePts.map(p => [p.lng, p.lat])));
    }
  };
  const endStroke = (e) => {
    panMid = null;
    if (!editMode || !strokeActive) return;
    strokeActive = false;
    applyStroke();
  };
  map.on('mousedown', begin);
  map.on('mousemove', moveStroke);
  map.on('mouseup', endStroke);
  map.on('touchstart', begin);
  map.on('touchmove', moveStroke);
  map.on('touchend', endStroke);
}

function removeUserGap(props) {
  const feats = regionData[currentRegion].water_gaps.features;
  for (const pid of [props.id, props.id + '-plug']) {
    const i = feats.findIndex(x => x.properties.id === pid);
    if (i >= 0) feats.splice(i, 1);
  }
  delete gapOpenState[currentRegion][props.id];
  refreshGapSources();
  saveUserGaps(currentRegion);
  showHintCard();
  toast('Water gap removed.');
}

/* ---------------- Sheets, nav, region switching ---------------- */

let scrimEl = null;
function closeSheets() {
  $('#layer-sheet').hidden = true;
  $('#region-menu').hidden = true;
  $('#areas-sheet').hidden = true;
  $('#info-sheet').hidden = true;
  const gs = $('#graze-sheet'); if (gs) gs.hidden = true;
  const ns = $('#nrcs-sheet'); if (ns) ns.hidden = true;
  const ds = $('#defer-sheet'); if (ds) ds.hidden = true;
  if (scrimEl) { scrimEl.remove(); scrimEl = null; }
  if (!editMode) $('#bottom-row').style.display = '';
}
function openSheet(el) {
  closeSheets();
  scrimEl = document.createElement('div');
  scrimEl.id = 'scrim';
  scrimEl.onclick = closeSheets;
  document.body.appendChild(scrimEl);
  // one bottom surface at a time: the card and the water-gap button step
  // aside while a sheet is up, and come back when it closes
  $('#bottom-row').style.display = 'none';
  el.hidden = false;
}

const LAYER_GROUPS = {
  exclusion: ['exclusion-fill', 'exclusion-line', 'exclusion-line-narrow', 'exclusion-line-toosmall', 'exclusion-line-established', 'exclusion-graze-line'],
  water_gaps: ['gap-fill', 'gap-line-open', 'gap-line-closed', 'gap-icons', 'gap-name-label'],
  allotments: ['allotments-line', 'allotments-label'],
  pastures: ['pastures-line', 'pastures-label'],
  ownership: ['ownership-fill', 'ownership-source-label'],
  springs: ['springs-dot', 'springs-source-label']
};

function wireUI() {
  $('#btn-layers').onclick = () => openSheet($('#layer-sheet'));
  $('#btn-info').onclick = () => openSheet($('#info-sheet'));
  $('#region-pill').onclick = () => openSheet($('#region-menu'));
  $('#btn-home').onclick = () => flyToRegion(currentRegion);
  $('#btn-locate').onclick = () => {
    if (!window.isSecureContext) {
      toast('The blue dot needs a secure web link (https). It will work on the field test link.');
      return;
    }
    try { geolocate.trigger(); }
    catch (e) { toast('Your location is not available on this device.'); }
  };
  $('#fab-add').onclick = () => {
    if (placingGap) { cancelGapPlacement(); return; }
    enterGapPlacement();
  };

  document.querySelectorAll('#layer-sheet input[data-layer]').forEach(cb => {
    cb.onchange = () => {
      const vis = cb.checked ? 'visible' : 'none';
      for (const id of LAYER_GROUPS[cb.dataset.layer]) {
        map.setLayoutProperty(id, 'visibility', vis);
      }
    };
  });

  document.querySelectorAll('#region-menu .menu-item').forEach(btn => {
    btn.onclick = () => { closeSheets(); switchRegion(btn.dataset.region); };
  });

  document.querySelectorAll('.nav-item').forEach(btn => {
    btn.onclick = () => {
      document.querySelectorAll('.nav-item').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      if (btn.dataset.tab === 'areas') openAreasSheet();
      else closeSheets();
    };
  });

  // first-visit walkthrough (3 short steps)
  wireIntro();
}

const INTRO_STEPS = [
  { title: 'On public land, take advantage of the AUMs you paid for',
    body: 'It is common for permittees to max out a riparian zone after just a few days and be moved off an allotment a month before their permit called for it, while high quality upland forage goes to waste. Collars hold cows off the creek so the herd spreads out and you stay the days you are authorized.' },
  { title: 'On private land, NRCS may pay for the exclusion',
    body: 'For a 300 acre riparian exclusion with 10 miles of edge, two NRCS codes could add up to about $22,700 a year, or about $68,000 over a 3 year contract. Code 528 pays $49.25 an acre to rest the ground. Code 472 pays 15 cents a foot of fence (usually polywire), and a collar line may count. Payments run until the creek recovers, 5 years at most.' },
  { title: 'Approve exclusions and add water gaps',
    body: 'The blue areas are proposals, not final lines. You know this land better than any satellite.<br>&bull; Tap a blue area to fix its shape, then mark it established for the season.<br>&bull; Tap the Water gap button to add a spot where cows walk in to drink.<br>&bull; Tap Check spots to see places where the data disagrees with itself. We may have those wrong.' }
];
let introIdx = 0;

function wireIntro() {
  let seen = false;
  try { seen = localStorage.getItem('introSeen') === '1'; } catch (e) {}
  if (seen) return;
  const show = () => {
    const st = INTRO_STEPS[introIdx];
    $('#intro-step-label').textContent = (introIdx + 1) + ' of ' + INTRO_STEPS.length;
    $('#intro-title').textContent = st.title;
    $('#intro-body').innerHTML = st.body;
    $('#intro-next').textContent = introIdx === INTRO_STEPS.length - 1 ? 'Got it' : 'Next';
  };
  const done = () => {
    $('#intro').hidden = true;
    try { localStorage.setItem('introSeen', '1'); } catch (e) {}
  };
  $('#intro').hidden = false;
  show();
  $('#intro-next').onclick = () => {
    introIdx += 1;
    if (introIdx >= INTRO_STEPS.length) done(); else show();
  };
  $('#intro-skip').onclick = done;
}

function openAreasSheet(section) {
  const list = $('#areas-list');
  const d = regionData[currentRegion];
  const feats = d ? d.exclusion.features : [];
  const mine = feats.filter(f =>
    f.properties.established === '2026' ||
    f.properties.enforce === 'included' ||
    f.properties.enforce === 'widened');
  const myGaps = (d ? d.water_gaps.features : []).filter(f =>
    String(f.properties.id).startsWith('user-') && f.properties.id !== 'user-pending');

  // established reaches: one row each, with this year's plan
  const seen = new Set();
  const reachRows = [];
  for (const f of mine) {
    const p = f.properties;
    if (p.established !== '2026' || seen.has(p.id)) continue;
    const reach = reachOf(p.id);
    for (const r of reach) seen.add(r.properties.id);
    const on = p.graze_on && grazeActive(p);
    const status = on ? ` &middot; Grazing allowed &middot; ${grazeDaysLeft(p)} day${grazeDaysLeft(p) === 1 ? '' : 's'} left` : '';
    const nrcs = onPrivateLand(f) ? ` &middot; NRCS ${nrcsLineText(reach)}` : '';
    const offer = currentOffer(p.id);
    const pst = offer ? paymentStatus(offer) : null;
    const pay = pst === 'accepted' ? ` &middot; Payment accepted &middot; ${fmtAmount(offer.properties.amount)} pays ${fmtDate(offer.properties.season_end)}`
      : pst === 'offered' ? ` &middot; ${fmtAmount(offer.properties.amount)} offered by ${esc(offer.properties.funder)}` : '';
    const action = (on
      ? `<button class="area-act" data-close="${esc(p.id)}">Close grazing</button>`
      : `<button class="area-act" data-graze="${esc(p.id)}">Graze</button>`) +
      (pst === 'offered' ? `<button class="area-act pay" data-pay="${esc(p.id)}">Payment</button>` : '');
    reachRows.push(`<div class="area-row-wrap"><button class="area-row" data-fid="${esc(p.id)}">` +
      `<span>${esc(p.name || 'Area')}<small>${reachAcres(reach).toLocaleString()} acres${status}${nrcs}${pay}</small></span></button>${action}</div>`);
  }
  const extraRows = mine.filter(f => f.properties.established !== '2026').map(f => {
    const p = f.properties;
    const what = p.enforce === 'widened' ? 'Widened spot' : 'Added by you';
    const ac = p.acres != null ? Math.round(p.acres).toLocaleString() + (Math.round(p.acres) === 1 ? ' acre' : ' acres') : '';
    return `<button class="area-row" data-fid="${esc(p.id)}">` +
      `<span>${esc(p.name || 'Area')}<small>${ac}</small></span><span class="area-badge">${what}</span></button>`;
  });
  const zoneRows = (reachRows.length || extraRows.length) ? reachRows.join('') + extraRows.join('')
    : '<p class="areas-empty">None yet. Tap a blue area, then "Mark established for 2026."</p>';

  const gapRows = myGaps.length ? myGaps.map(f => {
    const p = f.properties;
    const closed = gapOpenState[currentRegion] && gapOpenState[currentRegion][p.id] === false;
    const sub = closed ? 'Closed. Cows cannot drink here.' : 'Open. Cows can drink here.';
    return `<button class="area-row" data-gid="${esc(p.id)}">` +
      `<span>${esc(p.name || 'Water gap')}<small>${sub}</small></span>` +
      `<span class="area-badge gap">Water gap${closed ? ' &middot; closed' : ''}</span></button>`;
  }).join('')
    : '<p class="areas-empty">None yet. Tap the Water gap button, then tap the fence line.</p>';

  let toCheck = 0;
  try { toCheck = buildReviewList(currentRegion).length; } catch (e) {}
  const checkRow = toCheck
    ? `<button class="area-row" id="areas-check-row"><span>&#9888; Check suggested spots<small>Places the data is not sure about</small></span><span class="area-badge">${toCheck}</span></button>`
    : '';
  // payments: every accepted, ended, or paid offer in this region
  const payRows = [];
  for (const o of (d && d.funding ? d.funding.features : [])) {
    const zid = offerZone(o);
    if (!zid) continue;
    const st = paymentStatus(o), p = o.properties;
    if (st === 'offered') continue;
    const line = st === 'paid' ? `Paid ${fmtDate(p.paid_on, true)} &middot; direct deposit &middot;&middot;&middot;4821`
      : st === 'accepted' ? `Pending &middot; pays ${fmtDate(p.season_end, true)} if the reach stays closed`
      : `Ended ${fmtDate(loadPayState(currentRegion)[p.id].ended)} &middot; ${esc(loadPayState(currentRegion)[p.id].reason.toLowerCase())}`;
    payRows.push(`<button class="area-row" data-fid="${esc(zid)}"><span>${esc(p.funder)} &middot; ${fmtAmount(p.amount)}<small>${line}</small></span>` +
      `<span class="area-badge${st === 'paid' ? ' paid' : ''}">${st === 'paid' ? 'Paid' : st === 'accepted' ? 'Pending' : 'Ended'}</span></button>`);
  }
  list.innerHTML = checkRow +
    `<h3 class="area-section-h" id="sec-approved">Established 2026 (${reachRows.length + extraRows.length})</h3>` + zoneRows +
    `<h3 class="area-section-h" id="sec-gaps">Water gaps (${myGaps.length})</h3>` + gapRows +
    (payRows.length ? `<h3 class="area-section-h" id="sec-pay">Payments (${payRows.length})</h3>` + payRows.join('') : '');

  list.querySelectorAll('.area-row[data-fid]').forEach(btn => {
    btn.onclick = () => {
      const f = feats.find(x => x.properties.id === btn.dataset.fid);
      closeSheets();
      document.querySelectorAll('.nav-item').forEach(b => b.classList.toggle('active', b.dataset.tab === 'map'));
      if (!f) return;
      try {
        const bb = turf.bbox(f);
        map.fitBounds([[bb[0], bb[1]], [bb[2], bb[3]]], { padding: 90, maxZoom: 16.5, duration: 800 });
      } catch (e) {}
      showExclusionCard(f.properties);
    };
  });
  list.querySelectorAll('.area-act[data-graze]').forEach(btn => { btn.onclick = () => openGrazeSheet(btn.dataset.graze); });
  list.querySelectorAll('.area-act[data-close]').forEach(btn => { btn.onclick = () => closeGrazing(btn.dataset.close); });
  list.querySelectorAll('.area-act[data-pay]').forEach(btn => { btn.onclick = () => openDeferSheet(btn.dataset.pay, 'accept'); });
  list.querySelectorAll('.area-row[data-gid]').forEach(btn => {
    btn.onclick = () => {
      const f = myGaps.find(x => x.properties.id === btn.dataset.gid);
      closeSheets();
      document.querySelectorAll('.nav-item').forEach(b => b.classList.toggle('active', b.dataset.tab === 'map'));
      if (!f) return;
      try {
        map.easeTo({ center: f.geometry.coordinates, zoom: 16, duration: 800 });
      } catch (e) {}
      showGapCard(f.properties);
    };
  });

  const cr = $('#areas-check-row');
  if (cr) cr.onclick = () => {
    closeSheets();
    document.querySelectorAll('.nav-item').forEach(b => b.classList.toggle('active', b.dataset.tab === 'map'));
    startReview();
  };

  openSheet($('#areas-sheet'));
  if (section) {
    const h = $(section === 'gaps' ? '#sec-gaps' : '#sec-approved');
    if (h) h.scrollIntoView({ block: 'start' });
  }
}

// Camera for a region: fit the paddock (or exclusion) bounds from the data
// itself, so the view lands on the demo area no matter what data drops in.
function regionBounds(region) {
  const d = regionData[region];
  if (!d) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, any = false;
  const eat = (coords) => {
    if (typeof coords[0] === 'number') {
      any = true;
      if (coords[0] < minX) minX = coords[0];
      if (coords[0] > maxX) maxX = coords[0];
      if (coords[1] < minY) minY = coords[1];
      if (coords[1] > maxY) maxY = coords[1];
    } else coords.forEach(eat);
  };
  for (const layer of ['paddock', 'exclusion']) {
    for (const f of d[layer].features) eat(f.geometry.coordinates);
    if (any) break;
  }
  return any ? [[minX, minY], [maxX, maxY]] : null;
}

function flyToRegion(region) {
  const b = regionBounds(region);
  if (b) {
    map.fitBounds(b, { padding: 60, maxZoom: 14, essential: true });
  } else {
    const r = REGIONS[region];
    map.flyTo({ center: r.center, zoom: r.zoom, essential: true });
  }
}

async function switchRegion(region) {
  if (!REGIONS[region]) return;
  currentRegion = region;
  $('#region-name').textContent = REGIONS[region].label;
  document.querySelectorAll('#region-menu .menu-item').forEach(b =>
    b.classList.toggle('current', b.dataset.region === region));
  await loadRegion(region);
  refreshRegionSources();
  showHintCard();
  updateSeasonChip();
  migrateLegacyGaps();
  const det = REGIONS[region].detail;
  map.flyTo({ center: det.center, zoom: det.zoom, essential: true });
}

/* ---------------- Map clicks ---------------- */

function wireMapClicks() {
  map.on('click', (e) => {
    if (editMode) return;
    if (placingGap) { handlePlacementTap(e); return; }
    const gapHits = map.queryRenderedFeatures(e.point, { layers: ['gap-icons', 'gap-fill'] });
    if (gapHits.length) { showGapCard(gapHits[0].properties); return; }
    const spHits = map.queryRenderedFeatures(e.point, { layers: ['springs-dot'] });
    if (spHits.length) { showSpringCard(spHits[0].properties); return; }
    const exHits = map.queryRenderedFeatures(e.point, { layers: ['exclusion-fill'] });
    if (exHits.length) {
      if (editSelectMode) { editSelectMode = false; enterBoundaryEdit(); return; }
      showExclusionCard(exHits[0].properties);
      return;
    }
    editSelectMode = false;
  });
  for (const id of ['gap-icons', 'gap-fill', 'exclusion-fill']) {
    map.on('mouseenter', id, () => { map.getCanvas().style.cursor = 'pointer'; });
    map.on('mouseleave', id, () => { map.getCanvas().style.cursor = ''; });
  }
}

/* ---------------- Boot ---------------- */

async function boot() {
  if (window.__bundleProtocol && !window.__bundleProtocolOn) {
    // demo file: photos and fonts come from inside the page
    maplibregl.addProtocol('bundle', window.__bundleProtocol);
    window.__bundleProtocolOn = true;
  }
  if (window.__DEMO) {
    // one-window demo (chat artifact): one region, framed on the window
    currentRegion = window.__DEMO.region;
    for (const k of Object.keys(REGIONS)) if (k !== currentRegion) delete REGIONS[k];
    REGIONS[currentRegion].center = window.__DEMO.center;
    REGIONS[currentRegion].zoom = window.__DEMO.zoom;
    delete REGIONS[currentRegion].bounds;                 // no fit-to-whole-region: stay on the window
    REGIONS[currentRegion].detail = { center: window.__DEMO.center, zoom: window.__DEMO.zoom };
    const pill = $('#region-pill'); if (pill) pill.style.display = 'none';
  }
  const r = REGIONS[currentRegion];
  // demo bundle mode: aerial photos (USDA NAIP, public domain) and fonts are
  // served from the imported file through the "bundle://" protocol
  const bundleStyle = window.__BUNDLE ? {
    version: 8,
    glyphs: 'bundle://glyphs/{fontstack}/{range}.pbf',
    sources: { naip: { type: 'raster', tiles: ['bundle://tiles/{z}/{x}/{y}'], tileSize: 256, minzoom: 11, maxzoom: window.__DEMO ? 18 : 17, attribution: 'USDA NAIP via USGS' } },
    layers: [{ id: 'bg', type: 'background', paint: { 'background-color': '#8a8368' } }, { id: 'naip', type: 'raster', source: 'naip' }]
  } : null;
  map = new maplibregl.Map({
    container: 'map',
    style: bundleStyle || BASEMAP_STYLE,
    center: r.center,
    zoom: r.zoom,
    attributionControl: { compact: true }
  });

  geolocate = new maplibregl.GeolocateControl({
    positionOptions: { enableHighAccuracy: true },
    trackUserLocation: true,
    showUserHeading: true
  });
  map.addControl(geolocate, 'bottom-right'); // container hidden via CSS; custom button triggers it
  // Scale bar in feet/miles (Adrienne's ask, 2 Sep prototype test).
  map.addControl(new maplibregl.ScaleControl({ maxWidth: 120, unit: 'imperial' }), 'bottom-left');
  geolocate.on('trackuserlocationstart', () => $('#btn-locate').classList.add('on'));
  geolocate.on('trackuserlocationend', () => $('#btn-locate').classList.remove('on'));
  geolocate.on('error', () => toast('Could not find your spot. Check that this page is allowed to use your location.'));

  // Load both regions up front (small files; also warms the offline cache).
  // the starting region must be loaded before setup; the others load on switch
  const dataReady = loadRegion(currentRegion);
  if (window.__DEMO) {
    // keep the demo near its window, but leave room so a wide desktop view
    // at the opening zoom still fits inside the limit
    const b = window.__DEMO.bounds;
    map.setMaxBounds([[b[0] - 0.06, b[1] - 0.04], [b[2] + 0.06, b[3] + 0.04]]);
    map.setMinZoom(13);
  }

  // Run setup when the style is ready. Uses both the 'load' event and a poll:
  // in a throttled/background tab the 'load' event can stall even though the
  // style has finished loading.
  let setupDone = false;
  const setup = async () => {
    if (setupDone) return;
    setupDone = true;
    const dOpen = makeDropletImage('#2979ff');
    const dClosed = makeDropletImage('#9e9e9e');
    map.addImage('drop-open', dOpen.img, { pixelRatio: dOpen.ratio });
    map.addImage('drop-closed', dClosed.img, { pixelRatio: dClosed.ratio });
    await dataReady;
    addSourcesAndLayers();
    wireMapClicks();
    wireGapDragging();
    wireBoundaryEditing();
    // Open zoomed in on a real riparian corridor so the first thing anyone
    // sees is a blue exclusion hugging a real creek (Toby, 3 Sep pm).
    const det = REGIONS[currentRegion].detail;
    map.jumpTo({ center: det.center, zoom: det.zoom });
    if (usedStubData) {
      console.warn('Some layers are using stub-data/ placeholders (real data/ files not found yet).');
    }
    // Start with the attribution collapsed to its small "i" button.
    const attrib = document.querySelector('.maplibregl-ctrl-attrib');
    if (attrib) attrib.classList.remove('maplibregl-compact-show');
    // data is loaded now — the hint card can show the review count,
    // and the season chip can reflect saved edits
    showHintCard();
    updateSeasonChip();
    migrateLegacyGaps();
  };
  map.once('load', setup);
  const readyPoll = setInterval(() => {
    if (setupDone) { clearInterval(readyPoll); return; }
    if (map.isStyleLoaded()) { clearInterval(readyPoll); setup(); }
  }, 300);

  // Keep the canvas matched to the screen (rotation, browser chrome changes).
  window.addEventListener('resize', () => map.resize());
  window.__map = map; // debug handle

  wireUI();
  showHintCard();
  document.querySelector('#region-menu .menu-item[data-region="' + currentRegion + '"]').classList.add('current');
  $('#region-name').textContent = REGIONS[currentRegion].label;

  if (!window.__BUNDLE && 'serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('sw.js').catch(err =>
      console.warn('Service worker registration failed:', err));
  }
}

/* ---------------- Password gate ----------------
   Keeps the prototype off random screens: one shared link, one simple
   password, remembered on the device. Checked as a SHA-256 hash. This is a
   screen door, not a vault: fine for a prototype, not security. */
const PASS_HASH = 'a0c66b770df7bd4e52d0982e2896e907ea096117b2d4854ccbd43b4a90425713';

async function sha256Hex(s) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
}

async function passOk(p) {
  return !!p && (await sha256Hex(p.trim().toLowerCase())) === PASS_HASH;
}

async function gateOk() {
  if (location.hostname === 'localhost' || location.hostname === '127.0.0.1') return true;
  let saved = null;
  try { saved = localStorage.getItem('accessPass'); } catch (e) {}
  return passOk(saved);
}

function showLockScreen() {
  document.body.innerHTML =
    '<div style="position:fixed;inset:0;background:#14150f;color:#f2f3ee;display:flex;align-items:center;justify-content:center;padding:24px;font-family:-apple-system,sans-serif">' +
    '<div style="max-width:340px;text-align:center">' +
    '<p style="font-size:40px;margin:0">&#128274;</p>' +
    '<h2 style="margin:10px 0 8px">Private prototype</h2>' +
    '<p style="color:#b9bdb0;font-size:15px;line-height:1.5">Type the password you were given.</p>' +
    '<input id="lock-key" type="password" placeholder="password" autocapitalize="none" autocorrect="off" ' +
    'style="width:100%;min-height:48px;border-radius:12px;border:1px solid rgba(255,255,255,.3);background:rgba(255,255,255,.08);color:#f2f3ee;font-size:16px;padding:0 14px;margin:14px 0 10px;text-align:center">' +
    '<button id="lock-go" style="width:100%;min-height:52px;border:none;border-radius:12px;background:#2979ff;color:#fff;font-size:16px;font-weight:700">Open the map</button>' +
    '</div></div>';
  const tryOpen = async () => {
    const k = document.getElementById('lock-key').value;
    if (await passOk(k)) {
      try { localStorage.setItem('accessPass', k.trim().toLowerCase()); } catch (e) {}
      location.reload();
    } else {
      document.getElementById('lock-key').style.borderColor = '#e53935';
    }
  };
  document.getElementById('lock-go').onclick = tryOpen;
  document.getElementById('lock-key').addEventListener('keydown', e => { if (e.key === 'Enter') tryOpen(); });
  document.getElementById('lock-key').focus();
}

gateOk().then(ok => { if (ok) boot(); else showLockScreen(); });

