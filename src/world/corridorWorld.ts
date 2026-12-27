import type {
  CorridorOsmData,
  CorridorWorld,
  RailRouteGeometry,
  RouteGeometry,
  RouteScheduleConfig,
  SignalIntersection,
  WalkConnector,
  WorldBuilding,
  WorldLandmark,
  WorldPark,
  WorldPitch,
  WorldPoiNode,
  WorldPoint,
  WorldRailStation,
  WorldRoad,
  WorldStop,
  WorldWaterway,
  WorldZone,
} from '../types/bus';
import { latLonToWorld } from './projection';

const SIGNAL_STOP_SPECS: Array<{ id: string; name: string; stopName: string }> = [
  { id: 'sig-shenbei', name: '申北路', stopName: '中春路申北路' },
  { id: 'sig-yindu', name: '银都路', stopName: '中春路银都路' },
  { id: 'sig-jindu', name: '金都路', stopName: '中春路金都路' },
  { id: 'sig-shennan', name: '申南路', stopName: '中春路申南路' },
  { id: 'sig-guanghua', name: '光华路', stopName: '中春路光华路' },
  { id: 'sig-zhuanxing', name: '颛兴路', stopName: '中春路颛兴路' },
  { id: 'sig-liannong', name: '联农路', stopName: '中春路联农路' },
];

const SIGNAL_CYCLE_SEC = 90;
const SIGNAL_GREEN_SEC = 52;
const SIGNAL_AMBER_SEC = 4;
const SIGNAL_STAGGER_SEC = 14;
const SIGNAL_MATCH_RADIUS_M = 90;
const WALK_SPEED_MPM = 75;

function computeCumS(points: WorldPoint[]): number[] {
  const cumS: number[] = new Array(points.length).fill(0);
  for (let i = 1; i < points.length; i++) {
    const dx = points[i].x - points[i - 1].x;
    const dy = points[i].y - points[i - 1].y;
    cumS[i] = cumS[i - 1] + Math.hypot(dx, dy);
  }
  return cumS;
}

function polylineLength(points: WorldPoint[]): number {
  let len = 0;
  for (let i = 1; i < points.length; i++) {
    len += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
  }
  return len;
}

function computePolygonCenter(ring: WorldPoint[]): WorldPoint {
  if (ring.length === 0) return { x: 0, y: 0 };
  const first = ring[0];
  const last = ring[ring.length - 1];
  const count =
    ring.length > 1 && Math.hypot(first.x - last.x, first.y - last.y) < 0.01
      ? ring.length - 1
      : ring.length;

  let sx = 0;
  let sy = 0;
  for (let i = 0; i < count; i++) {
    sx += ring[i].x;
    sy += ring[i].y;
  }
  return { x: sx / count, y: sy / count };
}

function findSegmentTangent(points: WorldPoint[], segIdx: number): number {
  const n = points.length;
  for (let offset = 0; offset < n; offset++) {
    const i = Math.min(n - 2, Math.max(0, segIdx + offset));
    const dx = points[i + 1].x - points[i].x;
    const dy = points[i + 1].y - points[i].y;
    if (Math.hypot(dx, dy) > 1e-4) {
      return Math.atan2(dy, dx);
    }
    const j = Math.min(n - 2, Math.max(0, segIdx - offset));
    const dx2 = points[j + 1].x - points[j].x;
    const dy2 = points[j + 1].y - points[j].y;
    if (Math.hypot(dx2, dy2) > 1e-4) {
      return Math.atan2(dy2, dx2);
    }
  }
  return 0;
}

function offsetWorldPolyline(points: WorldPoint[], offsetMeters: number): WorldPoint[] {
  if (Math.abs(offsetMeters) < 0.05 || points.length < 2) return points;
  const out: WorldPoint[] = [];
  for (let i = 0; i < points.length; i++) {
    const prev = points[Math.max(0, i - 1)];
    const next = points[Math.min(points.length - 1, i + 1)];
    const dx = next.x - prev.x;
    const dy = next.y - prev.y;
    const len = Math.hypot(dx, dy) || 1;
    const nx = dy / len;
    const ny = -dx / len;
    out.push({
      x: points[i].x + nx * offsetMeters,
      y: points[i].y + ny * offsetMeters,
    });
  }
  return out;
}

