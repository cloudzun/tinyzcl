#!/usr/bin/env node
/**
 * Fetch real OSM bus routes, stops, roads, buildings, parks, waterways, and landmarks
 * for the Zhongchun Road corridor (Shenbei Rd 566 -> Qibao Xindu Experimental Middle School).
 *
 * Output: data/corridor-osm.json
 * Attribution: © OpenStreetMap contributors (ODbL 1.0)
 */
import fs from 'node:fs';
import path from 'node:path';

const ORIGIN = { lat: 31.0745, lon: 121.3790 };
const CLIP_BBOX = { south: 31.048, west: 121.362, north: 31.124, east: 121.408 };
const CORRIDOR_BBOX_STR = '31.053,121.366,31.120,121.404';
const TIANYUAN_BBOX_STR = '31.089,121.403,31.102,121.412';

const ROUTE_SPECS = [
  { id: 'mh21-south', relId: 17966396, lineName: '闵行21路', direction: 'south', role: 'primary' },
  { id: 'mh21-north', relId: 17966395, lineName: '闵行21路', direction: 'north', role: 'primary' },
  { id: 'mh21b-south', relId: 17966384, lineName: '闵行21路B线', direction: 'south', role: 'primary' },
  { id: 'mh21b-north', relId: 17966385, lineName: '闵行21路B线', direction: 'north', role: 'primary' },
  { id: '747-south', relId: 18178130, lineName: '747路', direction: 'south', role: 'primary' },
  { id: '747-north', relId: 18178129, lineName: '747路', direction: 'north', role: 'primary' },
  { id: '708-south', relId: 17452976, lineName: '708路', direction: 'south', role: 'background' },
  { id: '708-north', relId: 17453772, lineName: '708路', direction: 'north', role: 'background' },
  { id: 'xzg2-south', relId: 16170875, lineName: '莘庄工业区2路', direction: 'south', role: 'background' },
  { id: 'xzg2-north', relId: 16170872, lineName: '莘庄工业区2路', direction: 'north', role: 'background' },
  { id: 'mh17-south', relId: 17968573, lineName: '闵行17路', direction: 'south', role: 'background' },
  { id: 'mh17-north', relId: 17968572, lineName: '闵行17路', direction: 'north', role: 'background' },
  { id: 'mhdz2-south', relId: 18339684, lineName: '闵行DZ2线', direction: 'south', role: 'background' },
  { id: 'mhdz2-north', relId: 18339683, lineName: '闵行DZ2线', direction: 'north', role: 'background' },
  { id: 'mh6-south', relId: 17973621, lineName: '闵行6路', direction: 'south', role: 'background' },
  { id: 'mh6-north', relId: 17973623, lineName: '闵行6路', direction: 'north', role: 'background' },
  { id: 'mh9-south', relId: 17973644, lineName: '闵行9路', direction: 'south', role: 'background' },
  { id: 'mh9-north', relId: 17973652, lineName: '闵行9路', direction: 'north', role: 'background' },
  { id: 'mh2-south', relId: 17977250, lineName: '闵行2路', direction: 'south', role: 'background' },
  { id: 'mh2-north', relId: 17977251, lineName: '闵行2路', direction: 'north', role: 'background' },
  { id: 'mh4-south', relId: 17975517, lineName: '闵行4路', direction: 'south', role: 'background' },
  { id: 'mh4-north', relId: 17975518, lineName: '闵行4路', direction: 'north', role: 'background' },
  { id: 'xzg1-south', relId: 16170892, lineName: '莘庄工业区1路', direction: 'south', role: 'background' },
  { id: 'xzg1-north', relId: 16170894, lineName: '莘庄工业区1路', direction: 'north', role: 'background' },
  // Humin Rd & Xinzhuang South Square focused bus routes
  { id: 'hq4-south', relId: 16319382, lineName: '虹桥枢纽4路', direction: 'south', role: 'background' },
  { id: 'hq4-north', relId: 16319383, lineName: '虹桥枢纽4路', direction: 'north', role: 'background' },
  { id: 'xumin-south', relId: 16685907, lineName: '徐闵线', direction: 'south', role: 'background' },
  { id: 'xumin-north', relId: 16685908, lineName: '徐闵线', direction: 'north', role: 'background' },
  { id: '143-south', relId: 18147856, lineName: '143路', direction: 'south', role: 'background' },
  { id: '143-north', relId: 18147857, lineName: '143路', direction: 'north', role: 'background' },
  { id: 'mh30-south', relId: 17729549, lineName: '闵行30路', direction: 'south', role: 'background' },
  { id: 'mh30-north', relId: 17729547, lineName: '闵行30路', direction: 'north', role: 'background' },
  { id: '725-south', relId: 18193549, lineName: '725路', direction: 'south', role: 'background' },
  { id: '725-north', relId: 18193548, lineName: '725路', direction: 'north', role: 'background' },
  { id: 'mh41-south', relId: 17726502, lineName: '闵行41路', direction: 'south', role: 'background' },
  { id: 'mh41-north', relId: 17726503, lineName: '闵行41路', direction: 'north', role: 'background' },
];

