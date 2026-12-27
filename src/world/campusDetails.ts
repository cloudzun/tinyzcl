import type { CorridorWorld, WorldPoint } from '../types/bus';

export interface CampusBuilding {
  id: string;
  label?: string;
  kind:
    | 'residential'
    | 'commercial'
    | 'gatehouse'
    | 'academic'
    | 'dormitory'
    | 'gym'
    | 'tower'
    | 'dining';
  ring: WorldPoint[];
  ridgeLine?: [WorldPoint, WorldPoint];
  skylightRing?: WorldPoint[];
  trussLines?: Array<[WorldPoint, WorldPoint]>;
  crossLines?: Array<[WorldPoint, WorldPoint]>;
  heightScale?: number;
  center: WorldPoint;
}

export interface CampusGateMarker {
  label: string;
  x: number;
  y: number;
  accent: string;
  dx: number;
  dy: number;
}

export interface CampusMicroLabel {
  text: string;
  x: number;
  y: number;
  kind: 'garden' | 'facility' | 'academic' | 'sports';
}

export interface CampusDetailData {
  homeId: number | null;
  schoolId: number | null;
  tianyuanId: number | null;
  schoolBuildingIds: Set<number>;
  schoolPitchIds: Set<number>;
  homeGreenbelts: WorldPoint[][];
  homeRoadPolylines: Array<{ points: WorldPoint[]; widthM: number }>;
  homeFootpaths: WorldPoint[][];
  homeFountainCenter: WorldPoint | null;
  homeFountainRadiusM: number;
  homeBuildings: CampusBuilding[];
  homeTrees: Array<{ x: number; y: number; r: number }>;
  schoolGreenbelts: WorldPoint[][];
  schoolPlazas: WorldPoint[][];
  schoolWalkways: WorldPoint[][];
  schoolGrandstand: WorldPoint[] | null;
  schoolTrees: Array<{ x: number; y: number; r: number }>;
  tianyuanGreenbelts: WorldPoint[][];
  tianyuanPlazas: WorldPoint[][];
  tianyuanPonds: WorldPoint[][];
  tianyuanRoads: Array<{ points: WorldPoint[]; widthM: number }>;
  tianyuanWalkways: WorldPoint[][];
  tianyuanTrackOval: WorldPoint[] | null;
  tianyuanSoccerPitch: WorldPoint[] | null;
  tianyuanBasketballCourts: WorldPoint[][];
  tianyuanGrandstand: WorldPoint[] | null;
  tianyuanBuildings: CampusBuilding[];
  tianyuanTrees: Array<{ x: number; y: number; r: number }>;
  tianyuanGates: CampusGateMarker[];
  microLabels: CampusMicroLabel[];
}

export function isPointInPolygon(pt: WorldPoint, ring: WorldPoint[]): boolean {
  if (ring.length < 3) return false;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i].x;
    const yi = ring[i].y;
    const xj = ring[j].x;
    const yj = ring[j].y;
    const intersect =
      yi > pt.y !== yj > pt.y &&
      pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function distPointToPolygon(pt: WorldPoint, ring: WorldPoint[]): number {
  if (isPointInPolygon(pt, ring)) return 0;
  let minD = Number.POSITIVE_INFINITY;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    const vx = b.x - a.x;
    const vy = b.y - a.y;
    const lenSq = vx * vx + vy * vy;
    const t = lenSq > 1e-6 ? Math.max(0, Math.min(1, ((pt.x - a.x) * vx + (pt.y - a.y) * vy) / lenSq)) : 0;
    const d = Math.hypot(pt.x - (a.x + vx * t), pt.y - (a.y + vy * t));
    if (d < minD) minD = d;
  }
  return minD;
}

function polygonCentroid(ring: WorldPoint[]): WorldPoint {
  if (ring.length === 0) return { x: 0, y: 0 };
  const first = ring[0];
  const last = ring[ring.length - 1];
  const n =
    ring.length > 1 && Math.hypot(first.x - last.x, first.y - last.y) < 0.05
      ? ring.length - 1
      : ring.length;
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < n; i++) {
    sx += ring[i].x;
    sy += ring[i].y;
  }
  return { x: sx / n, y: sy / n };
}