export function sampleRouteAt(
  route: Pick<RouteGeometry, 'points' | 'cumS' | 'totalLength'>,
  s: number,
): { x: number; y: number; tangentRad: number } {
  const { points, cumS, totalLength } = route;
  if (points.length === 0) {
    return { x: 0, y: 0, tangentRad: 0 };
  }
  if (points.length === 1 || totalLength <= 0) {
    return { x: points[0].x, y: points[0].y, tangentRad: 0 };
  }

  const clampedS = Math.max(0, Math.min(totalLength, s));

  let lo = 0;
  let hi = cumS.length - 2;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (cumS[mid] <= clampedS) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }

  const segStart = cumS[lo];
  const segEnd = cumS[lo + 1];
  const segLen = segEnd - segStart;
  const t = segLen > 1e-6 ? (clampedS - segStart) / segLen : 0;

  const p0 = points[lo];
  const p1 = points[lo + 1];
  return {
    x: p0.x + (p1.x - p0.x) * t,
    y: p0.y + (p1.y - p0.y) * t,
    tangentRad: findSegmentTangent(points, lo),
  };
}

function projectPointToRoute(
  route: RouteGeometry,
  px: number,
  py: number,
): { s: number; dist: number } {
  const { points, cumS } = route;
  let bestDist = Number.POSITIVE_INFINITY;
  let bestS = 0;

  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    const vx = b.x - a.x;
    const vy = b.y - a.y;
    const lenSq = vx * vx + vy * vy;
    const t =
      lenSq > 1e-6
        ? Math.max(0, Math.min(1, ((px - a.x) * vx + (py - a.y) * vy) / lenSq))
        : 0;
    const projX = a.x + vx * t;
    const projY = a.y + vy * t;
    const dist = Math.hypot(px - projX, py - projY);
    if (dist < bestDist) {
      bestDist = dist;
      bestS = cumS[i] + Math.sqrt(lenSq) * t;
    }
  }

  return { s: bestS, dist: bestDist };
}

function buildWalkConnector(
  id: string,
  label: string,
  points: WorldPoint[],
  opts?: {
    kind?: 'outbound' | 'return';
    shortTag?: string;
    badgePoint?: WorldPoint;
  },
): WalkConnector {
  const distanceMeters = Math.round(polylineLength(points));
  const walkMinutes = Math.max(1, Math.round(distanceMeters / WALK_SPEED_MPM));
  return {
    id,
    label,
    shortTag: opts?.shortTag,
    kind: opts?.kind,
    distanceMeters,
    walkMinutes,
    points,
    badgePoint: opts?.badgePoint,
  };
}