const RAIL_ROUTE_SPECS = [
  { id: 'm1-south', relId: 199200, lineName: '1号线', kind: 'metro-1', direction: 'south' },
  { id: 'm1-north', relId: 6800210, lineName: '1号线', kind: 'metro-1', direction: 'north' },
  { id: 'm5-south', relId: 9170632, lineName: '5号线', kind: 'metro-5', direction: 'south' },
  { id: 'm5-north', relId: 9170631, lineName: '5号线', kind: 'metro-5', direction: 'north' },
  { id: 'js-south', relId: 8019733, lineName: '金山铁路', kind: 'suburban-jinshan', direction: 'south' },
  { id: 'js-north', relId: 8019732, lineName: '金山铁路', kind: 'suburban-jinshan', direction: 'north' },
];

const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://lz4.overpass-api.de/api/interpreter',
  'https://z.overpass-api.de/api/interpreter',
];

const HEADERS = {
  'User-Agent': 'TinyZCL/0.1 (educational commuter bus diorama)',
  Accept: 'application/json',
};

function round5(n) {
  return Math.round(n * 1e5) / 1e5;
}

function inBbox(pt, bbox) {
  return pt.lat >= bbox.south && pt.lat <= bbox.north && pt.lon >= bbox.west && pt.lon <= bbox.east;
}

function distMeters(a, b) {
  const mLat = 111320;
  const mLon = 111320 * Math.cos((ORIGIN.lat * Math.PI) / 180);
  const dx = (b.lon - a.lon) * mLon;
  const dy = (b.lat - a.lat) * mLat;
  return Math.hypot(dx, dy);
}

async function fetchJson(url, options = {}, timeoutMs = 25000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} for ${url}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