function extractHomeCorners(ring: WorldPoint[]): {
  sw: WorldPoint;
  se: WorldPoint;
  ne: WorldPoint;
  nw: WorldPoint;
} {
  // Default to real OSM WAY 302533803 corners
  const fallback = {
    sw: { x: -727, y: 1724 },
    se: { x: -557, y: 1802 },
    ne: { x: -638, y: 2033 },
    nw: { x: -840, y: 1962 },
  };
  if (ring.length < 4) return fallback;

  const unique =
    ring.length > 1 && Math.hypot(ring[0].x - ring[ring.length - 1].x, ring[0].y - ring[ring.length - 1].y) < 0.1
      ? ring.slice(0, -1)
      : [...ring];
  if (unique.length !== 4) return fallback;

  // Identify corners by x+y / x-y extrema
  const sortedByY = [...unique].sort((a, b) => a.y - b.y);
  const southTwo = sortedByY.slice(0, 2).sort((a, b) => a.x - b.x);
  const northTwo = sortedByY.slice(2, 4).sort((a, b) => a.x - b.x);
  return {
    sw: southTwo[0],
    se: southTwo[1],
    nw: northTwo[0],
    ne: northTwo[1],
  };
}

function makeBilinearMapper(corners: {
  sw: WorldPoint;
  se: WorldPoint;
  ne: WorldPoint;
  nw: WorldPoint;
}): (u: number, v: number) => WorldPoint {
  return (u: number, v: number): WorldPoint => {
    const x =
      (1 - u) * (1 - v) * corners.sw.x +
      u * (1 - v) * corners.se.x +
      u * v * corners.ne.x +
      (1 - u) * v * corners.nw.x;
    const y =
      (1 - u) * (1 - v) * corners.sw.y +
      u * (1 - v) * corners.se.y +
      u * v * corners.ne.y +
      (1 - u) * v * corners.nw.y;
    return { x, y };
  };
}