export function buildCorridorWorld(
  osm: CorridorOsmData,
  schedules: RouteScheduleConfig[],
): CorridorWorld {
  const scheduleByLine = new Map<string, RouteScheduleConfig>();
  for (const sched of schedules) {
    scheduleByLine.set(sched.lineName, sched);
  }

  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  const expandBounds = (pt: WorldPoint): void => {
    if (pt.x < minX) minX = pt.x;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.y > maxY) maxY = pt.y;
  };

  const toWorldPoints = (coords: Array<[number, number]>): WorldPoint[] =>
    coords.map(([lat, lon]) => {
      const pt = latLonToWorld(lat, lon);
      expandBounds(pt);
      return pt;
    });

  const roads: WorldRoad[] = osm.roads.map((r) => ({
    id: r.id,
    name: r.name,
    kind: r.kind,
    lanes: r.lanes,
    points: toWorldPoints(r.path),
  }));

  const buildings: WorldBuilding[] = osm.buildings.map((b) => ({
    id: b.id,
    name: b.name,
    kind: b.kind,
    ring: toWorldPoints(b.ring),
  }));

  const landmarks: WorldLandmark[] = osm.landmarks.map((lm) => {
    const ring = toWorldPoints(lm.ring);
    const category =
      lm.category === 'home' ||
      lm.category === 'school' ||
      lm.category === 'campus' ||
      lm.category === 'park'
        ? lm.category
        : 'poi';
    return {
      id: lm.id,
      name: lm.name,
      category,
      ring,
      center: computePolygonCenter(ring),
    };
  });

  const parks: WorldPark[] = osm.parks.map((p) => ({
    id: p.id,
    name: p.name,
    ring: toWorldPoints(p.ring),
  }));

  const waterways: WorldWaterway[] = osm.waterways.map((w) => ({
    id: w.id,
    name: w.name,
    isArea: w.isArea,
    points: toWorldPoints(w.path),
  }));

  const pitches: WorldPitch[] = (osm.pitches ?? []).map((p) => {
    const ring = toWorldPoints(p.ring);
    return {
      id: p.id,
      name: p.name,
      sport: p.sport,
      ring,
      center: computePolygonCenter(ring),
    };
  });

  const zones: WorldZone[] = (osm.zones ?? []).map((z) => {
    const ring = toWorldPoints(z.ring);
    return {
      id: z.id,
      name: z.name,
      kind: z.kind,
      ring,
      center: computePolygonCenter(ring),
    };
  });

  const poiNodes: WorldPoiNode[] = (osm.poiNodes ?? []).map((n) => {
    const pt = latLonToWorld(n.lat, n.lon);
    expandBounds(pt);
    return {
      id: n.id,
      name: n.name,
      kind: n.kind,
      x: pt.x,
      y: pt.y,
    };
  });

  const routes: RouteGeometry[] = osm.routes.map((r) => {
    const sched = scheduleByLine.get(r.lineName);
    const points = toWorldPoints(r.path);
    const cumS = computeCumS(points);
    const totalLength = cumS[cumS.length - 1] ?? 0;

    const stops: WorldStop[] = r.stops
      .map((s) => {
        const pt = latLonToWorld(s.lat, s.lon);
        expandBounds(pt);
        return {
          id: s.id,
          name: s.name,
          x: pt.x,
          y: pt.y,
          s: Math.max(0, Math.min(totalLength, s.s)),
        };
      })
      .sort((a, b) => a.s - b.s);

    const fixedDepartures = sched?.departuresByDirection?.[r.direction] ?? [];
    const corridorEntryOffsetMin = sched?.corridorEntryOffsetMin?.[r.direction] ?? 0;
    const scheduleSource =
      fixedDepartures.length > 0 ? (sched?.scheduleSource ?? 'timetable') : 'headway';

    return {
      id: r.id,
      lineName: r.lineName,
      shortLabel: sched?.shortLabel ?? r.lineName.replace(/路|线/g, ''),
      direction: r.direction,
      destinationName: r.to || (r.direction === 'south' ? '南行' : '北行'),
      role: sched?.role ?? r.role,
      l2Supported: sched?.l2Supported ?? false,
      color: sched?.color ?? '#0ea5e9',
      livery: sched?.livery ?? 'minhang-blue',
      firstBus: sched?.firstBus ?? '06:00',
      lastBus: sched?.lastBus ?? '22:00',
      peakHeadwayMin: sched?.peakHeadwayMin ?? 12,
      offPeakHeadwayMin: sched?.offPeakHeadwayMin ?? 18,
      weekdayOnly: sched?.weekdayOnly ?? false,
      scheduleSource,
      corridorEntryOffsetMin,
      fixedDepartures,
      note: sched?.note ?? '',
      points,
      cumS,
      totalLength,
      stops,
      signalIntersections: [],
    };
  });

  const routeById = new Map<string, RouteGeometry>();
  for (const route of routes) {
    routeById.set(route.id, route);
  }

  // Build 7 Zhongchun Road signal intersections anchored to mh21-south stops
  const mh21South = routeById.get('mh21-south') ?? routes[0];
  const intersections: SignalIntersection[] = [];

  SIGNAL_STOP_SPECS.forEach((spec, idx) => {
    const stop = mh21South?.stops.find((st) => st.name === spec.stopName);
    if (!stop) return;
    intersections.push({
      id: spec.id,
      name: spec.name,
      x: stop.x,
      y: stop.y,
      cycleSec: SIGNAL_CYCLE_SEC,
      greenSec: SIGNAL_GREEN_SEC,
      amberSec: SIGNAL_AMBER_SEC,
      offsetSec: idx * SIGNAL_STAGGER_SEC,
    });
  });

  // Map every intersection onto each route passing within 90m
  for (const route of routes) {
    const mapped: Array<{ intersectionId: string; s: number }> = [];
    for (const inter of intersections) {
      const proj = projectPointToRoute(route, inter.x, inter.y);
      if (proj.dist <= SIGNAL_MATCH_RADIUS_M) {
        mapped.push({ intersectionId: inter.id, s: proj.s });
      }
    }
    mapped.sort((a, b) => a.s - b.s);
    route.signalIntersections = mapped;
  }

  // Build 5 traffic-rule-compliant pedestrian walk connectors (sidewalks, crosswalks, compound/school gates)
  const homeLandmark =
    landmarks.find((lm) => lm.name === '名仕世家花苑') ??
    landmarks.find((lm) => lm.category === 'home');
  const schoolLandmark =
    landmarks.find((lm) => lm.name === '上海市七宝中学附属鑫都实验中学') ??
    landmarks.find((lm) => lm.category === 'school');

  const mh21North = routeById.get('mh21-north');
  const stopShenbeiSouth = mh21South?.stops.find((s) => s.name === '中春路申北路');
  const stopShenbeiNorth = mh21North?.stops.find((s) => s.name === '中春路申北路');
  const stopLiannongSouth = mh21South?.stops.find((s) => s.name === '中春路联农路');
  const stopLiannongNorth = mh21North?.stops.find((s) => s.name === '中春路联农路');
  const stopZhuanxingSouth = mh21South?.stops.find((s) => s.name === '中春路颛兴路');

  const walkConnectors: WalkConnector[] = [];

  if (homeLandmark && stopShenbeiSouth) {
    walkConnectors.push(
      buildWalkConnector(
        'walk-home-shenbei',
        '名仕世家花苑南门 → 申北路 → 中春路申北路(南行)',
        [
          { x: -680, y: 1845 },
          { x: -648, y: 1760 }, // 南门
          { x: -652, y: 1752 }, // 申北路北侧人行道
          { x: -736, y: 1714 }, // 中春路×申北路东北角
          { x: -768, y: 1700 }, // 过中春路斑马线至西北角
          { x: stopShenbeiSouth.x, y: stopShenbeiSouth.y },
        ],
        {
          kind: 'outbound',
          shortTag: '上学·南门',
          badgePoint: { x: -726, y: 1712 },
        },
      ),
    );
  }

  if (homeLandmark && stopShenbeiNorth) {
    walkConnectors.push(
      buildWalkConnector(
        'walk-shenbei-home',
        '中春路申北路(北行) → 巴黎风情西门 → 名仕世家花苑',
        [
          { x: stopShenbeiNorth.x, y: stopShenbeiNorth.y },
          { x: -799, y: 1850 }, // 中春路东侧人行道
          { x: -788, y: 1852 }, // 巴黎风情西门
          { x: -715, y: 1878 },
        ],
        {
          kind: 'return',
          shortTag: '回家·西门',
          badgePoint: { x: -712, y: 1884 },
        },
      ),
    );
  }

  if (stopLiannongSouth && schoolLandmark) {
    walkConnectors.push(
      buildWalkConnector(
        'walk-liannong-school',
        '中春路联农路(南行) → 联农路校门 → 七宝鑫都实验中学',
        [
          { x: stopLiannongSouth.x, y: stopLiannongSouth.y },
          { x: 499, y: -1630 }, // 中春路西侧人行道
          { x: 478, y: -1582 }, // 中春路×联农路西侧路口
          { x: 511, y: -1567 }, // 过中春路斑马线至东北角
          { x: 598, y: -1528 }, // 联农路北侧人行道
          { x: 595, y: -1522 }, // 校门(联农路626号)
          { x: 570, y: -1465 },
        ],
        {
          kind: 'outbound',
          shortTag: '进校·联农路门',
          badgePoint: { x: 525, y: -1715 },
        },
      ),
    );
  }

  if (stopZhuanxingSouth && schoolLandmark) {
    walkConnectors.push(
      buildWalkConnector(
        'walk-zhuanxing-school',
        '中春路颛兴路(南行) → 中春路东侧 → 联农路校门',
        [
          { x: stopZhuanxingSouth.x, y: stopZhuanxingSouth.y },
          { x: 230, y: -1045 }, // 颛兴路口西侧
          { x: 264, y: -1031 }, // 过中春路斑马线至东侧
          { x: 368, y: -1272 }, // 沿中春路东侧人行道南行
          { x: 473, y: -1493 },
          { x: 511, y: -1567 }, // 转入联农路东北角
          { x: 598, y: -1528 }, // 联农路北侧人行道
          { x: 595, y: -1522 }, // 校门
          { x: 570, y: -1465 },
        ],
        {
          kind: 'outbound',
          shortTag: '颛兴路进校',
          badgePoint: { x: 325, y: -1185 },
        },
      ),
    );
  }

  if (stopLiannongNorth && schoolLandmark) {
    walkConnectors.push(
      buildWalkConnector(
        'walk-school-liannong-north',
        '七宝鑫都实验中学(联农路门) → 中春路联农路(北行)',
        [
          { x: 570, y: -1465 },
          { x: 595, y: -1522 }, // 校门
          { x: 598, y: -1528 }, // 联农路北侧人行道
          { x: 511, y: -1567 }, // 联农路东北角
          { x: 519, y: -1584 }, // 过联农路斑马线至东南角
          { x: 541, y: -1644 }, // 中春路东侧人行道
          { x: stopLiannongNorth.x, y: stopLiannongNorth.y },
        ],
        {
          kind: 'return',
          shortTag: '放学·北行站',
          badgePoint: { x: 585, y: -1745 },
        },
      ),
    );
  }

  if (!Number.isFinite(minX)) {
    minX = -1500;
    maxX = 1500;
    minY = -2500;
    maxY = 2500;
  }

  // Build rail & subway geometries
  const RAIL_META: Record<
    string,
    { shortLabel: string; color: string; livery: RailRouteGeometry['livery'] }
  > = {
    'metro-1': { shortLabel: '1号线', color: '#e4002b', livery: 'metro-1' },
    'metro-5': { shortLabel: '5号线', color: '#944d9a', livery: 'metro-5' },
    'suburban-jinshan': { shortLabel: '金山铁路', color: '#0284c7', livery: 'jinshan-crh6a' },
    'national-rail': { shortLabel: '沪昆国铁', color: '#dc2626', livery: 'hsr-fuxing' },
  };

  const railRoutes: RailRouteGeometry[] = (osm.railRoutes ?? []).map((rr) => {
    const points = toWorldPoints(rr.path);
    const cumS = computeCumS(points);
    const totalLength = cumS[cumS.length - 1] ?? 0;
    const meta = RAIL_META[rr.kind] ?? RAIL_META['suburban-jinshan'];
    const stops: WorldStop[] = rr.stops
      .map((s) => {
        const pt = latLonToWorld(s.lat, s.lon);
        expandBounds(pt);
        return {
          id: s.id,
          name: s.name,
          x: pt.x,
          y: pt.y,
          s: Math.max(0, Math.min(totalLength, s.s)),
        };
      })
      .sort((a, b) => a.s - b.s);

    return {
      id: rr.id,
      lineName: rr.lineName,
      shortLabel: meta.shortLabel,
      kind: rr.kind,
      direction: rr.direction,
      destinationName: rr.to || (rr.direction === 'south' ? '南行' : '北行'),
      color: meta.color,
      livery: meta.livery,
      points,
      cumS,
      totalLength,
      stops,
    };
  });

  // Synthesize parallel Hukun / national high-speed pass-through tracks beside Jinshan Railway
  const jsSouth = railRoutes.find((r) => r.id === 'js-south');
  const jsNorth = railRoutes.find((r) => r.id === 'js-north');
  for (const [base, id, dest] of [
    [jsSouth, 'nat-south', '杭州/昆明南'],
    [jsNorth, 'nat-north', '上海南/上海虹桥'],
  ] as const) {
    if (!base || base.points.length < 2) continue;
    const natPoints = offsetWorldPolyline(base.points, 8.5);
    const natCumS = computeCumS(natPoints);
    const natLen = natCumS[natCumS.length - 1] ?? 0;
    railRoutes.push({
      id,
      lineName: '沪昆国铁',
      shortLabel: '国铁',
      kind: 'national-rail',
      direction: base.direction,
      destinationName: dest,
      color: '#dc2626',
      livery: 'hsr-fuxing',
      points: natPoints,
      cumS: natCumS,
      totalLength: natLen,
      stops: [],
    });
  }

  const railRouteById = new Map<string, RailRouteGeometry>();
  for (const rr of railRoutes) {
    railRouteById.set(rr.id, rr);
  }

  // Deduplicate rail stations by station name across lines
  const stationBuckets = new Map<
    string,
    { sumX: number; sumY: number; count: number; lines: Set<string> }
  >();
  for (const rr of railRoutes) {
    if (rr.kind === 'national-rail') continue;
    for (const st of rr.stops) {
      const bucket = stationBuckets.get(st.name) ?? {
        sumX: 0,
        sumY: 0,
        count: 0,
        lines: new Set<string>(),
      };
      bucket.sumX += st.x;
      bucket.sumY += st.y;
      bucket.count += 1;
      bucket.lines.add(rr.lineName);
      stationBuckets.set(st.name, bucket);
    }
  }

  const railStations: WorldRailStation[] = [];
  for (const [name, b] of stationBuckets.entries()) {
    const orderedLines = ['1号线', '5号线', '金山铁路'].filter((ln) => b.lines.has(ln));
    for (const ln of b.lines) {
      if (!orderedLines.includes(ln)) orderedLines.push(ln);
    }
    railStations.push({
      id: `rail-st-${name}`,
      name,
      x: b.sumX / b.count,
      y: b.sumY / b.count,
      lines: orderedLines,
      isHub: name === '莘庄',
    });
  }

  return {
    bounds: { minX, maxX, minY, maxY },
    routes,
    routeById,
    railRoutes,
    railRouteById,
    railStations,
    roads,
    buildings,
    landmarks,
    parks,
    waterways,
    pitches,
    zones,
    poiNodes,
    walkConnectors,
    intersections,
    sampleRouteAt,
  };
}