function chainRelationWays(rel, wayMap, nodeMap) {
  const wayList = [];
  for (const m of rel.members || []) {
    if (m.type !== 'way') continue;
    if (/platform/.test(m.role || '')) continue;
    const w = wayMap.get(m.ref);
    if (!w || !Array.isArray(w.nodes) || w.nodes.length < 2) continue;
    const pts = w.nodes
      .map((nid) => {
        const n = nodeMap.get(nid);
        return n ? { id: nid, lat: n.lat, lon: n.lon } : null;
      })
      .filter(Boolean);
    if (pts.length >= 2) {
      wayList.push(pts);
    }
  }
  if (wayList.length === 0) return [];

  const chains = [];
  const first = wayList[0];
  let current = [...first];

  if (wayList.length >= 2) {
    const second = wayList[1];
    const f0 = first[0];
    const f1 = first[first.length - 1];
    const s0 = second[0];
    const s1 = second[second.length - 1];
    const dForward = Math.min(
      f1.id === s0.id || f1.id === s1.id ? 0 : distMeters(f1, s0),
      f1.id === s0.id || f1.id === s1.id ? 0 : distMeters(f1, s1),
    );
    const dReverse = Math.min(
      f0.id === s0.id || f0.id === s1.id ? 0 : distMeters(f0, s0),
      f0.id === s0.id || f0.id === s1.id ? 0 : distMeters(f0, s1),
    );
    if (dReverse < dForward) {
      current.reverse();
    }
  }

  for (let i = 1; i < wayList.length; i++) {
    const seg = wayList[i];
    const tail = current[current.length - 1];
    const segStart = seg[0];
    const segEnd = seg[seg.length - 1];

    let useSeg = seg;
    let dStart = tail.id === segStart.id ? 0 : distMeters(tail, segStart);
    let dEnd = tail.id === segEnd.id ? 0 : distMeters(tail, segEnd);

    if (dEnd < dStart) {
      useSeg = [...seg].reverse();
      dStart = dEnd;
    }

    if (dStart > 180) {
      chains.push(current);
      current = [...useSeg];
      continue;
    }

    const startIdx = tail.id === useSeg[0].id || dStart < 1 ? 1 : 0;
    for (let k = startIdx; k < useSeg.length; k++) {
      current.push(useSeg[k]);
    }
  }
  chains.push(current);

  // Pick the chain with maximum points inside CLIP_BBOX (or longest total length)
  let best = chains[0];
  let bestScore = -1;
  for (const ch of chains) {
    const insideCount = ch.filter((p) => inBbox(p, CLIP_BBOX)).length;
    const score = insideCount * 1000 + ch.length;
    if (score > bestScore) {
      bestScore = score;
      best = ch;
    }
  }

  // Find longest contiguous run inside CLIP_BBOX (+1 padding vertex on each side)
  const runs = [];
  let runStart = -1;
  for (let i = 0; i < best.length; i++) {
    if (inBbox(best[i], CLIP_BBOX)) {
      if (runStart === -1) runStart = i;
    } else if (runStart !== -1) {
      runs.push([runStart, i - 1]);
      runStart = -1;
    }
  }
  if (runStart !== -1) {
    runs.push([runStart, best.length - 1]);
  }

  if (runs.length === 0) {
    return best.map((p) => [round5(p.lat), round5(p.lon)]);
  }

  runs.sort((a, b) => b[1] - b[0] - (a[1] - a[0]));
  const [sIdx, eIdx] = runs[0];
  const paddedStart = Math.max(0, sIdx - 1);
  const paddedEnd = Math.min(best.length - 1, eIdx + 1);
  return best.slice(paddedStart, paddedEnd + 1).map((p) => [round5(p.lat), round5(p.lon)]);
}

function projectPointOnPolyline(lat, lon, pathCoords) {
  if (pathCoords.length < 2) return { s: 0, dist: Infinity };
  const target = { lat, lon };
  let bestDist = Infinity;
  let bestS = 0;
  let cumS = 0;

  const mLat = 111320;
  const mLon = 111320 * Math.cos((ORIGIN.lat * Math.PI) / 180);

  for (let i = 0; i < pathCoords.length - 1; i++) {
    const a = { lat: pathCoords[i][0], lon: pathCoords[i][1] };
    const b = { lat: pathCoords[i + 1][0], lon: pathCoords[i + 1][1] };
    const ax = (a.lon - ORIGIN.lon) * mLon;
    const ay = (a.lat - ORIGIN.lat) * mLat;
    const bx = (b.lon - ORIGIN.lon) * mLon;
    const by = (b.lat - ORIGIN.lat) * mLat;
    const px = (target.lon - ORIGIN.lon) * mLon;
    const py = (target.lat - ORIGIN.lat) * mLat;

    const dx = bx - ax;
    const dy = by - ay;
    const segLenSq = dx * dx + dy * dy;
    const segLen = Math.sqrt(segLenSq);
    let t = 0;
    if (segLenSq > 1e-6) {
      t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / segLenSq));
    }
    const qx = ax + t * dx;
    const qy = ay + t * dy;
    const d = Math.hypot(px - qx, py - qy);
    if (d < bestDist) {
      bestDist = d;
      bestS = cumS + t * segLen;
    }
    cumS += segLen;
  }
  return { s: Math.round(bestS * 10) / 10, dist: bestDist };
}