export function buildCampusDetails(world: CorridorWorld): CampusDetailData {
  const home =
    world.landmarks.find((lm) => lm.name === '名仕世家花苑') ??
    world.landmarks.find((lm) => lm.category === 'home');
  const school =
    world.landmarks.find((lm) => lm.name === '上海市七宝中学附属鑫都实验中学') ??
    world.landmarks.find((lm) => lm.category === 'school');
  const tianyuan =
    world.landmarks.find((lm) => lm.name.includes('田园高级中学')) ??
    world.landmarks.find((lm) => lm.category === 'campus');

  const schoolBuildingIds = new Set<number>();
  const schoolPitchIds = new Set<number>();

  const homeGreenbelts: WorldPoint[][] = [];
  const homeRoadPolylines: Array<{ points: WorldPoint[]; widthM: number }> = [];
  const homeFootpaths: WorldPoint[][] = [];
  const homeBuildings: CampusBuilding[] = [];
  const homeTrees: Array<{ x: number; y: number; r: number }> = [];
  let homeFountainCenter: WorldPoint | null = null;
  const homeFountainRadiusM = 10.5;

  const schoolGreenbelts: WorldPoint[][] = [];
  const schoolPlazas: WorldPoint[][] = [];
  const schoolWalkways: WorldPoint[][] = [];
  let schoolGrandstand: WorldPoint[] | null = null;
  const schoolTrees: Array<{ x: number; y: number; r: number }> = [];

  const tianyuanGreenbelts: WorldPoint[][] = [];
  const tianyuanPlazas: WorldPoint[][] = [];
  const tianyuanPonds: WorldPoint[][] = [];
  const tianyuanRoads: Array<{ points: WorldPoint[]; widthM: number }> = [];
  const tianyuanWalkways: WorldPoint[][] = [];
  let tianyuanTrackOval: WorldPoint[] | null = null;
  let tianyuanSoccerPitch: WorldPoint[] | null = null;
  const tianyuanBasketballCourts: WorldPoint[][] = [];
  let tianyuanGrandstand: WorldPoint[] | null = null;
  const tianyuanBuildings: CampusBuilding[] = [];
  const tianyuanTrees: Array<{ x: number; y: number; r: number }> = [];
  const tianyuanGates: CampusGateMarker[] = [];

  const microLabels: CampusMicroLabel[] = [];

  // =========================================================================
  // 1. 巴黎风情（名仕世家花苑 · 申北路566弄）
  // =========================================================================
  if (home && home.ring.length >= 4) {
    const corners = extractHomeCorners(home.ring);
    const q = makeBilinearMapper(corners);
    const quadRect = (u0: number, v0: number, u1: number, v1: number): WorldPoint[] => [
      q(u0, v0),
      q(u1, v0),
      q(u1, v1),
      q(u0, v1),
    ];

    // Perimeter & courtyard greenbelts aligned 1:1 to z=18 satellite imagery
    homeGreenbelts.push(
      quadRect(0.01, 0.04, 0.065, 0.96), // West Zhongchun Rd greenbelt
      quadRect(0.065, 0.96, 0.925, 0.99), // North Chunshentang riverside greenbelt
      quadRect(0.925, 0.04, 0.985, 0.96), // East boundary riverside buffer
      quadRect(0.40, 0.26, 0.55, 0.37), // Central French garden circular plaza lawn
      quadRect(0.11, 0.485, 0.90, 0.53), // Central E-W green axis
      quadRect(0.11, 0.145, 0.41, 0.175), // Courtyard strip SW
      quadRect(0.54, 0.145, 0.89, 0.175), // Courtyard strip SE
      quadRect(0.12, 0.725, 0.44, 0.765), // Courtyard strip NW
      quadRect(0.53, 0.735, 0.88, 0.775), // Courtyard strip NE
    );

    // Internal loop road, central N-S avenue & gate driveways
    homeRoadPolylines.push(
      {
        widthM: 4.8,
        points: [
          q(0.065, 0.06),
          q(0.92, 0.06),
          q(0.92, 0.96),
          q(0.065, 0.96),
          q(0.065, 0.06),
        ],
      },
      {
        widthM: 5.4,
        points: [
          { x: -648, y: 1760 }, // South Gate (申北路566弄)
          q(0.475, 0.06),
          q(0.48, 0.31),
          q(0.485, 0.51),
          q(0.49, 0.91),
        ],
      },
      {
        widthM: 4.8,
        points: [
          { x: -788, y: 1852 }, // West Gate
          q(0.065, 0.51),
          q(0.92, 0.515),
        ],
      },
    );

    // French garden cross & plaza walkways
    homeFootpaths.push(
      [q(0.40, 0.31), q(0.55, 0.31)],
      [q(0.42, 0.27), q(0.53, 0.36)],
      [q(0.42, 0.36), q(0.53, 0.27)],
      [q(0.11, 0.625), q(0.44, 0.625)],
      [q(0.53, 0.625), q(0.89, 0.625)],
    );

    homeFountainCenter = q(0.48, 0.31);

    const addBuilding = (
      id: string,
      kind: CampusBuilding['kind'],
      u0: number,
      v0: number,
      u1: number,
      v1: number,
      label?: string,
    ): void => {
      const ring = quadRect(u0, v0, u1, v1);
      const vm = (v0 + v1) / 2;
      homeBuildings.push({
        id,
        kind,
        label,
        ring,
        ridgeLine: [q(u0 + 0.01, vm), q(u1 - 0.01, vm)],
        center: polygonCentroid(ring),
      });
    };

    // 1:1 matched 2-column × 8-row parallel apartment blocks from z=18 satellite
    // West column (Rows 1..8 south to north)
    addBuilding('bf-res-1w', 'residential', 0.09, 0.075, 0.40, 0.14);
    addBuilding('bf-res-2w', 'residential', 0.09, 0.185, 0.41, 0.25);
    addBuilding('bf-res-3w', 'residential', 0.095, 0.30, 0.39, 0.365);
    addBuilding('bf-res-4w', 'residential', 0.10, 0.41, 0.41, 0.475);
    addBuilding('bf-res-5w', 'residential', 0.11, 0.545, 0.425, 0.61);
    addBuilding('bf-res-6w', 'residential', 0.11, 0.655, 0.44, 0.72);
    addBuilding('bf-res-7w', 'residential', 0.115, 0.77, 0.46, 0.835);
    addBuilding('bf-res-8w', 'residential', 0.12, 0.89, 0.46, 0.95);

    // East column (Rows 1..8 south to north)
    addBuilding('bf-res-1e', 'residential', 0.53, 0.075, 0.89, 0.145);
    addBuilding('bf-res-2e', 'residential', 0.53, 0.19, 0.905, 0.255);
    addBuilding('bf-res-3e', 'residential', 0.54, 0.305, 0.91, 0.37);
    addBuilding('bf-res-4e', 'residential', 0.51, 0.42, 0.90, 0.485);
    addBuilding('bf-res-5e', 'residential', 0.51, 0.55, 0.89, 0.615);
    addBuilding('bf-res-6e', 'residential', 0.52, 0.66, 0.89, 0.725);
    addBuilding('bf-res-7e', 'residential', 0.52, 0.78, 0.88, 0.845);
    addBuilding('bf-res-8e', 'residential', 0.52, 0.895, 0.87, 0.955, '物业会所');

    // Shenbei Rd street-front commercial strips & gatehouses
    addBuilding('bf-shop-w', 'commercial', 0.08, 0.01, 0.41, 0.045, '沿街商铺 · 北京华联');
    addBuilding('bf-shop-e', 'commercial', 0.53, 0.01, 0.87, 0.045);

    // Gatehouses
    addBuilding('bf-gate-s', 'gatehouse', 0.445, 0.008, 0.50, 0.052);
    addBuilding('bf-gate-w', 'gatehouse', 0.01, 0.475, 0.055, 0.54);

    // Deterministic tree canopies filtered against building roofs
    const treeUVs: Array<[number, number, number]> = [
      // West frontage (中春路)
      [0.035, 0.12, 4.0], [0.035, 0.24, 3.8], [0.035, 0.36, 4.2],
      [0.035, 0.60, 4.0], [0.035, 0.74, 4.2], [0.035, 0.88, 3.9],
      // North riverside (春申塘)
      [0.14, 0.975, 4.0], [0.28, 0.975, 4.2], [0.44, 0.975, 4.0],
      [0.60, 0.975, 4.2], [0.76, 0.975, 4.0], [0.88, 0.975, 3.8],
      // East riverside buffer
      [0.955, 0.16, 3.8], [0.955, 0.34, 4.0], [0.955, 0.52, 3.9], [0.955, 0.70, 4.0], [0.955, 0.86, 3.8],
      // Central French plaza & courtyard trees
      [0.42, 0.27, 3.1], [0.53, 0.27, 3.1], [0.42, 0.36, 3.1], [0.53, 0.36, 3.1],
      [0.24, 0.16, 2.9], [0.70, 0.165, 2.9], [0.24, 0.505, 3.0], [0.70, 0.51, 3.0],
      [0.24, 0.745, 2.9], [0.70, 0.75, 2.9], [0.24, 0.86, 2.8], [0.70, 0.87, 2.8],
    ];
    const homeAvoidPolys = homeBuildings.map((b) => b.ring);
    for (const [u, v, r] of treeUVs) {
      const pt = q(u, v);
      if (!homeAvoidPolys.some((poly) => distPointToPolygon(pt, poly) < 2.5)) {
        homeTrees.push({ x: pt.x, y: pt.y, r });
      }
    }

    const fountainPos = q(0.48, 0.31);
    const shopECenter = polygonCentroid(quadRect(0.53, 0.01, 0.87, 0.045));
    const clubCenter = polygonCentroid(quadRect(0.52, 0.895, 0.87, 0.955));
    microLabels.push(
      { text: '法式中央花园', x: fountainPos.x, y: fountainPos.y + 15, kind: 'garden' },
      { text: '沿街商铺', x: shopECenter.x, y: shopECenter.y, kind: 'facility' },
      { text: '物业会所', x: clubCenter.x, y: clubCenter.y, kind: 'facility' },
    );
  }

  // =========================================================================
  // 2. 七宝鑫都（上海市七宝中学附属鑫都实验中学 · 联农路626号）
  // =========================================================================
  if (school && school.ring.length >= 4) {
    const schoolBuildings: Array<{ id: number; ring: WorldPoint[]; center: WorldPoint; area: number }> = [];
    for (const b of world.buildings) {
      const c = polygonCentroid(b.ring);
      if (isPointInPolygon(c, school.ring)) {
        schoolBuildingIds.add(b.id);
        // Approximate area via bbox for label classification
        const xs = b.ring.map((p) => p.x);
        const ys = b.ring.map((p) => p.y);
        const area = (Math.max(...xs) - Math.min(...xs)) * (Math.max(...ys) - Math.min(...ys));
        schoolBuildings.push({ id: b.id, ring: b.ring, center: c, area });
      }
    }

    const schoolPitches: Array<{ id: number; sport: string; ring: WorldPoint[]; center: WorldPoint }> = [];
    for (const p of world.pitches) {
      if (isPointInPolygon(p.center, school.ring)) {
        schoolPitchIds.add(p.id);
        schoolPitches.push(p);
      }
    }

    // Bilinear campus mapper anchored to real OSM WAY 1066289851 corners
    const sCorners = {
      sw: { x: 505, y: -1560 },
      se: { x: 685, y: -1483 },
      ne: { x: 574, y: -1203 },
      nw: { x: 374, y: -1276 },
    };
    const sq = makeBilinearMapper(sCorners);
    const sRect = (u0: number, v0: number, u1: number, v1: number): WorldPoint[] => [
      sq(u0, v0),
      sq(u1, v0),
      sq(u1, v1),
      sq(u0, v1),
    ];

    // Perimeter greenbelts & U-wing courtyard garden pockets matched to z=18 satellite
    schoolGreenbelts.push(
      // West Zhongchun Rd buffer strip (NW -> SW)
      [
        { x: 380, y: -1282 },
        { x: 398, y: -1289 },
        { x: 515, y: -1546 },
        { x: 506, y: -1553 },
      ],
      // South-West Liannong Rd frontage lawn (west of gate)
      [
        { x: 514, y: -1551 },
        { x: 582, y: -1521 },
        { x: 576, y: -1508 },
        { x: 520, y: -1536 },
      ],
      // South-East Liannong Rd frontage lawn (east of gate)
      [
        { x: 612, y: -1508 },
        { x: 678, y: -1480 },
        { x: 672, y: -1468 },
        { x: 606, y: -1496 },
      ],
      // Inner teaching-wing courtyard lawn pockets visible in z=18 satellite
      sRect(0.22, 0.14, 0.38, 0.24),
      sRect(0.62, 0.17, 0.84, 0.28),
      sRect(0.58, 0.36, 0.74, 0.44),
    );

    // Entrance & flag-raising square (升旗广场) inside Liannong Rd Gate
    schoolPlazas.push([
      { x: 576, y: -1512 },
      { x: 610, y: -1497 },
      { x: 594, y: -1462 },
      { x: 560, y: -1477 },
    ]);

    // Grandstand canopy along east sideline of running track (aligned 1:1 to satellite u: 0.435..0.48, v: 0.475..0.605)
    schoolGrandstand = sRect(0.435, 0.475, 0.48, 0.605);

    // Campus internal walkways connecting gate -> plaza -> teaching wings -> track -> north buildings
    schoolWalkways.push(
      [
        { x: 595, y: -1522 }, // 联农路校门
        { x: 582, y: -1492 }, // 升旗广场中心
        { x: 570, y: -1465 }, // 中庭枢纽
        { x: 540, y: -1440 }, // 行政楼北侧通道
        { x: 522, y: -1392 }, // 东侧环道
        { x: 515, y: -1336 }, // 北楼南侧通道
      ],
      [
        { x: 570, y: -1465 },
        { x: 612, y: -1446 }, // 通向主教学楼中庭
      ],
      [
        { x: 540, y: -1440 },
        { x: 510, y: -1432 }, // 通向田径场看台
      ],
      [
        { x: 515, y: -1336 },
        { x: 460, y: -1312 }, // 通向体育馆
      ],
    );

    // Labels for each real OSM school building (identified by known OSM ID or geometry)
    for (const b of schoolBuildings) {
      let label = '';
      if (b.id === 1066289854) label = '主教学楼';
      else if (b.id === 1066289852) label = '行政综合楼';
      else if (b.id === 1066289853) label = '实验艺体楼';
      else if (b.id === 1066289855) label = '报告厅';
      else if (b.id === 1066289858) label = '北教学楼';
      else if (b.id === 1066289859) label = '体育馆';
      else if (b.area > 1200) label = '教学楼';
      if (label) {
        microLabels.push({ text: label, x: b.center.x, y: b.center.y, kind: 'academic' });
      }
    }

    // Labels for sports facilities
    const soccer = schoolPitches.find((p) => p.sport === 'soccer');
    const track = schoolPitches.find((p) => p.id === 1066289856) ?? soccer;
    if (track) {
      microLabels.push({ text: '田径场 · 足球场', x: track.center.x, y: track.center.y, kind: 'sports' });
    }
    const bball = schoolPitches.find((p) => p.id === 1066289857) ?? schoolPitches.find((p) => p.sport === 'basketball');
    if (bball) {
      microLabels.push({ text: '室外球场', x: bball.center.x, y: bball.center.y, kind: 'sports' });
    }
    microLabels.push({ text: '升旗广场', x: 585, y: -1502, kind: 'academic' });

    // Campus trees filtered so they never overlap any real building or pitch
    const candidateTrees: Array<{ x: number; y: number; r: number }> = [];
    // West Zhongchun Rd avenue trees
    for (let i = 0; i <= 11; i++) {
      const t = i / 11;
      candidateTrees.push({
        x: 392 + t * (506 - 392),
        y: -1296 + t * (-1536 - -1296),
        r: i % 2 === 0 ? 4.2 : 3.7,
      });
    }
    // South Liannong Rd trees
    for (const [x, y, r] of [
      [525, -1542, 4.0], [546, -1532, 3.8], [567, -1522, 4.1],
      [622, -1498, 4.0], [644, -1488, 3.8], [666, -1478, 4.1],
    ]) {
      candidateTrees.push({ x, y, r });
    }
    // North & East edge campus trees
    for (const [x, y, r] of [
      [410, -1258, 3.8], [440, -1248, 4.0], [472, -1236, 3.9], [545, -1220, 4.2],
      [615, -1285, 3.8], [635, -1330, 4.0], [652, -1370, 3.9], [668, -1420, 3.8],
      [536, -1424, 3.0], [552, -1416, 3.0], [462, -1462, 3.3], [435, -1425, 3.2],
    ]) {
      candidateTrees.push({ x, y, r });
    }

    const avoidPolys = [
      ...schoolBuildings.map((b) => b.ring),
      ...schoolPitches.map((p) => p.ring),
    ];
    for (const tree of candidateTrees) {
      if (!isPointInPolygon(tree, school.ring)) continue;
      const tooClose = avoidPolys.some((poly) => distPointToPolygon(tree, poly) < 3.5);
      if (!tooClose) {
        schoolTrees.push(tree);
      }
    }
  }

  // =========================================================================
  // 3. 北外田园（北京外国语大学附属上海闵行田园高级中学 · 都莲路62号）
  // =========================================================================
  if (tianyuan && tianyuan.ring.length >= 4) {
    // Anchored to real OSM WAY 1323815452 corners (with virtual SE corner accounting for chamfer)
    const tCorners = {
      sw: { x: 2491, y: 2240 },
      se: { x: 2669, y: 2302 },
      ne: { x: 2570, y: 2531 },
      nw: { x: 2409, y: 2476 },
    };
    const tq = makeBilinearMapper(tCorners);
    const tRect = (u0: number, v0: number, u1: number, v1: number): WorldPoint[] => [
      tq(u0, v0),
      tq(u1, v0),
      tq(u1, v1),
      tq(u0, v1),
    ];

    // Perimeter & campus greenbelts + Courtyard lawns aligned 1:1 to z=18 satellite
    tianyuanGreenbelts.push(
      tRect(0.015, 0.04, 0.055, 0.96), // West Dulian Rd frontage greenbelt
      tRect(0.055, 0.015, 0.93, 0.055), // South Meizhou Rd frontage
      tRect(0.055, 0.965, 0.95, 0.99), // North boundary buffer
      tRect(0.14, 0.06, 0.44, 0.21), // South-West Central Great Lawn (中央大草坪)
      tRect(0.18, 0.34, 0.44, 0.44), // South-Middle Teaching courtyard garden
      tRect(0.18, 0.57, 0.42, 0.65), // North-Middle Teaching courtyard garden
    );

    // Ornamental courtyard water pond inside Teaching courtyard
    tianyuanPonds.push(tRect(0.24, 0.36, 0.36, 0.42));

    // West Main Gate plaza (都莲路62号) & South gate entrance plaza
    tianyuanPlazas.push(
      tRect(0.055, 0.46, 0.13, 0.56), // 西侧主校门迎宾广场
      tRect(0.47, 0.60, 0.56, 0.68), // 钟楼广场
      tRect(0.65, 0.02, 0.71, 0.10), // 南门梅州路入口广场
    );

    // Internal campus roads aligned 1:1 to satellite N-S axis (u ~ 0.45) & service drives
    tianyuanRoads.push(
      {
        widthM: 4.6,
        points: [
          tq(0.01, 0.505), // 主校门(都莲路62号)
          tq(0.11, 0.505),
        ],
      },
      {
        widthM: 4.4,
        points: [
          tq(0.075, 0.06),
          tq(0.075, 0.95),
          tq(0.455, 0.95),
          tq(0.455, 0.06),
          tq(0.075, 0.06),
        ],
      },
      {
        widthM: 4.0,
        points: [
          tq(0.455, 0.83),
          tq(0.55, 0.83),
        ],
      },
      {
        widthM: 4.2,
        points: [
          tq(0.68, 0.01), // 南门(梅州路)
          tq(0.68, 0.18),
        ],
      },
    );

    // Covered walkways (风雨连廊) & courtyard paths
    tianyuanWalkways.push(
      [tq(0.14, 0.29), tq(0.14, 0.70)], // West covered corridor connecting teaching wings
      [tq(0.28, 0.21), tq(0.28, 0.34)],
      [tq(0.28, 0.44), tq(0.28, 0.57)],
      [tq(0.455, 0.50), tq(0.48, 0.50)], // Walk from N-S road to Grandstand
      [tq(0.455, 0.64), tq(0.51, 0.64)], // Walk to Clock Tower
    );

    // East Stadium running track oval (u: 0.525..0.935, v: 0.205..0.765 in satellite)
    const ovalPts: WorldPoint[] = [];
    const uC = 0.73;
    const vC = 0.485;
    const uRad = 0.205;
    const vStraight = 0.14;
    const vCap = 0.14;
    const steps = 12;
    for (let i = 0; i <= steps; i++) {
      const ang = Math.PI * (i / steps); // 0 -> PI (top arc)
      ovalPts.push(tq(uC + Math.cos(ang) * uRad, vC + vStraight + Math.sin(ang) * vCap));
    }
    for (let i = 0; i <= steps; i++) {
      const ang = Math.PI + Math.PI * (i / steps); // PI -> 2PI (bottom arc)
      ovalPts.push(tq(uC + Math.cos(ang) * uRad, vC - vStraight + Math.sin(ang) * vCap));
    }
    tianyuanTrackOval = ovalPts;

    // Inner soccer pitch & west-side white grandstand
    tianyuanSoccerPitch = tRect(0.605, 0.30, 0.855, 0.67);
    tianyuanGrandstand = tRect(0.475, 0.41, 0.53, 0.57);

    // Outdoor basketball/sports courts (North of track & South of track)
    tianyuanBasketballCourts.push(
      tRect(0.56, 0.78, 0.69, 0.87),
      tRect(0.70, 0.78, 0.83, 0.87),
      tRect(0.48, 0.055, 0.56, 0.18),
      tRect(0.57, 0.055, 0.65, 0.18),
    );

    const addTyBuilding = (
      id: string,
      kind: CampusBuilding['kind'],
      u0: number,
      v0: number,
      u1: number,
      v1: number,
      opts?: {
        label?: string;
        ridge?: 'h' | 'v';
        skylight?: boolean;
        trusses?: number;
        cross?: boolean;
        heightScale?: number;
      },
    ): void => {
      const ring = tRect(u0, v0, u1, v1);
      const um = (u0 + u1) / 2;
      const vm = (v0 + v1) / 2;
      const building: CampusBuilding = {
        id,
        kind,
        label: opts?.label,
        ring,
        heightScale: opts?.heightScale,
        center: polygonCentroid(ring),
      };
      if (opts?.ridge === 'h') {
        building.ridgeLine = [tq(u0 + 0.01, vm), tq(u1 - 0.01, vm)];
      } else if (opts?.ridge === 'v') {
        building.ridgeLine = [tq(um, v0 + 0.01), tq(um, v1 - 0.01)];
      }
      if (opts?.skylight) {
        const du = (u1 - u0) * 0.22;
        const dv = (v1 - v0) * 0.24;
        building.skylightRing = tRect(u0 + du, v0 + dv, u1 - du, v1 - dv);
      }
      if (opts?.trusses && opts.trusses > 0) {
        building.trussLines = [];
        for (let i = 1; i <= opts.trusses; i++) {
          const uu = u0 + ((u1 - u0) * i) / (opts.trusses + 1);
          building.trussLines.push([tq(uu, v0 + 0.006), tq(uu, v1 - 0.006)]);
        }
      }
      if (opts?.cross) {
        building.crossLines = [
          [tq(u0, v0), tq(u1, v1)],
          [tq(u1, v0), tq(u0, v1)],
        ];
      }
      tianyuanBuildings.push(building);
    };

    // West Half: 3 parallel Academic & Lab Wings + West Connecting Corridor + NW 10-Story White-Roof Dormitory
    addTyBuilding('ty-teach-north', 'academic', 0.11, 0.65, 0.41, 0.76, { label: '北教学楼 · 图书中心', ridge: 'h' });
    addTyBuilding('ty-teach-mid', 'academic', 0.15, 0.45, 0.44, 0.56, { label: '中教学楼 · 行政楼', ridge: 'h' });
    addTyBuilding('ty-teach-south', 'academic', 0.14, 0.22, 0.48, 0.33, { label: '南教学楼 · 实验科创', ridge: 'h' });
    addTyBuilding('ty-corridor-w', 'academic', 0.095, 0.36, 0.165, 0.65, { ridge: 'v' });

    // NW 10-Story White-Roof Dormitory
    addTyBuilding('ty-dorm-nw', 'dormitory', 0.08, 0.86, 0.41, 0.96, {
      label: '十层学生宿舍',
      ridge: 'h',
      heightScale: 1.55,
    });

    // NE Indoor Gymnasium with prominent central skylight atrium (u: 0.48..0.81, v: 0.87..0.99)
    addTyBuilding('ty-gym', 'gym', 0.48, 0.87, 0.81, 0.985, {
      label: '室内体育馆',
      skylight: true,
      trusses: 5,
      heightScale: 1.25,
    });

    // SE Dining & Auditorium Building (u: 0.72..0.95, v: 0.03..0.14)
    addTyBuilding('ty-dining', 'dining', 0.72, 0.035, 0.95, 0.14, { label: '学生食堂 · 报告厅', ridge: 'h' });

    // White Clock / Arts Pavilion beside west track sideline (u: 0.50..0.56, v: 0.61..0.67)
    addTyBuilding('ty-clock-tower', 'tower', 0.50, 0.61, 0.56, 0.67, {
      label: '钟楼',
      cross: true,
      heightScale: 1.45,
    });

    // West Red Main Gatehouse (都莲路62号) & South Meizhou Rd Gatehouse
    addTyBuilding('ty-gate-west', 'gatehouse', 0.01, 0.475, 0.06, 0.54);
    addTyBuilding('ty-gate-south', 'gatehouse', 0.655, 0.008, 0.705, 0.035);

    // Gates (offset Main West Gate badge left onto 都莲路 so buildings stay clear)
    const mainGatePt = tq(0.01, 0.505);
    const southGatePt = tq(0.68, 0.01);
    tianyuanGates.push(
      { label: '主校门(都莲路62号)', x: mainGatePt.x, y: mainGatePt.y, accent: '#dc2626', dx: -135, dy: -8 },
      { label: '南门(梅州路)', x: southGatePt.x, y: southGatePt.y, accent: '#a855f7', dx: -26, dy: 14 },
    );

    // Campus trees filtered to avoid buildings & sports areas
    const tCandidates: Array<{ x: number; y: number; r: number }> = [];
    for (let i = 0; i <= 10; i++) {
      const v = 0.06 + (0.88 * i) / 10;
      const pt = tq(0.035, v);
      if (Math.abs(v - 0.505) > 0.05) {
        tCandidates.push({ x: pt.x, y: pt.y, r: i % 2 === 0 ? 4.0 : 3.5 });
      }
    }
    for (let i = 0; i <= 8; i++) {
      const u = 0.08 + (0.82 * i) / 8;
      const pS = tq(u, 0.035);
      const pN = tq(u, 0.975);
      tCandidates.push({ x: pS.x, y: pS.y, r: 3.6 });
      tCandidates.push({ x: pN.x, y: pN.y, r: 3.6 });
    }
    for (const [u, v, r] of [
      [0.20, 0.14, 3.2], [0.36, 0.14, 3.2], [0.22, 0.39, 3.0], [0.38, 0.39, 3.0],
      [0.22, 0.61, 3.0], [0.36, 0.61, 3.0], [0.95, 0.35, 3.4], [0.95, 0.65, 3.4],
    ]) {
      const pt = tq(u, v);
      tCandidates.push({ x: pt.x, y: pt.y, r });
    }

    const tAvoidPolys: WorldPoint[][] = [
      ...tianyuanBuildings.map((b) => b.ring),
      ...tianyuanBasketballCourts,
      ...(tianyuanTrackOval ? [tianyuanTrackOval] : []),
    ];
    for (const tr of tCandidates) {
      if (!isPointInPolygon(tr, tianyuan.ring)) continue;
      if (!tAvoidPolys.some((poly) => distPointToPolygon(tr, poly) < 2.5)) {
        tianyuanTrees.push(tr);
      }
    }

    // Micro-labels for all major Tianyuan buildings & zones
    for (const b of tianyuanBuildings) {
      if (!b.label) continue;
      microLabels.push({
        text: b.label,
        x: b.center.x,
        y: b.center.y,
        kind: b.kind === 'gym' ? 'sports' : b.kind === 'dormitory' || b.kind === 'dining' ? 'facility' : 'academic',
      });
    }
    const tyTrackCenter = tq(0.73, 0.485);
    const tyBballCenter = tq(0.695, 0.825);
    const tyLawnCenter = tq(0.29, 0.135);
    microLabels.push(
      { text: '田径场 · 足球场', x: tyTrackCenter.x, y: tyTrackCenter.y, kind: 'sports' },
      { text: '室外球场', x: tyBballCenter.x, y: tyBballCenter.y, kind: 'sports' },
      { text: '中央大草坪', x: tyLawnCenter.x, y: tyLawnCenter.y, kind: 'garden' },
    );
  }

  return {
    homeId: home?.id ?? null,
    schoolId: school?.id ?? null,
    tianyuanId: tianyuan?.id ?? null,
    schoolBuildingIds,
    schoolPitchIds,
    homeGreenbelts,
    homeRoadPolylines,
    homeFootpaths,
    homeFountainCenter,
    homeFountainRadiusM,
    homeBuildings,
    homeTrees,
    schoolGreenbelts,
    schoolPlazas,
    schoolWalkways,
    schoolGrandstand,
    schoolTrees,
    tianyuanGreenbelts,
    tianyuanPlazas,
    tianyuanPonds,
    tianyuanRoads,
    tianyuanWalkways,
    tianyuanTrackOval,
    tianyuanSoccerPitch,
    tianyuanBasketballCourts,
    tianyuanGrandstand,
    tianyuanBuildings,
    tianyuanTrees,
    tianyuanGates,
    microLabels,
  };
}