async function fetchRouteRelation(spec) {
  const url = `https://api.openstreetmap.org/api/0.6/relation/${spec.relId}/full.json`;
  const data = await fetchJson(url, { headers: HEADERS }, 30000);
  const elements = data.elements || [];
  const nodeMap = new Map();
  const wayMap = new Map();
  let rel = null;
  for (const el of elements) {
    if (el.type === 'node') nodeMap.set(el.id, el);
    else if (el.type === 'way') wayMap.set(el.id, el);
    else if (el.type === 'relation' && el.id === spec.relId) rel = el;
  }
  if (!rel) throw new Error(`Relation ${spec.relId} missing in OSM response`);

  const pathCoords = chainRelationWays(rel, wayMap, nodeMap);

  const rawStops = [];
  for (const m of rel.members || []) {
    if (m.type !== 'node') continue;
    const n = nodeMap.get(m.ref);
    if (!n) continue;
    const isStop =
      /stop|platform/.test(m.role || '') ||
      n.tags?.highway === 'bus_stop' ||
      n.tags?.public_transport === 'platform' ||
      n.tags?.public_transport === 'stop_position';
    if (!isStop) continue;
    if (!inBbox(n, CLIP_BBOX)) continue;
    const name = (n.tags?.name || '').trim();
    if (!name) continue;
    const proj = projectPointOnPolyline(n.lat, n.lon, pathCoords);
    if (proj.dist > 180) continue;
    rawStops.push({
      id: `${spec.id}:${n.id}`,
      name,
      lat: round5(n.lat),
      lon: round5(n.lon),
      s: proj.s,
    });
  }

  rawStops.sort((a, b) => a.s - b.s);
  const dedupStops = [];
  for (const st of rawStops) {
    const prev = dedupStops[dedupStops.length - 1];
    if (prev && prev.name === st.name && Math.abs(prev.s - st.s) < 160) {
      continue;
    }
    dedupStops.push(st);
  }

  return {
    id: spec.id,
    relId: spec.relId,
    lineName: spec.lineName,
    direction: spec.direction,
    role: spec.role,
    osmName: rel.tags?.name || spec.lineName,
    from: rel.tags?.from || '',
    to: rel.tags?.to || '',
    openingHours: rel.tags?.opening_hours || '',
    path: pathCoords,
    stops: dedupStops,
  };
}

async function fetchRailRelation(spec) {
  const url = `https://api.openstreetmap.org/api/0.6/relation/${spec.relId}/full.json`;
  const data = await fetchJson(url, { headers: HEADERS }, 30000);
  const elements = data.elements || [];
  const nodeMap = new Map();
  const wayMap = new Map();
  let rel = null;
  for (const el of elements) {
    if (el.type === 'node') nodeMap.set(el.id, el);
    else if (el.type === 'way') wayMap.set(el.id, el);
    else if (el.type === 'relation' && el.id === spec.relId) rel = el;
  }
  if (!rel) throw new Error(`Rail relation ${spec.relId} missing in OSM response`);

  let pathCoords = chainRelationWays(rel, wayMap, nodeMap);
  if (pathCoords.length >= 2) {
    const firstLat = pathCoords[0][0];
    const lastLat = pathCoords[pathCoords.length - 1][0];
    if (spec.direction === 'south' && firstLat < lastLat) {
      pathCoords = [...pathCoords].reverse();
    } else if (spec.direction === 'north' && firstLat > lastLat) {
      pathCoords = [...pathCoords].reverse();
    }
  }

  const rawStops = [];
  for (const m of rel.members || []) {
    if (m.type !== 'node') continue;
    const n = nodeMap.get(m.ref);
    if (!n) continue;
    const isRailStop =
      /stop|platform/.test(m.role || '') ||
      n.tags?.railway === 'station' ||
      n.tags?.railway === 'stop' ||
      n.tags?.station === 'subway' ||
      n.tags?.public_transport === 'station' ||
      n.tags?.public_transport === 'stop_position';
    if (!isRailStop) continue;
    if (!inBbox(n, CLIP_BBOX)) continue;
    const name = (n.tags?.name || '').trim().replace(/站$/, '');
    if (!name) continue;
    const proj = projectPointOnPolyline(n.lat, n.lon, pathCoords);
    if (proj.dist > 260) continue;
    rawStops.push({
      id: `${spec.id}:${n.id}`,
      name,
      lat: round5(n.lat),
      lon: round5(n.lon),
      s: proj.s,
    });
  }

  rawStops.sort((a, b) => a.s - b.s);
  const dedupStops = [];
  for (const st of rawStops) {
    const prev = dedupStops[dedupStops.length - 1];
    if (prev && prev.name === st.name && Math.abs(prev.s - st.s) < 250) {
      continue;
    }
    dedupStops.push(st);
  }

  return {
    id: spec.id,
    relId: spec.relId,
    lineName: spec.lineName,
    kind: spec.kind,
    direction: spec.direction,
    from: rel.tags?.from || '',
    to: rel.tags?.to || '',
    path: pathCoords,
    stops: dedupStops,
  };
}

async function fetchCorridorContext() {
  const query = `[out:json][timeout:35];
(
  way["highway"~"^(motorway|trunk|primary|secondary|tertiary|residential|unclassified)$"](${CORRIDOR_BBOX_STR});
  way["highway"~"^(motorway|trunk|primary|secondary|tertiary|residential|unclassified)$"](${TIANYUAN_BBOX_STR});
  way["building"](${CORRIDOR_BBOX_STR});
  way["building"](${TIANYUAN_BBOX_STR});
  way["amenity"~"^(school|kindergarten|social_facility)$"](${CORRIDOR_BBOX_STR});
  way["amenity"~"^(school|kindergarten|social_facility)$"](${TIANYUAN_BBOX_STR});
  way["landuse"="residential"]["name"](${CORRIDOR_BBOX_STR});
  way["landuse"="residential"]["name"](${TIANYUAN_BBOX_STR});
  way["leisure"~"^(park|pitch)$"](${CORRIDOR_BBOX_STR});
  way["leisure"~"^(park|pitch)$"](${TIANYUAN_BBOX_STR});
  way["natural"~"^(water|grassland)$"](${CORRIDOR_BBOX_STR});
  way["waterway"~"^(river|canal|stream|ditch)$"](${CORRIDOR_BBOX_STR});
  way["waterway"~"^(river|canal|stream|ditch)$"](${TIANYUAN_BBOX_STR});
  way["name"~"名仕世家|七宝中学附属鑫都|田园高级中学|闵行区第三实验小学|鑫都小学|鑫都商业广场|鑫都路水文化公园|鑫都城|莘庄地铁站|仲盛世界商城|天荟|凯德龙之梦"](${CORRIDOR_BBOX_STR});
  way["name"~"田园高级中学|闵行区第三实验小学|星河湾"](${TIANYUAN_BBOX_STR});
  node["name"]["shop"="supermarket"](${CORRIDOR_BBOX_STR});
  node["name"]["amenity"~"^(fuel|school|kindergarten)$"](${CORRIDOR_BBOX_STR});
  node["highway"="bus_stop"]["name"~"都庄路绿莲路"](${TIANYUAN_BBOX_STR});
);
out geom;`;

  let ways = [];
  let taggedNodes = [];
  let nodeMap = new Map();
  let gotOverpass = false;

  for (const endpoint of OVERPASS_ENDPOINTS) {
    try {
      console.log(`Fetching corridor context from ${endpoint}...`);
      const data = await fetchJson(
        endpoint,
        {
          method: 'POST',
          headers: {
            ...HEADERS,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: 'data=' + encodeURIComponent(query),
        },
        12000,
      );
      if (Array.isArray(data?.elements) && data.elements.length > 0) {
        ways = data.elements.filter((e) => e.type === 'way');
        taggedNodes = data.elements.filter((e) => e.type === 'node' && e.tags?.name);
        gotOverpass = true;
        break;
      }
    } catch (err) {
      console.warn(`Mirror failed (${endpoint}): ${err.message}`);
    }
  }

  if (!gotOverpass) {
    console.log('Falling back to tiled OSM API 0.6 /map.json...');
    const latSteps = [
      [31.053, 31.068],
      [31.068, 31.083],
      [31.083, 31.098],
      [31.098, 31.110],
      [31.110, 31.120],
    ];
    const lonSteps = [
      [121.366, 121.380],
      [121.380, 121.392],
      [121.392, 121.404],
    ];
    const tiles = [];
    for (const [s, n] of latSteps) {
      for (const [w, e] of lonSteps) {
        tiles.push([w, s, e, n]);
      }
    }
    // Additional eastern tile covering 北外田园高中 (都莲路62号) & surrounding roads/river/neighborhoods
    tiles.push([121.403, 31.089, 121.412, 31.102]);
    const wayById = new Map();
    for (const [w, s, e, n] of tiles) {
      const url = `https://api.openstreetmap.org/api/0.6/map.json?bbox=${w},${s},${e},${n}`;
      console.log(`  tile ${w},${s},${e},${n}...`);
      const tile = await fetchJson(url, { headers: HEADERS }, 30000);
      for (const el of tile.elements || []) {
        if (el.type === 'node') nodeMap.set(el.id, el);
        else if (el.type === 'way') wayById.set(el.id, el);
      }
    }
    ways = Array.from(wayById.values());
    taggedNodes = Array.from(nodeMap.values()).filter(
      (n) =>
        n.tags?.name &&
        (n.tags.shop === 'supermarket' ||
          /^(fuel|school|kindergarten)$/.test(n.tags.amenity || '') ||
          (n.tags.highway === 'bus_stop' && /都庄路绿莲路/.test(n.tags.name))),
    );
  }

  const roads = [];
  const buildings = [];
  const landmarks = [];
  const parks = [];
  const waterways = [];
  const pitches = [];
  const zones = [];
  const poiNodes = [];

  const LANDMARK_RE = /名仕世家|七宝中学附属鑫都|田园高级中学|闵行区第三实验小学|鑫都小学|鑫都商业广场|鑫都路水文化公园|鑫都城|莘庄地铁站|仲盛世界商城|天荟|凯德龙之梦/;

  const seenPoiKeys = new Set();
  for (const n of taggedNodes) {
    const tags = n.tags || {};
    if (!tags.name) continue;
    const kind = tags.highway === 'bus_stop' ? 'bus_stop' : (tags.shop || tags.amenity || 'poi');
    const dedupKey = `${kind}:${tags.name}:${Math.round(n.lat * 2000)}:${Math.round(n.lon * 2000)}`;
    if (seenPoiKeys.has(dedupKey)) continue;
    seenPoiKeys.add(dedupKey);
    poiNodes.push({
      id: n.id,
      name: tags.name,
      kind,
      lat: round5(n.lat),
      lon: round5(n.lon),
    });
  }

  for (const w of ways) {
    const tags = w.tags || {};
    const coords = Array.isArray(w.geometry)
      ? w.geometry.map((pt) => [round5(pt.lat), round5(pt.lon)])
      : (w.nodes || [])
          .map((nid) => nodeMap.get(nid))
          .filter(Boolean)
          .map((n) => [round5(n.lat), round5(n.lon)]);
    if (coords.length < 2) continue;

    if (tags.highway && /^(motorway|trunk|primary|secondary|tertiary|residential|unclassified)$/.test(tags.highway)) {
      if (tags.highway === 'unclassified' && !tags.name) continue;
      const roadKind = tags.highway === 'motorway' || tags.highway === 'trunk' ? 'trunk' : tags.highway;
      roads.push({
        id: w.id,
        name: tags.name || '',
        kind: roadKind,
        lanes: Number(tags.lanes) || (roadKind === 'trunk' ? 6 : roadKind === 'primary' ? 6 : roadKind === 'secondary' ? 4 : 2),
        path: coords,
      });
    }

    if (coords.length >= 3) {
      if (tags.name && LANDMARK_RE.test(tags.name)) {
        const category = /名仕世家/.test(tags.name)
          ? 'home'
          : /七宝中学附属鑫都/.test(tags.name)
            ? 'school'
            : /田园高级中学/.test(tags.name)
              ? 'campus'
              : /公园/.test(tags.name)
                ? 'park'
                : 'poi';
        landmarks.push({
          id: w.id,
          name: tags.name,
          category,
          ring: coords,
        });
      }

      if (tags.building) {
        buildings.push({
          id: w.id,
          name: tags.name || '',
          kind: tags.building,
          ring: coords,
        });
      } else if (tags.leisure === 'pitch') {
        pitches.push({
          id: w.id,
          name: tags.name || '',
          sport: tags.sport || '',
          ring: coords,
        });
      } else if (tags.leisure === 'park') {
        parks.push({
          id: w.id,
          name: tags.name || '',
          ring: coords,
        });
      } else if (tags.natural === 'water') {
        waterways.push({
          id: w.id,
          name: tags.name || '',
          isArea: true,
          path: coords,
        });
      } else if (tags.landuse === 'residential' && tags.name && !/名仕世家/.test(tags.name)) {
        zones.push({
          id: w.id,
          name: tags.name,
          kind: 'residential',
          ring: coords,
        });
      } else if (tags.amenity === 'kindergarten' && tags.name) {
        zones.push({
          id: w.id,
          name: tags.name,
          kind: 'kindergarten',
          ring: coords,
        });
      } else if (tags.amenity === 'social_facility' && tags.name) {
        zones.push({
          id: w.id,
          name: tags.name,
          kind: 'facility',
          ring: coords,
        });
      } else if (tags.natural === 'grassland') {
        zones.push({
          id: w.id,
          name: tags.name || '',
          kind: 'grassland',
          ring: coords,
        });
      }
    }

    if (tags.waterway && /^(river|canal|stream|ditch)$/.test(tags.waterway)) {
      waterways.push({
        id: w.id,
        name: tags.name || '',
        isArea: false,
        path: coords,
      });
    }
  }

  return { roads, buildings, landmarks, parks, waterways, pitches, zones, poiNodes };
}

async function main() {
  const routesOnly = process.argv.includes('--routes-only');
  const contextOnly = process.argv.includes('--context-only');
  const outPath = path.join(process.cwd(), 'data', 'corridor-osm.json');

  let routes = [];
  let railRoutes = [];

  if (contextOnly && fs.existsSync(outPath)) {
    console.log('1-2/3 Reusing existing routes & railRoutes from data/corridor-osm.json (--context-only)...');
    const prev = JSON.parse(fs.readFileSync(outPath, 'utf8'));
    routes = prev.routes || [];
    railRoutes = prev.railRoutes || [];
  } else {
    console.log(`1/3 Fetching ${ROUTE_SPECS.length} OSM bus route relations...`);
    for (const spec of ROUTE_SPECS) {
      process.stdout.write(`  - ${spec.id} (rel ${spec.relId})... `);
      const route = await fetchRouteRelation(spec);
      console.log(`pts=${route.path.length}, stops=${route.stops.length}`);
      routes.push(route);
    }

    console.log(`2/3 Fetching ${RAIL_ROUTE_SPECS.length} OSM rail/subway relations...`);
    for (const spec of RAIL_ROUTE_SPECS) {
      process.stdout.write(`  - ${spec.id} (rel ${spec.relId})... `);
      const rail = await fetchRailRelation(spec);
      console.log(`pts=${rail.path.length}, stops=${rail.stops.map((s) => s.name).join('/') || 'none'}`);
      railRoutes.push(rail);
    }
  }

  let ctx;
  if (routesOnly && fs.existsSync(outPath)) {
    console.log('3/3 Reusing existing corridor roads, buildings, landmarks, parks, waterways (--routes-only)...');
    const prev = JSON.parse(fs.readFileSync(outPath, 'utf8'));
    ctx = {
      roads: prev.roads,
      buildings: prev.buildings,
      landmarks: prev.landmarks,
      parks: prev.parks,
      waterways: prev.waterways,
      pitches: prev.pitches || [],
      zones: prev.zones || [],
      poiNodes: prev.poiNodes || [],
    };
  } else {
    console.log('3/3 Fetching corridor roads, buildings, landmarks, parks, waterways, pitches, zones...');
    ctx = await fetchCorridorContext();
  }
  console.log(
    `  Context: roads=${ctx.roads.length}, buildings=${ctx.buildings.length}, landmarks=${ctx.landmarks.length}, parks=${ctx.parks.length}, waterways=${ctx.waterways.length}, pitches=${ctx.pitches.length}, zones=${ctx.zones.length}, poiNodes=${ctx.poiNodes.length}`,
  );

  const output = {
    generatedAt: new Date().toISOString(),
    origin: ORIGIN,
    attribution: '© OpenStreetMap contributors (ODbL 1.0)',
    routes,
    railRoutes,
    roads: ctx.roads,
    buildings: ctx.buildings,
    landmarks: ctx.landmarks,
    parks: ctx.parks,
    waterways: ctx.waterways,
    pitches: ctx.pitches,
    zones: ctx.zones,
    poiNodes: ctx.poiNodes,
  };

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(output), 'utf8');
  const sizeKb = Math.round(fs.statSync(outPath).size / 1024);
  console.log(`Saved ${outPath} (${sizeKb} KB).`);

  for (const lm of ctx.landmarks) {
    console.log(`  Landmark: [${lm.category}] ${lm.name}`);
  }
}

main().catch((err) => {
  console.error('FAILED:', err);
  process.exit(1);
});
