import type {
  AmbientVehicle,
  BasemapMode,
  BusAgent,
  CameraPresetId,
  CorridorWorld,
  LayerVisibility,
  OrientationMode,
  PedestrianAgent,
  RouteGeometry,
  SignalIntersection,
  SignalPhase,
  TrainAgent,
  WeatherApiResponse,
  WorldPalette,
  WorldPitch,
  WorldPoint,
  WorldStop
} from '../types/bus';
import { buildCampusDetails, type CampusDetailData } from '../world/campusDetails';
import { drawAmbientTraffic, drawBuses } from './busRenderer';
import { drawPedestrians } from './pedestrianRenderer';
import { drawRailCanopies, drawRailStations, drawTrains, drawRailTracks } from './railRenderer';
import { GoogleTileLayer } from './tileLayer';

const MIN_ZOOM = 0.08;
const MAX_ZOOM = 6.5;

const KEY_STOP_NAMES = new Set<string>([
  '中春路沁春路',
  '中春路申北路',
  '申北路中春路',
  '春光路申北路',
  '春光路申富路',
  '金都路春光路',
  '金都路春中路',
  '中春路银都路',
  '中春路金都路',
  '中春路申南路',
  '中春路光华路',
  '中春路颛兴路',
  '中春路联农路',
  '中春路鑫都路',
  '鑫都城',
  '莘庄地铁站(南广场)',
  '莘庄地铁站南广场',
  '莘庄地铁站(北广场)',
  '沪闵路春申路',
  '沪闵路银都路',
  '沪闵路贵都路',
  '沪闵路颛桥',
  '春申路沪闵路',
  '银都路沪闵路',
  '莘建东路宝城路'
]);

const COMMUTE_STOP_NAMES = new Set<string>(['中春路申北路', '中春路联农路']);

interface RainDrop {
  x: number;
  y: number;
  len: number;
  speed: number;
  alpha: number;
}

interface WorldBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

interface ScreenRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface CachedUrbanBuilding {
  id: number;
  ring: WorldPoint[];
  bounds: WorldBounds;
  cx: number;
  cy: number;
  spanX: number;
  spanY: number;
  tier: 1 | 2 | 3;
  shadowOffset: number;
  fillPath: Path2D;
  shadowPath: Path2D;
  isSchool: boolean;
}

interface MicroLifeAgent {
  x: number;
  y: number;
  rx: number;
  ry: number;
  speed: number;
  phase: number;
  color: string;
}

function boundsIntersect(a: WorldBounds, b: WorldBounds, margin = 0): boolean {
  return (
    a.maxX >= b.minX - margin &&
    a.minX <= b.maxX + margin &&
    a.maxY >= b.minY - margin &&
    a.minY <= b.maxY + margin
  );
}

function buildRingPath2D(ring: WorldPoint[], offsetX = 0, offsetY = 0): Path2D {
  const path = new Path2D();
  if (ring.length === 0) return path;
  path.moveTo(ring[0].x + offsetX, ring[0].y + offsetY);
  for (let i = 1; i < ring.length; i += 1) {
    path.lineTo(ring[i].x + offsetX, ring[i].y + offsetY);
  }
  path.closePath();
  return path;
}

interface UniqueStopRender {
  key: string;
  name: string;
  x: number;
  y: number;
  isCommute: boolean;
  isKey: boolean;
  hasSouth: boolean;
  hasNorth: boolean;
  colors: string[];
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function roundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function tracePolyline(ctx: CanvasRenderingContext2D, points: WorldPoint[], close = false): void {
  if (points.length === 0) return;
  ctx.beginPath();
  ctx.moveTo(points[0].x, points[0].y);
  for (let i = 1; i < points.length; i += 1) {
    ctx.lineTo(points[i].x, points[i].y);
  }
  if (close) ctx.closePath();
}

function offsetPolyline(points: WorldPoint[], offsetMeters: number): WorldPoint[] {
  if (Math.abs(offsetMeters) < 0.05 || points.length < 2) return points;
  const out: WorldPoint[] = [];
  for (let i = 0; i < points.length; i += 1) {
    const prev = points[Math.max(0, i - 1)];
    const next = points[Math.min(points.length - 1, i + 1)];
    const dx = next.x - prev.x;
    const dy = next.y - prev.y;
    const len = Math.hypot(dx, dy) || 1;
    // Right-hand normal relative to direction of travel
    const nx = dy / len;
    const ny = -dx / len;
    out.push({
      x: points[i].x + nx * offsetMeters,
      y: points[i].y + ny * offsetMeters
    });
  }
  return out;
}

export class CorridorRenderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly world: CorridorWorld;

  private width = 1280;
  private height = 720;
  private dpr = 1;

  private orientation: OrientationMode = 'vertical';
  private camX = 0;
  private camY = 0;
  private zoom = 0.25;
  private targetX = 0;
  private targetY = 0;
  private targetZoom = 0.25;

  private walkAnimPhase = 0;
  private rainDrops: RainDrop[] = [];
  private readonly clouds: Array<{ x: number; y: number; r: number; speed: number; alpha: number }> = [];
  private readonly uniqueStops: UniqueStopRender[];
  private readonly roadLabels: Array<{ name: string; x: number; y: number }>;
  private readonly overviewBox: { minX: number; maxX: number; minY: number; maxY: number };
  private readonly campusDetails: CampusDetailData;
  private readonly cachedBuildings: CachedUrbanBuilding[];
  private readonly microLifeAgents: MicroLifeAgent[];
  private placedLabelRects: ScreenRect[] = [];
  private readonly tileLayer = new GoogleTileLayer();
  private basemapMode: BasemapMode = 'diorama';

  constructor(canvas: HTMLCanvasElement, world: CorridorWorld) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('无法获取 2D Canvas 上下文');
    }
    this.ctx = ctx;
    this.world = world;

    this.overviewBox = this.computeOverviewBox();
    this.uniqueStops = this.collectUniqueStops();
    this.roadLabels = this.collectRoadLabels();
    this.campusDetails = buildCampusDetails(world);
    this.cachedBuildings = this.buildCachedBuildings();
    this.microLifeAgents = this.buildCampusMicroLifeAgents();
    this.initRainDrops(140);
    for (let i = 0; i < 10; i += 1) {
      this.clouds.push({
        x: -1800 + ((i * 613) % 5200),
        y: -2200 + ((i * 887) % 5400),
        r: 210 + (i % 4) * 65,
        speed: 4.5 + (i % 3) * 2.2,
        alpha: 0.035 + (i % 3) * 0.01,
      });
    }

    this.resize();
    this.setPreset('overview');
    this.camX = this.targetX;
    this.camY = this.targetY;
    this.zoom = this.targetZoom;
  }

  private buildCachedBuildings(): CachedUrbanBuilding[] {
    const out: CachedUrbanBuilding[] = [];
    const schoolIds = this.campusDetails.schoolBuildingIds;
    for (const b of this.world.buildings) {
      if (b.ring.length < 3) continue;
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const p of b.ring) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
      if (!Number.isFinite(minX)) continue;
      const spanX = maxX - minX;
      const spanY = maxY - minY;
      const area = spanX * spanY;
      const tier: 1 | 2 | 3 = area > 1600 ? 3 : area > 550 ? 2 : 1;
      const shadowOffset = tier === 3 ? 8.5 : tier === 2 ? 5.8 : 3.5;
      out.push({
        id: b.id,
        ring: b.ring,
        bounds: { minX, maxX, minY, maxY },
        cx: (minX + maxX) * 0.5,
        cy: (minY + maxY) * 0.5,
        spanX,
        spanY,
        tier,
        shadowOffset,
        fillPath: buildRingPath2D(b.ring, 0, 0),
        shadowPath: buildRingPath2D(b.ring, shadowOffset, -shadowOffset),
        isSchool: schoolIds.has(b.id),
      });
    }
    return out;
  }

  private buildCampusMicroLifeAgents(): MicroLifeAgent[] {
    const agents: MicroLifeAgent[] = [];
    const paletteColors = ['#38bdf8', '#f59e0b', '#10b981', '#ec4899', '#6366f1'];
    const cd = this.campusDetails;

    // 巴黎风情 French fountain plaza strollers
    if (cd.homeFountainCenter) {
      for (let i = 0; i < 12; i += 1) {
        const ang = (i / 12) * Math.PI * 2;
        const rad = 11 + (i % 3) * 5;
        agents.push({
          x: cd.homeFountainCenter.x + Math.cos(ang) * rad,
          y: cd.homeFountainCenter.y + Math.sin(ang) * rad,
          rx: 2.5 + (i % 3),
          ry: 2.2 + (i % 2),
          speed: 0.7 + (i % 4) * 0.25,
          phase: i * 0.8,
          color: paletteColors[i % paletteColors.length],
        });
      }
    }

    // 七宝鑫都 track & 升旗广场 students
    for (let i = 0; i < 10; i += 1) {
      agents.push({
        x: 584 + Math.cos(i * 1.1) * 14,
        y: -1488 + Math.sin(i * 1.1) * 12,
        rx: 2.6,
        ry: 2.0,
        speed: 0.8 + (i % 3) * 0.25,
        phase: i * 0.9,
        color: '#2563eb',
      });
    }
    for (const pitch of this.world.pitches) {
      if (!cd.schoolPitchIds.has(pitch.id) || pitch.sport !== 'soccer') continue;
      for (let i = 0; i < 12; i += 1) {
        agents.push({
          x: pitch.center.x + ((i % 4) - 1.5) * 10,
          y: pitch.center.y + (Math.floor(i / 4) - 1) * 16,
          rx: 3.4,
          ry: 3.0,
          speed: 1.1 + (i % 4) * 0.3,
          phase: i * 0.7,
          color: i % 2 === 0 ? '#ef4444' : '#f59e0b',
        });
      }
    }

    // 北外田园 soccer field & 中央大草坪 students
    if (cd.tianyuanSoccerPitch && cd.tianyuanSoccerPitch.length >= 4) {
      const cx = cd.tianyuanSoccerPitch.reduce((s, p) => s + p.x, 0) / cd.tianyuanSoccerPitch.length;
      const cy = cd.tianyuanSoccerPitch.reduce((s, p) => s + p.y, 0) / cd.tianyuanSoccerPitch.length;
      for (let i = 0; i < 14; i += 1) {
        agents.push({
          x: cx + ((i % 4) - 1.5) * 11,
          y: cy + (Math.floor(i / 4) - 1.2) * 15,
          rx: 3.5,
          ry: 3.2,
          speed: 1.1 + (i % 4) * 0.28,
          phase: i * 0.65,
          color: i % 2 === 0 ? '#7c3aed' : '#0284c7',
        });
      }
    }
    for (const gb of cd.tianyuanGreenbelts.slice(3, 5)) {
      if (gb.length < 3) continue;
      const cx = gb.reduce((s, p) => s + p.x, 0) / gb.length;
      const cy = gb.reduce((s, p) => s + p.y, 0) / gb.length;
      for (let i = 0; i < 6; i += 1) {
        agents.push({
          x: cx + (i - 2.5) * 7,
          y: cy + ((i % 2) - 0.5) * 6,
          rx: 2.4,
          ry: 2.0,
          speed: 0.7 + (i % 3) * 0.2,
          phase: i * 1.1,
          color: paletteColors[(i + 2) % paletteColors.length],
        });
      }
    }

    return agents;
  }

  private getViewportBounds(marginMeters = 0): WorldBounds {
    const halfSpanX = (this.orientation === 'vertical' ? this.width : this.height) / (2 * this.zoom) + marginMeters;
    const halfSpanY = (this.orientation === 'vertical' ? this.height : this.width) / (2 * this.zoom) + marginMeters;
    return {
      minX: this.camX - halfSpanX,
      maxX: this.camX + halfSpanX,
      minY: this.camY - halfSpanY,
      maxY: this.camY + halfSpanY,
    };
  }

  private worldToScreen(wx: number, wy: number): { x: number; y: number } {
    const dx = (wx - this.camX) * this.zoom;
    const dy = -(wy - this.camY) * this.zoom;
    if (this.orientation === 'horizontal') {
      return { x: this.width / 2 + dy, y: this.height / 2 - dx };
    }
    return { x: this.width / 2 + dx, y: this.height / 2 + dy };
  }

  private tryReserveLabelRect(
    wx: number,
    wy: number,
    relX: number,
    relY: number,
    w: number,
    h: number,
    force = false,
    pad = 3,
  ): boolean {
    const sp = this.worldToScreen(wx, wy);
    const rect: ScreenRect = {
      x: sp.x + relX,
      y: sp.y + relY,
      w,
      h,
    };
    if (!force) {
      if (rect.y < 82 || rect.y + rect.h > this.height - 26 || rect.x < 6 || rect.x + rect.w > this.width - 6) {
        return false;
      }
      for (const p of this.placedLabelRects) {
        if (
          rect.x < p.x + p.w + pad &&
          rect.x + rect.w + pad > p.x &&
          rect.y < p.y + p.h + pad &&
          rect.y + rect.h + pad > p.y
        ) {
          return false;
        }
      }
    }
    this.placedLabelRects.push(rect);
    return true;
  }

  private computeOverviewBox(): { minX: number; maxX: number; minY: number; maxY: number } {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;

    for (const lm of this.world.landmarks) {
      if (lm.category === 'home' || lm.category === 'school') {
        minX = Math.min(minX, lm.center.x - 280);
        maxX = Math.max(maxX, lm.center.x + 280);
        minY = Math.min(minY, lm.center.y - 280);
        maxY = Math.max(maxY, lm.center.y + 280);
      }
    }

    for (const route of this.world.routes) {
      if (route.role !== 'primary') continue;
      for (const s of route.stops) {
        if (KEY_STOP_NAMES.has(s.name)) {
          minX = Math.min(minX, s.x - 160);
          maxX = Math.max(maxX, s.x + 160);
          minY = Math.min(minY, s.y - 160);
          maxY = Math.max(maxY, s.y + 160);
        }
      }
    }

    for (const st of this.world.railStations) {
      if (st.isHub || st.name === '春申路' || st.name === '银都路') {
        minX = Math.min(minX, st.x - 280);
        maxX = Math.max(maxX, st.x + 280);
        minY = Math.min(minY, st.y - 240);
        maxY = Math.max(maxY, st.y + 240);
      }
    }

    if (!Number.isFinite(minX)) {
      return { ...this.world.bounds };
    }
    return { minX, maxX, minY, maxY };
  }

  private collectUniqueStops(): UniqueStopRender[] {
    const buckets = new Map<string, UniqueStopRender>();
    for (const route of this.world.routes) {
      for (const stop of route.stops) {
        this.mergeStop(buckets, stop, route);
      }
    }
    return [...buckets.values()];
  }

  private mergeStop(
    buckets: Map<string, UniqueStopRender>,
    stop: WorldStop,
    route: RouteGeometry
  ): void {
    // Group directional stop pairs within ~55m under a spatial bucket if same name
    const gx = Math.round(stop.x / 65);
    const gy = Math.round(stop.y / 65);
    const key = `${stop.name}:${gx}:${gy}`;
    const existing = buckets.get(key);
    if (existing) {
      if (!existing.colors.includes(route.color)) {
        existing.colors.push(route.color);
      }
      if (route.role === 'primary') {
        if (route.direction === 'south') existing.hasSouth = true;
        else existing.hasNorth = true;
      }
      return;
    }
    buckets.set(key, {
      key,
      name: stop.name,
      x: stop.x,
      y: stop.y,
      isCommute: COMMUTE_STOP_NAMES.has(stop.name),
      isKey: KEY_STOP_NAMES.has(stop.name),
      hasSouth: route.role === 'primary' && route.direction === 'south',
      hasNorth: route.role === 'primary' && route.direction === 'north',
      colors: [route.color]
    });
  }

  private collectRoadLabels(): Array<{ name: string; x: number; y: number }> {
    const wanted = new Set([
      '中春路',
      '申北路',
      '春光路',
      '金都路',
      '银都路',
      '申南路',
      '光华路',
      '颛兴路',
      '联农路',
      '鑫都路',
      '沪闵路',
      '春申路',
      '莘建东路',
      '莘朱路',
      '都市路',
      '都庄路',
      '梅州路',
      '绿莲路',
      '都会路'
    ]);
    const seen = new Set<string>();
    const out: Array<{ name: string; x: number; y: number }> = [];
    for (const road of this.world.roads) {
      if (!road.name || !wanted.has(road.name) || seen.has(road.name)) continue;
      if (road.points.length < 2) continue;
      const mid = road.points[Math.floor(road.points.length / 2)];
      // Keep labels near expanded corridor (including eastern Tianyuan campus)
      if (Math.abs(mid.x) > 3200 || mid.y < -2800 || mid.y > 5400) continue;
      seen.add(road.name);
      out.push({ name: road.name, x: mid.x, y: mid.y });
    }
    return out;
  }

  private initRainDrops(count: number): void {
    this.rainDrops = [];
    for (let i = 0; i < count; i += 1) {
      this.rainDrops.push({
        x: Math.random(),
        y: Math.random(),
        len: 12 + Math.random() * 16,
        speed: 0.75 + Math.random() * 0.65,
        alpha: 0.16 + Math.random() * 0.24
      });
    }
  }

  public resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    this.width = Math.max(1, rect.width || window.innerWidth);
    this.height = Math.max(1, rect.height || window.innerHeight);
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);

    const targetW = Math.round(this.width * this.dpr);
    const targetH = Math.round(this.height * this.dpr);
    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW;
      this.canvas.height = targetH;
    }
  }

  public getOrientation(): OrientationMode {
    return this.orientation;
  }

  public getBasemapMode(): BasemapMode {
    return this.basemapMode;
  }

  public setBasemapMode(mode: BasemapMode): void {
    this.basemapMode = mode;
  }

  public setTileErrorHandler(handler: ((message: string | null) => void) | null): void {
    this.tileLayer.setErrorHandler(handler);
  }

  public setOrientation(mode: OrientationMode): void {
    if (this.orientation === mode) return;
    this.orientation = mode;
    this.setPreset('overview');
  }

  public panBy(dx: number, dy: number): void {
    const z = Math.max(this.targetZoom, MIN_ZOOM);
    if (this.orientation === 'vertical') {
      this.targetX -= dx / z;
      this.targetY += dy / z;
    } else {
      this.targetX += dy / z;
      this.targetY += dx / z;
    }
  }

  private targetScreenToWorld(screenX: number, screenY: number): WorldPoint {
    const cx = screenX - this.width / 2;
    const cy = screenY - this.height / 2;
    const z = this.targetZoom;
    if (this.orientation === 'vertical') {
      return { x: this.targetX + cx / z, y: this.targetY - cy / z };
    }
    return { x: this.targetX - cy / z, y: this.targetY - cx / z };
  }

  public screenToWorld(screenX: number, screenY: number): WorldPoint {
    const cx = screenX - this.width / 2;
    const cy = screenY - this.height / 2;
    const z = this.zoom;
    if (this.orientation === 'vertical') {
      return { x: this.camX + cx / z, y: this.camY - cy / z };
    }
    return { x: this.camX - cy / z, y: this.camY - cx / z };
  }

  public zoomAt(screenX: number, screenY: number, factor: number): void {
    const before = this.targetScreenToWorld(screenX, screenY);
    const nextZoom = clamp(this.targetZoom * factor, MIN_ZOOM, MAX_ZOOM);
    const cx = screenX - this.width / 2;
    const cy = screenY - this.height / 2;

    if (this.orientation === 'vertical') {
      this.targetX = before.x - cx / nextZoom;
      this.targetY = before.y + cy / nextZoom;
    } else {
      this.targetX = before.x + cy / nextZoom;
      this.targetY = before.y + cx / nextZoom;
    }
    this.targetZoom = nextZoom;
  }

  public focusWorldPoint(x: number, y: number, targetZoom?: number): void {
    this.targetX = x;
    this.targetY = y;
    if (typeof targetZoom === 'number') {
      this.targetZoom = clamp(targetZoom, MIN_ZOOM, MAX_ZOOM);
    }
  }

  public setPreset(id: CameraPresetId): void {
    const home = this.world.landmarks.find((l) => l.category === 'home');
    const school = this.world.landmarks.find((l) => l.category === 'school');

    if (id === 'overview') {
      const box = this.overviewBox;
      const spanX = Math.max(400, box.maxX - box.minX);
      const spanY = Math.max(400, box.maxY - box.minY);
      const cx = (box.minX + box.maxX) / 2;
      const cy = (box.minY + box.maxY) / 2;
      const fitZoom =
        this.orientation === 'vertical'
          ? Math.min((this.width * 0.82) / spanX, (this.height * 0.78) / spanY)
          : Math.min((this.width * 0.84) / spanY, (this.height * 0.74) / spanX);
      this.focusWorldPoint(cx, cy, clamp(fitZoom, MIN_ZOOM, 1.5));
      return;
    }

    if (id === 'start-shenbei') {
      const x = home ? home.center.x - 30 : -720;
      const y = home ? home.center.y + 45 : 1925;
      this.focusWorldPoint(x, y, 1.08);
      return;
    }

    if (id === 'loop-747') {
      // Focus 747 east loop around Shenbei Rd - Chunguang Rd - Jindu Rd
      const r747 = this.world.routes.find((r) => r.id === '747-south');
      const loopStops = r747
        ? r747.stops.filter((s) =>
            ['中春路申北路', '春光路申北路', '春光路申富路', '金都路春光路', '金都路春中路'].includes(s.name)
          )
        : [];
      if (loopStops.length > 0) {
        const avgX = loopStops.reduce((sum, s) => sum + s.x, 0) / loopStops.length;
        const avgY = loopStops.reduce((sum, s) => sum + s.y, 0) / loopStops.length;
        this.focusWorldPoint(avgX, avgY, 0.48);
      } else {
        this.focusWorldPoint(-160, 1280, 0.48);
      }
      return;
    }

    if (id === 'school-xindu') {
      const x = school ? school.center.x - 15 : 515;
      const y = school ? school.center.y - 10 : -1390;
      this.focusWorldPoint(x, y, 1.02);
      return;
    }

    if (id === 'school-tianyuan') {
      const tianyuan =
        this.world.landmarks.find((l) => l.name.includes('田园高级中学')) ??
        this.world.landmarks.find((l) => l.category === 'campus');
      const x = tianyuan ? tianyuan.center.x : 2540;
      const y = tianyuan ? tianyuan.center.y + 18 : 2400;
      this.focusWorldPoint(x, y, 1.12);
      return;
    }

    if (id === 'humin-rd') {
      const chunshen = this.world.railStations.find((s) => s.name === '春申路');
      const yindu = this.world.railStations.find((s) => s.name === '银都路');
      if (chunshen && yindu) {
        this.focusWorldPoint((chunshen.x + yindu.x) / 2, (chunshen.y + yindu.y) / 2, 0.42);
      } else {
        this.focusWorldPoint(400, 2350, 0.42);
      }
      return;
    }

    if (id === 'xinzhuang-hub') {
      const xz = this.world.railStations.find((s) => s.isHub);
      if (xz) {
        this.focusWorldPoint(xz.x + 60, xz.y - 80, 0.56);
      } else {
        this.focusWorldPoint(260, 4120, 0.56);
      }
    }
  }

  public hitTestBus(screenX: number, screenY: number, buses: BusAgent[]): BusAgent | null {
    const wp = this.screenToWorld(screenX, screenY);
    const hitRadius = Math.max(9, 18 / Math.max(this.zoom, 0.06));
    let best: BusAgent | null = null;
    let bestDist = hitRadius;

    for (const bus of buses) {
      const d = Math.hypot(bus.x - wp.x, bus.y - wp.y);
      if (d <= bestDist) {
        bestDist = d;
        best = bus;
      }
    }
    return best;
  }

  public hitTestTrain(screenX: number, screenY: number, trains: TrainAgent[]): TrainAgent | null {
    const wp = this.screenToWorld(screenX, screenY);
    const hitRadius = Math.max(14, 24 / Math.max(this.zoom, 0.06));
    let best: TrainAgent | null = null;
    let bestDist = hitRadius;

    for (const train of trains) {
      const route = this.world.railRouteById.get(train.routeId);
      if (!route) continue;
      for (const offsetS of [0, -45, -90, -135]) {
        const s = train.s + offsetS;
        if (s < 0 || s > route.totalLength) continue;
        const pt = this.world.sampleRouteAt(route, s);
        const d = Math.hypot(pt.x - wp.x, pt.y - wp.y);
        if (d <= bestDist) {
          bestDist = d;
          best = train;
        }
      }
    }
    return best;
  }

  public hitTestRailStation(screenX: number, screenY: number): string | null {
    const wp = this.screenToWorld(screenX, screenY);
    const hitRadius = Math.max(16, 26 / Math.max(this.zoom, 0.06));
    let bestName: string | null = null;
    let bestDist = hitRadius;

    for (const st of this.world.railStations) {
      const isCore = st.isHub || st.name === '春申路' || st.name === '银都路';
      if (!isCore && this.zoom < 0.35) continue;
      const d = Math.hypot(st.x - wp.x, st.y - wp.y);
      if (d <= bestDist) {
        bestDist = d;
        bestName = st.name;
      }
    }
    return bestName;
  }

  public hitTestStop(screenX: number, screenY: number): string | null {
    const wp = this.screenToWorld(screenX, screenY);
    const hitRadius = Math.max(12, 20 / Math.max(this.zoom, 0.06));
    let bestName: string | null = null;
    let bestDist = hitRadius;

    for (const stop of this.uniqueStops) {
      if (!stop.isKey && this.zoom < 0.45) continue;
      const d = Math.hypot(stop.x - wp.x, stop.y - wp.y);
      if (d <= bestDist) {
        bestDist = d;
        bestName = stop.name;
      }
    }
    return bestName;
  }

  private withUprightScreenAt(ctx: CanvasRenderingContext2D, wx: number, wy: number, drawFn: () => void): void {
    ctx.save();
    ctx.translate(wx, wy);
    ctx.scale(1, -1);
    if (this.orientation === 'horizontal') {
      ctx.rotate(Math.PI / 2);
    }
    const inv = 1 / Math.max(this.zoom, 0.06);
    ctx.scale(inv, inv);
    drawFn();
    ctx.restore();
  }

  public render(
    buses: BusAgent[],
    getSignalState: (intersection: SignalIntersection) => SignalPhase,
    palette: WorldPalette,
    weather: WeatherApiResponse,
    layers: LayerVisibility,
    selectedBusId: string | null,
    dtSec: number,
    ambientTraffic: AmbientVehicle[] = [],
    pedestrians: PedestrianAgent[] = [],
    selectedStopName: string | null = null,
    trains: TrainAgent[] = [],
    selectedTrainId: string | null = null
  ): void {
    this.resize();
    this.placedLabelRects = [];
    const nowSec = performance.now() * 0.001;

    // Smooth camera damping
    const damp = 1 - Math.exp(-Math.min(dtSec, 0.1) * 11);
    this.camX += (this.targetX - this.camX) * damp;
    this.camY += (this.targetY - this.camY) * damp;
    this.zoom += (this.targetZoom - this.zoom) * damp;
    this.walkAnimPhase = (this.walkAnimPhase + dtSec * 14) % 1000;

    const viewport = this.getViewportBounds(140);
    const ctx = this.ctx;
    ctx.save();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    // 1. Urban land background
    ctx.fillStyle = palette.landBg;
    ctx.fillRect(0, 0, this.width, this.height);

    // Pre-reserve top-priority landmark & gate label boxes so secondary labels never collide with them
    if (layers.buildings && layers.labels) {
      this.reservePriorityLabelRects(ctx);
    }

    // World camera transform
    ctx.save();
    ctx.translate(this.width / 2, this.height / 2);
    if (this.orientation === 'horizontal') {
      ctx.rotate(-Math.PI / 2);
    }
    ctx.scale(this.zoom, -this.zoom);
    ctx.translate(-this.camX, -this.camY);

    const isDiorama = this.basemapMode === 'diorama';
    if (isDiorama) {
      this.drawGrid(ctx, palette);
      this.drawParksAndWaterways(ctx, palette, viewport, nowSec);
      this.drawZonesAndCampusGrounds(ctx, palette);

      if (layers.buildings) {
        this.drawCampusGroundDetails(ctx, palette, nowSec);
        this.drawBuildings(ctx, palette, viewport, nowSec);
        this.drawCampusMicroLife(ctx, nowSec);
      }

      this.drawRoads(ctx, palette, layers.signals && palette.isDark);
    } else {
      const viewBox = this.getViewportBounds(0);
      this.tileLayer.draw(
        ctx,
        this.basemapMode,
        layers.labels,
        viewBox,
        this.zoom,
        this.dpr,
        palette.isDark,
      );
      if (layers.buildings) {
        this.drawCompoundBorders(ctx, palette);
      }
    }

    if (layers.rail) {
      drawRailTracks(ctx, this.world, palette, this.zoom);
    }

    if (layers.walkPaths) {
      this.drawWalkConnectors(ctx, palette);
    }

    if (layers.routes) {
      this.drawRoutes(ctx);
    }

    if (layers.stops) {
      this.drawStops(ctx, palette, layers.labels, selectedStopName);
    }

    if (layers.rail) {
      drawRailStations(
        ctx,
        this.world,
        palette,
        this.zoom,
        layers.labels,
        selectedStopName,
        this.orientation
      );
    }

    if (layers.signals) {
      this.drawSignals(ctx, getSignalState, palette);
    }

    if (layers.traffic && ambientTraffic.length > 0) {
      drawAmbientTraffic(ctx, ambientTraffic, palette, this.zoom);
    }

    if (layers.pedestrians && pedestrians.length > 0) {
      drawPedestrians(ctx, pedestrians, palette, weather, this.zoom);
    }

    drawBuses(ctx, buses, palette, this.zoom, selectedBusId, this.orientation);

    if (layers.rail) {
      if (trains.length > 0) {
        drawTrains(ctx, this.world, trains, palette, this.zoom, selectedTrainId, this.orientation);
      }
      if (isDiorama) {
        drawRailCanopies(ctx, this.world, palette, this.zoom, nowSec);
      }
    }

    if (layers.walkPaths && layers.labels) {
      this.drawWalkAndGateBadges(ctx, palette);
    }

    if (layers.buildings && layers.labels) {
      this.drawLandmarkBadges(ctx, palette);
      if (isDiorama) {
        this.drawCampusLabels(ctx, palette);
        this.drawRoadLabels(ctx, palette);
      }
    } else if (isDiorama && layers.labels) {
      this.drawRoadLabels(ctx, palette);
    }

    if (isDiorama && layers.weather && !palette.isDark) {
      this.drawWorldClouds(ctx, dtSec, palette);
    }

    ctx.restore();

    // Screen-space atmospheric tint & weather particles
    if (layers.weather) {
      this.drawWeatherOverlay(ctx, palette, weather, dtSec);
    }

    ctx.restore();
  }

  private drawGrid(ctx: CanvasRenderingContext2D, palette: WorldPalette): void {
    const step = 250;
    const halfSpanX = (this.orientation === 'vertical' ? this.width : this.height) / (2 * this.zoom) + step;
    const halfSpanY = (this.orientation === 'vertical' ? this.height : this.width) / (2 * this.zoom) + step;

    const minX = Math.floor((this.camX - halfSpanX) / step) * step;
    const maxX = Math.ceil((this.camX + halfSpanX) / step) * step;
    const minY = Math.floor((this.camY - halfSpanY) / step) * step;
    const maxY = Math.ceil((this.camY + halfSpanY) / step) * step;

    ctx.save();
    ctx.strokeStyle = palette.isDark ? 'rgba(148, 163, 184, 0.05)' : 'rgba(15, 23, 42, 0.045)';
    ctx.lineWidth = 1 / Math.max(this.zoom, 0.06);
    ctx.beginPath();
    for (let x = minX; x <= maxX; x += step) {
      ctx.moveTo(x, minY);
      ctx.lineTo(x, maxY);
    }
    for (let y = minY; y <= maxY; y += step) {
      ctx.moveTo(minX, y);
      ctx.lineTo(maxX, y);
    }
    ctx.stroke();
    ctx.restore();
  }

  private drawParksAndWaterways(
    ctx: CanvasRenderingContext2D,
    palette: WorldPalette,
    viewport: WorldBounds,
    nowSec: number,
  ): void {
    // Parks with tinysha-style mowed turf stripes & perimeter path trim
    const parkRings: WorldPoint[][] = [];
    for (const park of this.world.parks) {
      if (park.ring.length >= 3) parkRings.push(park.ring);
    }
    for (const lm of this.world.landmarks) {
      if (lm.category === 'park' && lm.ring.length >= 3) parkRings.push(lm.ring);
    }

    ctx.save();
    const stripeColor = palette.isDark ? 'rgba(34, 197, 94, 0.08)' : 'rgba(255, 255, 255, 0.18)';
    for (const ring of parkRings) {
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const p of ring) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
      if (!boundsIntersect({ minX, maxX, minY, maxY }, viewport, 60)) continue;

      tracePolyline(ctx, ring, true);
      ctx.fillStyle = palette.parkBg;
      ctx.fill();

      if (this.zoom >= 0.28) {
        ctx.save();
        tracePolyline(ctx, ring, true);
        ctx.clip();
        ctx.fillStyle = stripeColor;
        const startY = Math.floor(minY / 28) * 28;
        for (let y = startY; y <= maxY; y += 28) {
          ctx.fillRect(minX, y, maxX - minX, 14);
        }
        ctx.restore();
      }

      ctx.strokeStyle = palette.isDark ? 'rgba(52, 211, 153, 0.30)' : 'rgba(22, 163, 74, 0.34)';
      ctx.lineWidth = Math.max(1.2, 1.2 / Math.max(this.zoom, 0.06));
      tracePolyline(ctx, ring, true);
      ctx.stroke();
    }
    ctx.restore();

    // Waterways: stone embankment curb -> water channel fill -> soft animated current sheen
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const w of this.world.waterways) {
      if (w.points.length < 2) continue;
      if (w.isArea) {
        tracePolyline(ctx, w.points, true);
        ctx.fillStyle = palette.waterBg;
        ctx.fill();
        ctx.strokeStyle = palette.waterStroke;
        ctx.lineWidth = Math.max(1.8, 1.6 / Math.max(this.zoom, 0.06));
        ctx.stroke();
      } else {
        tracePolyline(ctx, w.points, false);
        ctx.strokeStyle = palette.waterStroke;
        ctx.lineWidth = Math.max(12.5, 4.2 / Math.max(this.zoom, 0.06));
        ctx.stroke();

        tracePolyline(ctx, w.points, false);
        ctx.strokeStyle = palette.waterBg;
        ctx.lineWidth = Math.max(9.2, 2.8 / Math.max(this.zoom, 0.06));
        ctx.stroke();

        if (this.zoom >= 0.32) {
          tracePolyline(ctx, w.points, false);
          ctx.strokeStyle = palette.isDark ? 'rgba(56, 189, 248, 0.18)' : 'rgba(255, 255, 255, 0.32)';
          ctx.lineWidth = 2.0;
          ctx.setLineDash([14, 18]);
          ctx.lineDashOffset = -(nowSec * 9) % 32;
          ctx.stroke();
          ctx.setLineDash([]);
        }
      }
    }
    ctx.restore();
  }

  private drawZonesAndCampusGrounds(ctx: CanvasRenderingContext2D, palette: WorldPalette): void {
    // Surrounding landuse zones (grasslands, neighboring residential compounds, kindergartens)
    ctx.save();
    for (const z of this.world.zones) {
      if (z.ring.length < 3) continue;
      tracePolyline(ctx, z.ring, true);
      if (z.kind === 'grassland') {
        ctx.fillStyle = palette.isDark ? 'rgba(22, 101, 52, 0.28)' : 'rgba(187, 224, 194, 0.55)';
        ctx.fill();
      } else if (z.kind === 'kindergarten') {
        ctx.fillStyle = palette.isDark ? 'rgba(245, 158, 11, 0.14)' : 'rgba(254, 243, 199, 0.52)';
        ctx.strokeStyle = palette.isDark ? 'rgba(251, 191, 36, 0.35)' : 'rgba(217, 119, 6, 0.32)';
        ctx.lineWidth = Math.max(1.0, 1.0 / Math.max(this.zoom, 0.06));
        ctx.fill();
        ctx.stroke();
      } else if (z.kind === 'facility') {
        ctx.fillStyle = palette.isDark ? 'rgba(139, 92, 246, 0.14)' : 'rgba(237, 233, 254, 0.55)';
        ctx.strokeStyle = palette.isDark ? 'rgba(167, 139, 250, 0.35)' : 'rgba(124, 58, 237, 0.28)';
        ctx.lineWidth = Math.max(1.0, 1.0 / Math.max(this.zoom, 0.06));
        ctx.fill();
        ctx.stroke();
      } else {
        ctx.fillStyle = palette.isDark ? 'rgba(30, 41, 59, 0.42)' : 'rgba(222, 229, 238, 0.55)';
        ctx.strokeStyle = palette.isDark ? 'rgba(71, 85, 105, 0.40)' : 'rgba(148, 163, 184, 0.36)';
        ctx.lineWidth = Math.max(0.9, 0.9 / Math.max(this.zoom, 0.06));
        ctx.fill();
        ctx.stroke();
      }
    }
    ctx.restore();

    // Base ground fills for Home, School & Campus compounds (drawn BEFORE internal buildings & pitches)
    for (const lm of this.world.landmarks) {
      if (
        (lm.category !== 'home' && lm.category !== 'school' && lm.category !== 'campus') ||
        lm.ring.length < 3
      ) {
        continue;
      }
      ctx.save();
      ctx.fillStyle =
        lm.category === 'home'
          ? palette.homeHighlightBg
          : lm.category === 'campus'
            ? palette.isDark
              ? 'rgba(124, 58, 237, 0.20)'
              : '#F4F1FA'
            : palette.schoolHighlightBg;
      tracePolyline(ctx, lm.ring, true);
      ctx.fill();
      ctx.restore();
    }
  }

  private drawCampusGroundDetails(
    ctx: CanvasRenderingContext2D,
    palette: WorldPalette,
    nowSec: number,
  ): void {
    const cd = this.campusDetails;

    // 1. 巴黎风情 greenbelts, internal loop roads, footpaths & French fountain plaza
    ctx.save();
    ctx.fillStyle = palette.isDark ? 'rgba(16, 185, 129, 0.18)' : 'rgba(167, 224, 184, 0.65)';
    ctx.strokeStyle = palette.isDark ? 'rgba(52, 211, 153, 0.28)' : 'rgba(34, 197, 94, 0.32)';
    ctx.lineWidth = 0.8;
    for (const poly of cd.homeGreenbelts) {
      tracePolyline(ctx, poly, true);
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();

    if (this.zoom >= 0.32) {
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (const road of cd.homeRoadPolylines) {
        tracePolyline(ctx, road.points, false);
        ctx.strokeStyle = palette.isDark ? 'rgba(30, 41, 59, 0.9)' : 'rgba(148, 163, 184, 0.65)';
        ctx.lineWidth = road.widthM + 1.4;
        ctx.stroke();

        ctx.strokeStyle = palette.isDark ? '#334155' : '#f1f5f9';
        ctx.lineWidth = road.widthM;
        ctx.stroke();
      }

      // French garden footpaths
      ctx.strokeStyle = palette.isDark ? 'rgba(203, 213, 225, 0.35)' : 'rgba(226, 209, 179, 0.92)';
      ctx.lineWidth = 2.2;
      for (const fp of cd.homeFootpaths) {
        tracePolyline(ctx, fp, false);
        ctx.stroke();
      }
      ctx.restore();
    }

    // Central ornamental circular fountain / reflecting pool with animated ripple & radial spokes
    if (cd.homeFountainCenter && this.zoom >= 0.42) {
      const fc = cd.homeFountainCenter;
      const r = cd.homeFountainRadiusM;
      const pulse = 0.5 + 0.5 * Math.sin(nowSec * 2.4);
      ctx.save();

      // Octagonal plaza paving pad + radial walkway spokes
      ctx.fillStyle = palette.isDark ? '#1e293b' : '#e2e8f0';
      ctx.strokeStyle = palette.isDark ? '#475569' : '#cbd5e1';
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.arc(fc.x, fc.y, r + 3.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.strokeStyle = palette.isDark ? 'rgba(148, 163, 184, 0.25)' : 'rgba(148, 163, 184, 0.55)';
      ctx.lineWidth = 0.9;
      for (let i = 0; i < 4; i += 1) {
        const a = (i * Math.PI) / 4;
        ctx.beginPath();
        ctx.moveTo(fc.x + Math.cos(a) * (r + 3.4), fc.y + Math.sin(a) * (r + 3.4));
        ctx.lineTo(fc.x - Math.cos(a) * (r + 3.4), fc.y - Math.sin(a) * (r + 3.4));
        ctx.stroke();
      }

      ctx.fillStyle = palette.waterBg;
      ctx.strokeStyle = palette.waterStroke;
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.arc(fc.x, fc.y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Animated water ripple ring
      ctx.strokeStyle = palette.isDark
        ? `rgba(186, 230, 253, ${(0.25 + pulse * 0.35).toFixed(3)})`
        : `rgba(255, 255, 255, ${(0.45 + pulse * 0.35).toFixed(3)})`;
      ctx.lineWidth = 0.85;
      ctx.beginPath();
      ctx.arc(fc.x, fc.y, r * (0.48 + pulse * 0.32), 0, Math.PI * 2);
      ctx.stroke();

      ctx.fillStyle = palette.isDark ? 'rgba(186, 230, 253, 0.78)' : 'rgba(255, 255, 255, 0.9)';
      ctx.beginPath();
      ctx.arc(fc.x, fc.y, r * 0.24, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // 2. 七宝鑫都 campus greenbelts, entrance plaza, walkways & grandstand
    ctx.save();
    ctx.fillStyle = palette.isDark ? 'rgba(16, 185, 129, 0.18)' : 'rgba(167, 224, 184, 0.65)';
    for (const poly of cd.schoolGreenbelts) {
      tracePolyline(ctx, poly, true);
      ctx.fill();
    }
    ctx.restore();

    if (this.zoom >= 0.35) {
      ctx.save();
      ctx.fillStyle = palette.isDark ? 'rgba(51, 65, 85, 0.85)' : 'rgba(241, 245, 249, 0.92)';
      ctx.strokeStyle = palette.isDark ? 'rgba(148, 163, 184, 0.45)' : 'rgba(148, 163, 184, 0.7)';
      ctx.lineWidth = 1.0;
      for (const plaza of cd.schoolPlazas) {
        tracePolyline(ctx, plaza, true);
        ctx.fill();
        ctx.stroke();
      }
      // Flagpole dot at center of 升旗广场
      ctx.fillStyle = '#ef4444';
      ctx.beginPath();
      ctx.arc(585, -1488, 2.1, 0, Math.PI * 2);
      ctx.fill();

      // Grandstand beside running track (SE shadow + white canopy + stepped bleacher tiers)
      if (cd.schoolGrandstand && cd.schoolGrandstand.length >= 4) {
        const gs = cd.schoolGrandstand;
        ctx.save();
        ctx.translate(3.2, -3.2);
        ctx.fillStyle = palette.isDark ? 'rgba(2, 6, 23, 0.50)' : 'rgba(30, 41, 59, 0.20)';
        tracePolyline(ctx, gs, true);
        ctx.fill();
        ctx.restore();

        ctx.fillStyle = palette.isDark ? '#94a3b8' : '#f8fafc';
        ctx.strokeStyle = palette.isDark ? '#cbd5e1' : '#94a3b8';
        ctx.lineWidth = 1.0;
        tracePolyline(ctx, gs, true);
        ctx.fill();
        ctx.stroke();

        if (this.zoom >= 0.55) {
          ctx.strokeStyle = palette.isDark ? 'rgba(15, 23, 42, 0.35)' : 'rgba(100, 116, 139, 0.42)';
          ctx.lineWidth = 0.7;
          for (const t of [0.25, 0.5, 0.75]) {
            const pA = { x: gs[0].x + (gs[1].x - gs[0].x) * t, y: gs[0].y + (gs[1].y - gs[0].y) * t };
            const pB = { x: gs[3].x + (gs[2].x - gs[3].x) * t, y: gs[3].y + (gs[2].y - gs[3].y) * t };
            ctx.beginPath();
            ctx.moveTo(pA.x, pA.y);
            ctx.lineTo(pB.x, pB.y);
            ctx.stroke();
          }
        }
      }

      // Campus internal walkways
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = palette.isDark ? 'rgba(148, 163, 184, 0.36)' : 'rgba(255, 251, 235, 0.9)';
      ctx.lineWidth = 3.8;
      for (const wk of cd.schoolWalkways) {
        tracePolyline(ctx, wk, false);
        ctx.stroke();
      }
      ctx.restore();
    }

    // 3. 北外田园 campus greenbelts, pond, plazas, roads, walkways & sports facilities
    if (cd.tianyuanId !== null) {
      ctx.save();
      ctx.fillStyle = palette.isDark ? 'rgba(16, 185, 129, 0.18)' : 'rgba(167, 224, 184, 0.65)';
      ctx.strokeStyle = palette.isDark ? 'rgba(52, 211, 153, 0.28)' : 'rgba(34, 197, 94, 0.30)';
      ctx.lineWidth = 0.8;
      for (const poly of cd.tianyuanGreenbelts) {
        tracePolyline(ctx, poly, true);
        ctx.fill();
        ctx.stroke();
      }
      ctx.restore();

      // Jiangnan courtyard water feature
      if (cd.tianyuanPonds.length > 0) {
        ctx.save();
        ctx.fillStyle = palette.waterBg;
        ctx.strokeStyle = palette.waterStroke;
        ctx.lineWidth = 1.0;
        for (const pond of cd.tianyuanPonds) {
          tracePolyline(ctx, pond, true);
          ctx.fill();
          ctx.stroke();
        }
        ctx.restore();
      }

      if (this.zoom >= 0.35) {
        ctx.save();
        ctx.fillStyle = palette.isDark ? 'rgba(51, 65, 85, 0.85)' : 'rgba(241, 245, 249, 0.92)';
        ctx.strokeStyle = palette.isDark ? 'rgba(148, 163, 184, 0.42)' : 'rgba(148, 163, 184, 0.68)';
        ctx.lineWidth = 0.9;
        for (const plaza of cd.tianyuanPlazas) {
          tracePolyline(ctx, plaza, true);
          ctx.fill();
          ctx.stroke();
        }

        // Internal campus loop roads
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        for (const road of cd.tianyuanRoads) {
          tracePolyline(ctx, road.points, false);
          ctx.strokeStyle = palette.isDark ? 'rgba(30, 41, 59, 0.9)' : 'rgba(148, 163, 184, 0.62)';
          ctx.lineWidth = road.widthM + 1.2;
          ctx.stroke();
          ctx.strokeStyle = palette.isDark ? '#334155' : '#f1f5f9';
          ctx.lineWidth = road.widthM;
          ctx.stroke();
        }

        // Covered walkways (风雨连廊) & garden footpaths
        ctx.strokeStyle = palette.isDark ? 'rgba(196, 181, 253, 0.45)' : 'rgba(226, 209, 179, 0.95)';
        ctx.lineWidth = 2.6;
        for (const wk of cd.tianyuanWalkways) {
          tracePolyline(ctx, wk, false);
          ctx.stroke();
        }

        // Grandstand beside running track (SE shadow + white canopy + stepped bleacher tiers)
        if (cd.tianyuanGrandstand && cd.tianyuanGrandstand.length >= 4) {
          const gs = cd.tianyuanGrandstand;
          ctx.save();
          ctx.translate(3.5, -3.5);
          ctx.fillStyle = palette.isDark ? 'rgba(2, 6, 23, 0.50)' : 'rgba(30, 41, 59, 0.22)';
          tracePolyline(ctx, gs, true);
          ctx.fill();
          ctx.restore();

          ctx.fillStyle = palette.isDark ? '#cbd5e1' : '#f8fafc';
          ctx.strokeStyle = palette.isDark ? '#e2e8f0' : '#94a3b8';
          ctx.lineWidth = 1.0;
          tracePolyline(ctx, gs, true);
          ctx.fill();
          ctx.stroke();

          if (this.zoom >= 0.55) {
            ctx.strokeStyle = palette.isDark ? 'rgba(15, 23, 42, 0.35)' : 'rgba(100, 116, 139, 0.42)';
            ctx.lineWidth = 0.7;
            for (const t of [0.25, 0.5, 0.75]) {
              const pA = { x: gs[0].x + (gs[1].x - gs[0].x) * t, y: gs[0].y + (gs[1].y - gs[0].y) * t };
              const pB = { x: gs[3].x + (gs[2].x - gs[3].x) * t, y: gs[3].y + (gs[2].y - gs[3].y) * t };
              ctx.beginPath();
              ctx.moveTo(pA.x, pA.y);
              ctx.lineTo(pB.x, pB.y);
              ctx.stroke();
            }
          }
        }
        ctx.restore();
      }

      if (cd.tianyuanTrackOval && cd.tianyuanTrackOval.length >= 6) {
        const cx = cd.tianyuanTrackOval.reduce((s, p) => s + p.x, 0) / cd.tianyuanTrackOval.length;
        const cy = cd.tianyuanTrackOval.reduce((s, p) => s + p.y, 0) / cd.tianyuanTrackOval.length;
        this.drawSportsPitch(
          ctx,
          { id: -101, name: '北外田园田径场', sport: 'track', ring: cd.tianyuanTrackOval, center: { x: cx, y: cy } },
          palette,
        );
      }
      if (cd.tianyuanSoccerPitch && cd.tianyuanSoccerPitch.length >= 4) {
        const cx = cd.tianyuanSoccerPitch.reduce((s, p) => s + p.x, 0) / cd.tianyuanSoccerPitch.length;
        const cy = cd.tianyuanSoccerPitch.reduce((s, p) => s + p.y, 0) / cd.tianyuanSoccerPitch.length;
        this.drawSportsPitch(
          ctx,
          { id: -102, name: '北外田园足球场', sport: 'soccer', ring: cd.tianyuanSoccerPitch, center: { x: cx, y: cy } },
          palette,
        );
      }
      cd.tianyuanBasketballCourts.forEach((court, idx) => {
        if (court.length < 4) return;
        const cx = court.reduce((s, p) => s + p.x, 0) / court.length;
        const cy = court.reduce((s, p) => s + p.y, 0) / court.length;
        this.drawSportsPitch(
          ctx,
          { id: -103 - idx, name: '北外田园篮球场', sport: 'basketball', ring: court, center: { x: cx, y: cy } },
          palette,
        );
      });
    }

    // 4. Real OSM Sports Pitches (draw track ovals first, then inner soccer & basketball courts)
    const sortedPitches = [...this.world.pitches].sort((a, b) => {
      const rank = (p: WorldPitch): number => (p.sport === '' ? 0 : p.sport === 'soccer' ? 1 : 2);
      return rank(a) - rank(b);
    });
    for (const pitch of sortedPitches) {
      if (pitch.ring.length < 3) continue;
      this.drawSportsPitch(ctx, pitch, palette);
    }
  }

  private drawSportsPitch(ctx: CanvasRenderingContext2D, pitch: WorldPitch, palette: WorldPalette): void {
    const isTrack = pitch.sport === 'track' || pitch.id === 1066289856 || (pitch.sport === '' && pitch.ring.length >= 7);
    const isSoccer = pitch.sport === 'soccer';
    const isBasketball = pitch.sport === 'basketball';

    ctx.save();
    tracePolyline(ctx, pitch.ring, true);

    if (isTrack) {
      ctx.fillStyle = palette.isDark ? '#7c3a2d' : '#c96b52';
      ctx.strokeStyle = palette.isDark ? 'rgba(254, 215, 170, 0.45)' : 'rgba(255, 255, 255, 0.85)';
      ctx.lineWidth = 1.1;
      ctx.fill();
      ctx.stroke();

      if (this.zoom >= 0.45) {
        ctx.strokeStyle = palette.isDark ? 'rgba(255, 255, 255, 0.28)' : 'rgba(255, 255, 255, 0.52)';
        ctx.lineWidth = 0.7;
        for (const scale of [0.93, 0.87, 0.81]) {
          const lane = pitch.ring.map((pt) => ({
            x: pitch.center.x + (pt.x - pitch.center.x) * scale,
            y: pitch.center.y + (pt.y - pitch.center.y) * scale,
          }));
          tracePolyline(ctx, lane, true);
          ctx.stroke();
        }
        // White start/finish line on west straightaway when zoomed in
        if (this.zoom >= 0.65 && pitch.ring.length >= 6) {
          const xs = pitch.ring.map((p) => p.x);
          const minX = Math.min(...xs);
          const span = Math.max(...xs) - minX;
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
          ctx.lineWidth = 1.1;
          ctx.beginPath();
          ctx.moveTo(minX, pitch.center.y);
          ctx.lineTo(minX + span * 0.14, pitch.center.y);
          ctx.stroke();
        }
      }
      ctx.restore();
      return;
    }

    if (isSoccer) {
      ctx.fillStyle = palette.isDark ? '#166534' : '#34a853';
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
      ctx.lineWidth = 1.1;
      ctx.fill();
      ctx.stroke();

      if (this.zoom >= 0.5 && pitch.ring.length >= 4) {
        // Align markings to real 4-corner polygon edges
        const p0 = pitch.ring[0];
        const p1 = pitch.ring[1];
        const p2 = pitch.ring[2];
        const p3 = pitch.ring[3];
        const len01 = Math.hypot(p1.x - p0.x, p1.y - p0.y);
        const len12 = Math.hypot(p2.x - p1.x, p2.y - p1.y);
        // Pick long axis vs short axis
        const [a0, a1, b0, b1] = len01 >= len12 ? [p0, p1, p3, p2] : [p1, p2, p0, p3];
        const lerp = (u: WorldPoint, v: WorldPoint, t: number): WorldPoint => ({
          x: u.x + (v.x - u.x) * t,
          y: u.y + (v.y - u.y) * t,
        });

        // Alternating mowed grass stripes
        ctx.save();
        ctx.clip();
        ctx.fillStyle = palette.isDark ? 'rgba(34, 197, 94, 0.12)' : 'rgba(134, 239, 172, 0.28)';
        for (let i = 0; i < 6; i += 2) {
          const t0 = i / 6;
          const t1 = (i + 1) / 6;
          tracePolyline(ctx, [lerp(a0, a1, t0), lerp(a0, a1, t1), lerp(b0, b1, t1), lerp(b0, b1, t0)], true);
          ctx.fill();
        }
        ctx.restore();

        // Halfway line & center circle
        const m0 = lerp(a0, a1, 0.5);
        const m1 = lerp(b0, b1, 0.5);
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.88)';
        ctx.lineWidth = 0.9;
        ctx.beginPath();
        ctx.moveTo(m0.x, m0.y);
        ctx.lineTo(m1.x, m1.y);
        ctx.stroke();

        const shortLen = Math.min(len01, len12);
        ctx.beginPath();
        ctx.arc(pitch.center.x, pitch.center.y, Math.max(3, shortLen * 0.16), 0, Math.PI * 2);
        ctx.stroke();

        // Penalty boxes & 6-yard goal boxes at both ends
        for (const endT of [0.16, 0.84]) {
          const base0 = endT < 0.5 ? a0 : a1;
          const base1 = endT < 0.5 ? b0 : b1;
          const in0 = lerp(a0, a1, endT);
          const in1 = lerp(b0, b1, endT);
          const q0 = lerp(base0, base1, 0.25);
          const q1 = lerp(in0, in1, 0.25);
          const q2 = lerp(in0, in1, 0.75);
          const q3 = lerp(base0, base1, 0.75);
          tracePolyline(ctx, [q0, q1, q2, q3], false);
          ctx.stroke();

          if (this.zoom >= 0.75) {
            const gT = endT < 0.5 ? 0.065 : 0.935;
            const g0 = lerp(a0, a1, gT);
            const g1 = lerp(b0, b1, gT);
            tracePolyline(ctx, [lerp(base0, base1, 0.38), lerp(g0, g1, 0.38), lerp(g0, g1, 0.62), lerp(base0, base1, 0.62)], false);
            ctx.stroke();

            // Crisp white goal bar
            ctx.lineWidth = 1.6;
            tracePolyline(ctx, [lerp(base0, base1, 0.44), lerp(base0, base1, 0.56)], false);
            ctx.stroke();
            ctx.lineWidth = 0.9;
          }
        }
      }
      ctx.restore();
      return;
    }

    if (isBasketball) {
      ctx.fillStyle = palette.isDark ? '#1e40af' : '#3b82f6';
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.92)';
      ctx.lineWidth = 1.0;
      ctx.fill();
      ctx.stroke();

      if (this.zoom >= 0.6 && pitch.ring.length >= 4) {
        const p0 = pitch.ring[0];
        const p1 = pitch.ring[1];
        const p2 = pitch.ring[2];
        const p3 = pitch.ring[3];
        const len01 = Math.hypot(p1.x - p0.x, p1.y - p0.y);
        const len12 = Math.hypot(p2.x - p1.x, p2.y - p1.y);
        const [a0, a1, b0, b1] = len01 >= len12 ? [p0, p1, p3, p2] : [p1, p2, p0, p3];
        const lerp = (u: WorldPoint, v: WorldPoint, t: number): WorldPoint => ({
          x: u.x + (v.x - u.x) * t,
          y: u.y + (v.y - u.y) * t,
        });
        const m0 = lerp(a0, a1, 0.5);
        const m1 = lerp(b0, b1, 0.5);
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
        ctx.lineWidth = 0.8;
        ctx.beginPath();
        ctx.moveTo(m0.x, m0.y);
        ctx.lineTo(m1.x, m1.y);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(pitch.center.x, pitch.center.y, 2.4, 0, Math.PI * 2);
        ctx.stroke();

        // Painted key boxes & 3-point arcs at both ends when zoomed in
        if (this.zoom >= 0.75) {
          for (const endT of [0.18, 0.82]) {
            const base0 = endT < 0.5 ? a0 : a1;
            const base1 = endT < 0.5 ? b0 : b1;
            const in0 = lerp(a0, a1, endT);
            const in1 = lerp(b0, b1, endT);
            tracePolyline(ctx, [lerp(base0, base1, 0.34), lerp(in0, in1, 0.34), lerp(in0, in1, 0.66), lerp(base0, base1, 0.66)], false);
            ctx.stroke();
          }
        }
      }
      ctx.restore();
      return;
    }

    // Other / multi-sport courts (including 1066289857 east of track)
    ctx.fillStyle = palette.isDark ? '#0f766e' : '#5ea89b';
    ctx.strokeStyle = palette.isDark ? 'rgba(204, 251, 241, 0.45)' : 'rgba(255, 255, 255, 0.78)';
    ctx.lineWidth = 1.0;
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  private drawBuildings(
    ctx: CanvasRenderingContext2D,
    palette: WorldPalette,
    viewport: WorldBounds,
    nowSec: number,
  ): void {
    const shadowDx = 5.2;
    const shadowDy = -5.2;
    const warmBreath = 0.85 + 0.15 * Math.sin(nowSec * 0.9);
    const schoolIds = this.campusDetails.schoolBuildingIds;
    const schoolBuildings = this.world.buildings.filter((b) => schoolIds.has(b.id));

    // 1. Generic urban buildings (viewport-culled + Path2D height tiers + tinysha rooftop parapet/penthouse detail)
    const visibleUrban = this.cachedBuildings.filter(
      (cb) => !cb.isSchool && boundsIntersect(cb.bounds, viewport, 30),
    );
    if (visibleUrban.length > 0) {
      ctx.save();
      ctx.fillStyle = palette.isDark ? 'rgba(2, 6, 23, 0.48)' : 'rgba(15, 23, 42, 0.16)';
      for (const cb of visibleUrban) {
        ctx.fill(cb.shadowPath);
      }

      const lineW = Math.max(0.8, 0.7 / Math.max(this.zoom, 0.06));
      for (const cb of visibleUrban) {
        if (palette.isDark) {
          ctx.fillStyle = cb.tier === 3 ? '#1F2E44' : cb.tier === 2 ? '#1A2639' : palette.buildingBg;
        } else {
          ctx.fillStyle = cb.tier === 3 ? '#D6DFE8' : cb.tier === 2 ? '#DCE4EC' : palette.buildingBg;
        }
        ctx.fill(cb.fillPath);

        // Recessed parapet & HVAC penthouse detail on larger buildings at medium+ zoom
        if (this.zoom >= 0.45 && Math.min(cb.spanX, cb.spanY) >= 8) {
          ctx.save();
          ctx.clip(cb.fillPath);
          const insetW = cb.spanX * 0.66;
          const insetH = cb.spanY * 0.60;
          ctx.fillStyle = palette.isDark ? 'rgba(15, 23, 42, 0.46)' : 'rgba(148, 163, 184, 0.18)';
          ctx.fillRect(cb.cx - insetW * 0.5, cb.cy - insetH * 0.5, insetW, insetH);

          // Penthouse / stairwell mechanical volume
          if (cb.tier >= 2 && this.zoom >= 0.58) {
            const boxW = Math.min(cb.spanX * 0.24, 6.5);
            const boxH = Math.min(cb.spanY * 0.24, 5.2);
            ctx.fillStyle = palette.isDark ? '#2B3B52' : '#CBD5E1';
            ctx.fillRect(cb.cx - boxW * 0.5, cb.cy - boxH * 0.5, boxW, boxH);
            if (palette.isDark) {
              ctx.fillStyle = `rgba(253, 230, 138, ${(0.28 * warmBreath).toFixed(3)})`;
              ctx.fillRect(cb.cx - boxW * 0.4, cb.cy + boxH * 0.1, boxW * 0.45, 1.4);
            }
          }
          ctx.restore();
        }

        if (palette.isDark) {
          const rimAlpha = (cb.tier === 3 ? 0.30 : cb.tier === 2 ? 0.20 : 0.12) * warmBreath;
          ctx.strokeStyle = `rgba(254, 243, 199, ${rimAlpha.toFixed(3)})`;
          ctx.lineWidth = cb.tier === 3 ? Math.max(1.2, lineW * 1.4) : lineW;
        } else {
          ctx.strokeStyle = palette.buildingStroke;
          ctx.lineWidth = lineW;
        }
        ctx.stroke(cb.fillPath);
      }
      ctx.restore();
    }

    // 2. 巴黎风情 synthetic residential (2-slope pitched roofs + dormers), commercial & gatehouse buildings
    if (this.zoom >= 0.30 && this.campusDetails.homeBuildings.length > 0) {
      ctx.save();
      for (const hb of this.campusDetails.homeBuildings) {
        const hs = hb.kind === 'residential' ? 1.1 : 0.65;
        ctx.fillStyle = palette.isDark ? 'rgba(2, 6, 23, 0.52)' : 'rgba(15, 23, 42, 0.20)';
        ctx.beginPath();
        ctx.moveTo(hb.ring[0].x + shadowDx * hs, hb.ring[0].y + shadowDy * hs);
        for (let i = 1; i < hb.ring.length; i += 1) {
          ctx.lineTo(hb.ring[i].x + shadowDx * hs, hb.ring[i].y + shadowDy * hs);
        }
        ctx.closePath();
        ctx.fill();
      }

      for (const hb of this.campusDetails.homeBuildings) {
        if (hb.kind === 'residential' && hb.ridgeLine && hb.ring.length >= 4) {
          // Two-slope pitched roof shading (sunlit SE south slope vs shaded NW north slope)
          const [r0, r1] = hb.ridgeLine;
          const southSlope = [hb.ring[0], hb.ring[1], r1, r0];
          const northSlope = [r0, r1, hb.ring[2], hb.ring[3]];

          tracePolyline(ctx, southSlope, true);
          ctx.fillStyle = palette.isDark ? '#334155' : '#687586';
          ctx.fill();

          tracePolyline(ctx, northSlope, true);
          ctx.fillStyle = palette.isDark ? '#243042' : '#4B5666';
          ctx.fill();

          // Architectural dormer / skylight stairwell vents along slopes
          if (this.zoom >= 0.72) {
            const dxR = r1.x - r0.x;
            const dyR = r1.y - r0.y;
            const rLen = Math.hypot(dxR, dyR) || 1;
            const ux = dxR / rLen;
            const uy = dyR / rLen;
            const nx = -uy;
            const ny = ux;
            ctx.fillStyle = palette.isDark ? '#475569' : '#CBD5E1';
            for (const t of [0.25, 0.5, 0.75]) {
              const bx = r0.x + dxR * t + nx * 1.4;
              const by = r0.y + dyR * t + ny * 1.4;
              const box = [
                { x: bx - ux * 1.2 - nx * 0.8, y: by - uy * 1.2 - ny * 0.8 },
                { x: bx + ux * 1.2 - nx * 0.8, y: by + uy * 1.2 - ny * 0.8 },
                { x: bx + ux * 1.2 + nx * 0.8, y: by + uy * 1.2 + ny * 0.8 },
                { x: bx - ux * 1.2 + nx * 0.8, y: by - uy * 1.2 + ny * 0.8 },
              ];
              tracePolyline(ctx, box, true);
              ctx.fill();
            }
          }

          // Bright architectural ridge beam
          if (this.zoom >= 0.55) {
            ctx.strokeStyle = palette.isDark ? 'rgba(203, 213, 225, 0.45)' : 'rgba(241, 245, 249, 0.65)';
            ctx.lineWidth = 1.1;
            ctx.beginPath();
            ctx.moveTo(r0.x, r0.y);
            ctx.lineTo(r1.x, r1.y);
            ctx.stroke();
          }

          tracePolyline(ctx, hb.ring, true);
          ctx.strokeStyle = palette.isDark
            ? `rgba(254, 243, 199, ${(0.22 * warmBreath).toFixed(3)})`
            : '#CBD5E1';
          ctx.lineWidth = Math.max(0.95, 0.9 / Math.max(this.zoom, 0.08));
          ctx.stroke();
        } else {
          tracePolyline(ctx, hb.ring, true);
          if (hb.kind === 'commercial') {
            ctx.fillStyle = palette.isDark ? '#334155' : '#64748b';
            ctx.strokeStyle = palette.isDark ? '#64748b' : '#cbd5e1';
          } else {
            ctx.fillStyle = palette.isDark ? '#475569' : '#d97706';
            ctx.strokeStyle = palette.isDark ? '#fbbf24' : '#fef3c7';
          }
          ctx.lineWidth = Math.max(0.9, 0.9 / Math.max(this.zoom, 0.08));
          ctx.fill();
          ctx.stroke();
        }
      }
      ctx.restore();
    }

    // 3. 七宝鑫都 real OSM school buildings (elevated 2.5D roofs, metallic sheen, gym trusses & solar/skylight strips)
    if (schoolBuildings.length > 0) {
      ctx.save();
      ctx.fillStyle = palette.isDark ? 'rgba(2, 6, 23, 0.54)' : 'rgba(15, 23, 42, 0.22)';
      for (const b of schoolBuildings) {
        if (b.ring.length < 3) continue;
        ctx.beginPath();
        ctx.moveTo(b.ring[0].x + shadowDx * 1.25, b.ring[0].y + shadowDy * 1.25);
        for (let i = 1; i < b.ring.length; i += 1) {
          ctx.lineTo(b.ring[i].x + shadowDx * 1.25, b.ring[i].y + shadowDy * 1.25);
        }
        ctx.closePath();
        ctx.fill();
      }

      for (const b of schoolBuildings) {
        if (b.ring.length < 3) continue;
        const xs = b.ring.map((p) => p.x);
        const ys = b.ring.map((p) => p.y);
        const minX = Math.min(...xs);
        const maxX = Math.max(...xs);
        const minY = Math.min(...ys);
        const maxY = Math.max(...ys);
        const cx = (minX + maxX) * 0.5;
        const cy = (minY + maxY) * 0.5;

        tracePolyline(ctx, b.ring, true);
        ctx.fillStyle = palette.isDark ? '#3a3026' : '#525866';
        ctx.fill();

        // Clipped roof sheen gradient + structural gym truss ribs or solar/skylight panels
        if (this.zoom >= 0.55) {
          ctx.save();
          tracePolyline(ctx, b.ring, true);
          ctx.clip();

          const sheen = ctx.createLinearGradient(minX, maxY, maxX, minY);
          if (palette.isDark) {
            sheen.addColorStop(0, 'rgba(251, 191, 36, 0.12)');
            sheen.addColorStop(1, 'rgba(15, 23, 42, 0.18)');
          } else {
            sheen.addColorStop(0, 'rgba(255, 255, 255, 0.18)');
            sheen.addColorStop(1, 'rgba(15, 23, 42, 0.10)');
          }
          ctx.fillStyle = sheen;
          ctx.fillRect(minX, minY, maxX - minX, maxY - minY);

          if (this.zoom >= 0.62) {
            if (b.id === 1066289859) {
              // 体育馆 transverse steel roof truss ribs (tinysha hangar style)
              ctx.strokeStyle = palette.isDark ? 'rgba(251, 191, 36, 0.32)' : 'rgba(226, 232, 240, 0.42)';
              ctx.lineWidth = 1.1;
              ctx.beginPath();
              for (let x = minX + 6; x < maxX; x += 6.5) {
                ctx.moveTo(x, minY);
                ctx.lineTo(x, maxY);
              }
              ctx.stroke();
            } else {
              // Teaching wing skylight / rooftop collector strips
              ctx.fillStyle = palette.isDark ? 'rgba(56, 189, 248, 0.22)' : 'rgba(147, 197, 253, 0.42)';
              const stripW = (maxX - minX) * 0.42;
              ctx.fillRect(cx - stripW * 0.5, cy - 2.2, stripW, 4.4);
            }
          }
          ctx.restore();
        }

        // Crisp eave & inner parapet rim
        tracePolyline(ctx, b.ring, true);
        ctx.strokeStyle = palette.isDark ? '#d97706' : '#e2e8f0';
        ctx.lineWidth = Math.max(1.0, 1.0 / Math.max(this.zoom, 0.08));
        ctx.stroke();

        if (this.zoom >= 0.72) {
          const inset = b.ring.map((pt) => ({
            x: cx + (pt.x - cx) * 0.84,
            y: cy + (pt.y - cy) * 0.84,
          }));
          ctx.save();
          ctx.strokeStyle = palette.isDark ? 'rgba(251, 191, 36, 0.30)' : 'rgba(226, 232, 240, 0.38)';
          ctx.lineWidth = 0.8;
          tracePolyline(ctx, inset, true);
          ctx.stroke();
          ctx.restore();
        }
      }
      ctx.restore();
    }

    // 3b. 北外田园 campus buildings (2-slope pitched academic, tall dorm mechanical units, lattice gym, floodlit tower, red gate)
    if (this.zoom >= 0.30 && this.campusDetails.tianyuanBuildings.length > 0) {
      ctx.save();
      ctx.fillStyle = palette.isDark ? 'rgba(2, 6, 23, 0.56)' : 'rgba(15, 23, 42, 0.24)';
      for (const tb of this.campusDetails.tianyuanBuildings) {
        const hs = tb.heightScale ?? 1.1;
        ctx.beginPath();
        ctx.moveTo(tb.ring[0].x + shadowDx * hs, tb.ring[0].y + shadowDy * hs);
        for (let i = 1; i < tb.ring.length; i += 1) {
          ctx.lineTo(tb.ring[i].x + shadowDx * hs, tb.ring[i].y + shadowDy * hs);
        }
        ctx.closePath();
        ctx.fill();
      }

      for (const tb of this.campusDetails.tianyuanBuildings) {
        if (
          (tb.kind === 'academic' || tb.kind === 'dining') &&
          tb.ridgeLine &&
          tb.ridgeLine.length >= 2 &&
          tb.ring.length >= 4
        ) {
          const [r0, r1] = tb.ridgeLine;
          const e01x = tb.ring[1].x - tb.ring[0].x;
          const e01y = tb.ring[1].y - tb.ring[0].y;
          const rx = r1.x - r0.x;
          const ry = r1.y - r0.y;
          const dot = Math.abs((e01x * rx + e01y * ry) / ((Math.hypot(e01x, e01y) || 1) * (Math.hypot(rx, ry) || 1)));
          const slopeA = dot > 0.7 ? [tb.ring[0], tb.ring[1], r1, r0] : [tb.ring[0], r0, r1, tb.ring[3]];
          const slopeB = dot > 0.7 ? [r0, r1, tb.ring[2], tb.ring[3]] : [r0, tb.ring[1], tb.ring[2], r1];

          tracePolyline(ctx, slopeA, true);
          ctx.fillStyle = palette.isDark ? '#3c3650' : '#576373';
          ctx.fill();
          tracePolyline(ctx, slopeB, true);
          ctx.fillStyle = palette.isDark ? '#2b273a' : '#3f4856';
          ctx.fill();

          if (this.zoom >= 0.65) {
            ctx.strokeStyle = palette.isDark ? 'rgba(203, 213, 225, 0.42)' : 'rgba(241, 245, 249, 0.58)';
            ctx.lineWidth = 1.05;
            ctx.beginPath();
            ctx.moveTo(r0.x, r0.y);
            ctx.lineTo(r1.x, r1.y);
            ctx.stroke();

            // Subtle rooftop skylight strips on main academic wings
            if (dot > 0.7) {
              const ux = rx / (Math.hypot(rx, ry) || 1);
              const uy = ry / (Math.hypot(rx, ry) || 1);
              const nx = -uy;
              const ny = ux;
              ctx.fillStyle = palette.isDark ? 'rgba(125, 211, 252, 0.25)' : 'rgba(186, 230, 253, 0.55)';
              for (const t of [0.28, 0.72]) {
                const bx = r0.x + rx * t + nx * 2.0;
                const by = r0.y + ry * t + ny * 2.0;
                tracePolyline(
                  ctx,
                  [
                    { x: bx - ux * 3.0 - nx * 1.1, y: by - uy * 3.0 - ny * 1.1 },
                    { x: bx + ux * 3.0 - nx * 1.1, y: by + uy * 3.0 - ny * 1.1 },
                    { x: bx + ux * 3.0 + nx * 1.1, y: by + uy * 3.0 + ny * 1.1 },
                    { x: bx - ux * 3.0 + nx * 1.1, y: by - uy * 3.0 + ny * 1.1 },
                  ],
                  true,
                );
                ctx.fill();
              }
            }
          }

          tracePolyline(ctx, tb.ring, true);
          ctx.strokeStyle = palette.isDark
            ? `rgba(196, 181, 253, ${(0.55 * warmBreath).toFixed(3)})`
            : '#e2e8f0';
          ctx.lineWidth = Math.max(1.0, 1.0 / Math.max(this.zoom, 0.08));
          ctx.stroke();
        } else if (tb.kind === 'gatehouse' && tb.ring.length >= 4) {
          // Bright terracotta-red pitched gate roof (都莲路主校门)
          const gmid0 = { x: (tb.ring[0].x + tb.ring[3].x) * 0.5, y: (tb.ring[0].y + tb.ring[3].y) * 0.5 };
          const gmid1 = { x: (tb.ring[1].x + tb.ring[2].x) * 0.5, y: (tb.ring[1].y + tb.ring[2].y) * 0.5 };
          tracePolyline(ctx, [tb.ring[0], tb.ring[1], gmid1, gmid0], true);
          ctx.fillStyle = '#ef4444';
          ctx.fill();
          tracePolyline(ctx, [gmid0, gmid1, tb.ring[2], tb.ring[3]], true);
          ctx.fillStyle = '#b91c1c';
          ctx.fill();
          ctx.strokeStyle = '#fee2e2';
          ctx.lineWidth = 1.0;
          tracePolyline(ctx, tb.ring, true);
          ctx.stroke();
        } else {
          tracePolyline(ctx, tb.ring, true);
          if (tb.kind === 'tower') {
            ctx.fillStyle = palette.isDark ? '#94a3b8' : '#f8fafc';
            ctx.strokeStyle = palette.isDark ? '#e2e8f0' : '#64748b';
          } else if (tb.kind === 'dormitory') {
            ctx.fillStyle = palette.isDark ? '#475569' : '#eef2f6';
            ctx.strokeStyle = palette.isDark ? '#cbd5e1' : '#94a3b8';
          } else {
            // gym
            ctx.fillStyle = palette.isDark ? '#243b53' : '#47515e';
            ctx.strokeStyle = palette.isDark ? '#60a5fa' : '#cbd5e1';
          }
          ctx.lineWidth = Math.max(1.0, 1.0 / Math.max(this.zoom, 0.08));
          ctx.fill();
          ctx.stroke();

          if (tb.kind === 'dormitory' && tb.ring.length >= 4 && this.zoom >= 0.65) {
            // Recessed parapet rim + 3 rooftop elevator/solar mechanical boxes
            const inset = tb.ring.map((pt) => ({
              x: tb.center.x + (pt.x - tb.center.x) * 0.86,
              y: tb.center.y + (pt.y - tb.center.y) * 0.78,
            }));
            ctx.strokeStyle = palette.isDark ? 'rgba(203, 213, 225, 0.35)' : 'rgba(148, 163, 184, 0.55)';
            ctx.lineWidth = 0.8;
            tracePolyline(ctx, inset, true);
            ctx.stroke();

            if (tb.ridgeLine && tb.ridgeLine.length >= 2) {
              const [r0, r1] = tb.ridgeLine;
              const dx = r1.x - r0.x;
              const dy = r1.y - r0.y;
              const len = Math.hypot(dx, dy) || 1;
              const ux = dx / len;
              const uy = dy / len;
              const nx = -uy;
              const ny = ux;
              ctx.fillStyle = palette.isDark ? '#64748b' : '#cbd5e1';
              for (const t of [0.22, 0.5, 0.78]) {
                const bx = r0.x + dx * t;
                const by = r0.y + dy * t;
                tracePolyline(
                  ctx,
                  [
                    { x: bx - ux * 3.0 - nx * 1.8, y: by - uy * 3.0 - ny * 1.8 },
                    { x: bx + ux * 3.0 - nx * 1.8, y: by + uy * 3.0 - ny * 1.8 },
                    { x: bx + ux * 3.0 + nx * 1.8, y: by + uy * 3.0 + ny * 1.8 },
                    { x: bx - ux * 3.0 + nx * 1.8, y: by - uy * 3.0 + ny * 1.8 },
                  ],
                  true,
                );
                ctx.fill();
              }
            }
          }

          if (tb.skylightRing && this.zoom >= 0.55) {
            ctx.fillStyle = palette.isDark ? 'rgba(96, 165, 250, 0.28)' : 'rgba(186, 230, 253, 0.62)';
            ctx.strokeStyle = palette.isDark ? 'rgba(147, 197, 253, 0.55)' : 'rgba(59, 130, 246, 0.48)';
            ctx.lineWidth = 0.9;
            tracePolyline(ctx, tb.skylightRing, true);
            ctx.fill();
            ctx.stroke();

            // Double-direction structural lattice ribs inside skylight (tinyaoh 3F atrium style)
            if (tb.skylightRing.length >= 4 && this.zoom >= 0.68) {
              const sk = tb.skylightRing;
              ctx.strokeStyle = palette.isDark ? 'rgba(148, 163, 184, 0.40)' : 'rgba(71, 85, 105, 0.36)';
              ctx.lineWidth = 0.75;
              for (const t of [0.25, 0.5, 0.75]) {
                ctx.beginPath();
                ctx.moveTo(sk[0].x + (sk[1].x - sk[0].x) * t, sk[0].y + (sk[1].y - sk[0].y) * t);
                ctx.lineTo(sk[3].x + (sk[2].x - sk[3].x) * t, sk[3].y + (sk[2].y - sk[3].y) * t);
                ctx.moveTo(sk[0].x + (sk[3].x - sk[0].x) * t, sk[0].y + (sk[3].y - sk[0].y) * t);
                ctx.lineTo(sk[1].x + (sk[2].x - sk[1].x) * t, sk[1].y + (sk[2].y - sk[1].y) * t);
                ctx.stroke();
              }
            }
          }

          if (tb.trussLines && this.zoom >= 0.65) {
            ctx.strokeStyle = palette.isDark ? 'rgba(147, 197, 253, 0.35)' : 'rgba(203, 213, 225, 0.42)';
            ctx.lineWidth = 0.9;
            for (const [a, b] of tb.trussLines) {
              ctx.beginPath();
              ctx.moveTo(a.x, a.y);
              ctx.lineTo(b.x, b.y);
              ctx.stroke();
            }
          }

          if (tb.crossLines && this.zoom >= 0.50) {
            if (palette.isDark) {
              const halo = ctx.createRadialGradient(tb.center.x, tb.center.y, 1, tb.center.x, tb.center.y, 16);
              halo.addColorStop(0, 'rgba(250, 204, 21, 0.28)');
              halo.addColorStop(1, 'rgba(250, 204, 21, 0)');
              ctx.fillStyle = halo;
              ctx.beginPath();
              ctx.arc(tb.center.x, tb.center.y, 16, 0, Math.PI * 2);
              ctx.fill();
            }
            ctx.strokeStyle = palette.isDark ? '#fef3c7' : '#64748b';
            ctx.lineWidth = 0.9;
            for (const [a, b] of tb.crossLines) {
              ctx.beginPath();
              ctx.moveTo(a.x, a.y);
              ctx.lineTo(b.x, b.y);
              ctx.stroke();
            }
            // Gold spire finial
            ctx.fillStyle = '#f59e0b';
            ctx.beginPath();
            ctx.arc(tb.center.x, tb.center.y, 1.8, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }
      ctx.restore();
    }

    // 4. Multi-layered miniature tree canopies (SE shadow -> forest base -> emerald crown -> NW sunlit highlight)
    if (this.zoom >= 0.40) {
      ctx.save();
      const allTrees = [
        ...this.campusDetails.homeTrees,
        ...this.campusDetails.schoolTrees,
        ...this.campusDetails.tianyuanTrees,
      ];
      for (const tr of allTrees) {
        ctx.fillStyle = palette.isDark ? 'rgba(2, 6, 23, 0.38)' : 'rgba(15, 23, 42, 0.16)';
        ctx.beginPath();
        ctx.arc(tr.x + 1.8, tr.y - 1.8, tr.r, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = palette.isDark ? '#14532d' : '#2d6a4f';
        ctx.beginPath();
        ctx.arc(tr.x, tr.y, tr.r, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = palette.isDark ? '#15803d' : '#4caf50';
        ctx.beginPath();
        ctx.arc(tr.x - tr.r * 0.06, tr.y + tr.r * 0.06, tr.r * 0.84, 0, Math.PI * 2);
        ctx.fill();

        if (this.zoom >= 0.62) {
          ctx.fillStyle = palette.isDark ? '#22c55e' : '#81c784';
          ctx.beginPath();
          ctx.arc(tr.x - tr.r * 0.24, tr.y + tr.r * 0.24, tr.r * 0.48, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.restore();
    }

    // 5. Highlighted Home & School crisp boundary borders + POI buildings
    for (const lm of this.world.landmarks) {
      if (lm.category === 'park' || lm.ring.length < 3) continue;
      ctx.save();
      if (lm.category === 'home') {
        ctx.strokeStyle = palette.homeHighlightStroke;
        ctx.lineWidth = Math.max(2.2, 2.4 / Math.max(this.zoom, 0.06));
        tracePolyline(ctx, lm.ring, true);
        ctx.stroke();
      } else if (lm.category === 'school') {
        ctx.strokeStyle = palette.schoolHighlightStroke;
        ctx.lineWidth = Math.max(2.2, 2.4 / Math.max(this.zoom, 0.06));
        tracePolyline(ctx, lm.ring, true);
        ctx.stroke();
      } else if (lm.category === 'campus') {
        ctx.strokeStyle = palette.isDark ? '#a78bfa' : '#7c3aed';
        ctx.lineWidth = Math.max(2.2, 2.4 / Math.max(this.zoom, 0.06));
        tracePolyline(ctx, lm.ring, true);
        ctx.stroke();
      } else {
        ctx.fillStyle = palette.isDark ? 'rgba(148, 163, 184, 0.16)' : 'rgba(148, 163, 184, 0.22)';
        ctx.strokeStyle = palette.isDark ? 'rgba(148, 163, 184, 0.45)' : 'rgba(100, 116, 139, 0.5)';
        ctx.lineWidth = Math.max(1.2, 1.1 / Math.max(this.zoom, 0.06));
        tracePolyline(ctx, lm.ring, true);
        ctx.fill();
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  private drawCompoundBorders(ctx: CanvasRenderingContext2D, palette: WorldPalette): void {
    for (const lm of this.world.landmarks) {
      if (
        (lm.category !== 'home' && lm.category !== 'school' && lm.category !== 'campus') ||
        lm.ring.length < 3
      ) {
        continue;
      }
      ctx.save();
      ctx.strokeStyle =
        lm.category === 'home'
          ? palette.homeHighlightStroke
          : lm.category === 'campus'
            ? palette.isDark
              ? '#a78bfa'
              : '#7c3aed'
            : palette.schoolHighlightStroke;
      ctx.lineWidth = Math.max(2.2, 2.4 / Math.max(this.zoom, 0.06));
      tracePolyline(ctx, lm.ring, true);
      ctx.stroke();
      ctx.restore();
    }
  }

  private drawCampusMicroLife(ctx: CanvasRenderingContext2D, nowSec: number): void {
    if (this.zoom < 0.65 || this.microLifeAgents.length === 0) return;
    ctx.save();
    for (const ag of this.microLifeAgents) {
      const px = ag.x + Math.sin(nowSec * ag.speed + ag.phase) * ag.rx;
      const py = ag.y + Math.cos(nowSec * ag.speed * 0.85 + ag.phase) * ag.ry;
      ctx.fillStyle = ag.color;
      ctx.fillRect(px - 0.85, py - 0.85, 1.7, 1.7);
    }
    ctx.restore();
  }

  private drawWorldClouds(ctx: CanvasRenderingContext2D, dtSec: number, palette: WorldPalette): void {
    if (palette.isDark) return;
    ctx.save();
    for (const c of this.clouds) {
      c.x += c.speed * dtSec;
      if (c.x > 3800) c.x = -2000;
      ctx.fillStyle = `rgba(255, 255, 255, ${c.alpha.toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(c.x, c.y, c.r, 0, Math.PI * 2);
      ctx.arc(c.x + c.r * 0.55, c.y - c.r * 0.18, c.r * 0.72, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  private reservePriorityLabelRects(ctx: CanvasRenderingContext2D): void {
    for (const lm of this.world.landmarks) {
      if (lm.category !== 'home' && lm.category !== 'school' && lm.category !== 'campus') continue;
      const isHome = lm.category === 'home';
      const isCampus = lm.category === 'campus';
      const title = isHome
        ? '🏠 巴黎风情 · 名仕世家花苑（申北路566弄）'
        : isCampus
          ? '🏫 北京外国语大学附属上海闵行田园高级中学'
          : '🎓 七宝中学附属鑫都实验中学';
      const sub = isHome
        ? '起点 HOME'
        : isCampus
          ? '都莲路62号 · 北外田园高中'
          : '终点 SCHOOL · 联农路626号';
      let anchorX = lm.center.x;
      let anchorY = lm.center.y;
      if (this.zoom >= 1.0 && lm.ring.length >= 3) {
        anchorY = Math.max(...lm.ring.map((p) => p.y)) + 8;
      }
      ctx.font = '700 11px Inter, "PingFang SC", sans-serif';
      const w1 = ctx.measureText(title).width;
      ctx.font = '600 9.5px Inter, "PingFang SC", sans-serif';
      const w2 = ctx.measureText(sub).width;
      const boxW = Math.max(w1, w2) + 18;
      const boxH = 34;
      this.tryReserveLabelRect(anchorX, anchorY, -boxW / 2, -boxH - 8, boxW, boxH, true);
    }

    if (this.zoom >= 0.45) {
      const gates = [
        { label: '南门(申北路566弄)', x: -648, y: 1760, dx: 12, dy: -22 },
        { label: '巴黎风情西门', x: -788, y: 1852, dx: 12, dy: -20 },
        { label: '联农路校门(626号)', x: 595, y: -1522, dx: 8, dy: 8 },
        ...this.campusDetails.tianyuanGates,
      ];
      ctx.font = '700 9.5px Inter, "PingFang SC", sans-serif';
      for (const gate of gates) {
        const tw = ctx.measureText(gate.label).width;
        this.tryReserveLabelRect(gate.x, gate.y, gate.dx, gate.dy, tw + 12, 16, true);
      }
    }
  }

  private drawCampusLabels(ctx: CanvasRenderingContext2D, palette: WorldPalette): void {
    // Zoom-gated surrounding residential/kindergarten zone labels, POI nodes & campus micro-labels
    if (this.zoom >= 0.62) {
      for (const z of this.world.zones) {
        if (!z.name || z.kind === 'grassland') continue;
        if (z.kind !== 'residential' && this.zoom < 0.72) continue;
        const text = z.kind === 'kindergarten' ? `🧸 ${z.name}` : z.name;
        ctx.font = '600 9.5px Inter, "PingFang SC", sans-serif';
        const tw = ctx.measureText(text).width;
        if (!this.tryReserveLabelRect(z.center.x, z.center.y, -tw / 2 - 5, -8, tw + 10, 16, false, 2)) continue;
        this.withUprightScreenAt(ctx, z.center.x, z.center.y, () => {
          ctx.font = '600 9.5px Inter, "PingFang SC", sans-serif';
          ctx.fillStyle = palette.isDark ? 'rgba(15, 23, 42, 0.76)' : 'rgba(255, 255, 255, 0.84)';
          ctx.strokeStyle = palette.isDark ? 'rgba(148, 163, 184, 0.24)' : 'rgba(100, 116, 139, 0.26)';
          ctx.lineWidth = 0.8;
          roundedRect(ctx, -tw / 2 - 5, -8, tw + 10, 16, 6);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = palette.mutedText;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(text, 0, 0.5);
        });
      }
    }

    if (this.zoom >= 0.72) {
      for (const poi of this.world.poiNodes) {
        if (poi.kind !== 'bus_stop' && this.zoom < 0.85) continue;
        const icon =
          poi.kind === 'supermarket'
            ? '🛒 '
            : poi.kind === 'fuel'
              ? '⛽ '
              : poi.kind === 'bus_stop'
                ? '🚏 '
                : '';
        const text = `${icon}${poi.name}`;
        ctx.font = '600 9.5px Inter, "PingFang SC", sans-serif';
        const tw = ctx.measureText(text).width;
        if (!this.tryReserveLabelRect(poi.x, poi.y, -tw / 2 - 5, -8, tw + 10, 16, false, 2)) continue;
        this.withUprightScreenAt(ctx, poi.x, poi.y, () => {
          ctx.font = '600 9.5px Inter, "PingFang SC", sans-serif';
          ctx.fillStyle = palette.isDark ? 'rgba(15, 23, 42, 0.88)' : 'rgba(255, 255, 255, 0.92)';
          ctx.strokeStyle = palette.isDark ? 'rgba(56, 189, 248, 0.35)' : 'rgba(59, 130, 246, 0.35)';
          ctx.lineWidth = 0.9;
          roundedRect(ctx, -tw / 2 - 5, -8, tw + 10, 16, 6);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = palette.labelText;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(text, 0, 0.5);
        });
      }
    }

    if (this.zoom >= 0.46) {
      const seenPois = new Set<string>();
      for (const lm of this.world.landmarks) {
        if (lm.category !== 'poi' || !lm.name) continue;
        const norm = lm.name.replace(/\s+/g, '');
        if (seenPois.has(norm)) continue;
        seenPois.add(norm);
        ctx.font = '600 10px Inter, "PingFang SC", sans-serif';
        const tw = ctx.measureText(lm.name).width;
        if (!this.tryReserveLabelRect(lm.center.x, lm.center.y, -tw / 2 - 6, -9, tw + 12, 18, false, 4)) continue;
        this.withUprightScreenAt(ctx, lm.center.x, lm.center.y, () => {
          ctx.font = '600 10px Inter, "PingFang SC", sans-serif';
          ctx.fillStyle = palette.pillBg;
          ctx.strokeStyle = palette.pillBorder;
          ctx.lineWidth = 1;
          roundedRect(ctx, -tw / 2 - 6, -9, tw + 12, 18, 9);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = palette.mutedText;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(lm.name, 0, 0.5);
        });
      }
    }

    if (this.zoom >= 0.90) {
      for (const ml of this.campusDetails.microLabels) {
        ctx.font = '600 9px Inter, "PingFang SC", sans-serif';
        const tw = ctx.measureText(ml.text).width;
        if (!this.tryReserveLabelRect(ml.x, ml.y, -tw / 2 - 5, -7.5, tw + 10, 15, false, 1)) continue;
        this.withUprightScreenAt(ctx, ml.x, ml.y, () => {
          ctx.font = '600 9px Inter, "PingFang SC", sans-serif';
          ctx.fillStyle = palette.isDark ? 'rgba(15, 23, 42, 0.86)' : 'rgba(255, 255, 255, 0.90)';
          ctx.strokeStyle =
            ml.kind === 'garden' || ml.kind === 'sports'
              ? 'rgba(16, 185, 129, 0.45)'
              : ml.kind === 'academic'
                ? 'rgba(217, 119, 6, 0.45)'
                : 'rgba(59, 130, 246, 0.40)';
          ctx.lineWidth = 0.8;
          roundedRect(ctx, -tw / 2 - 5, -7.5, tw + 10, 15, 6);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = palette.labelText;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(ml.text, 0, 0.5);
        });
      }
    }
  }

  private drawLandmarkBadges(ctx: CanvasRenderingContext2D, palette: WorldPalette): void {
    for (const lm of this.world.landmarks) {
      if (lm.category !== 'home' && lm.category !== 'school' && lm.category !== 'campus') continue;
      const isHome = lm.category === 'home';
      const isCampus = lm.category === 'campus';
      const title = isHome
        ? '🏠 巴黎风情 · 名仕世家花苑（申北路566弄）'
        : isCampus
          ? '🏫 北京外国语大学附属上海闵行田园高级中学'
          : '🎓 七宝中学附属鑫都实验中学';
      const sub = isHome
        ? '起点 HOME'
        : isCampus
          ? '都莲路62号 · 北外田园高中'
          : '终点 SCHOOL · 联农路626号';
      const accent = isHome
        ? palette.homeHighlightStroke
        : isCampus
          ? palette.isDark
            ? '#a78bfa'
            : '#7c3aed'
          : palette.schoolHighlightStroke;

      // When zoomed in closely, lift badge to the northern edge so central gardens & campus buildings stay clear
      let anchorX = lm.center.x;
      let anchorY = lm.center.y;
      if (this.zoom >= 1.0 && lm.ring.length >= 3) {
        const maxY = Math.max(...lm.ring.map((p) => p.y));
        anchorY = maxY + 8;
      }

      this.withUprightScreenAt(ctx, anchorX, anchorY, () => {
        ctx.font = '700 11px Inter, "PingFang SC", sans-serif';
        const w1 = ctx.measureText(title).width;
        ctx.font = '600 9.5px Inter, "PingFang SC", sans-serif';
        const w2 = ctx.measureText(sub).width;
        const boxW = Math.max(w1, w2) + 18;
        const boxH = 34;

        ctx.fillStyle = palette.isDark ? 'rgba(15, 23, 42, 0.92)' : 'rgba(255, 255, 255, 0.95)';
        ctx.strokeStyle = accent;
        ctx.lineWidth = 1.6;
        roundedRect(ctx, -boxW / 2, -boxH - 8, boxW, boxH, 10);
        ctx.fill();
        ctx.stroke();

        // Anchor dot
        ctx.fillStyle = accent;
        ctx.beginPath();
        ctx.arc(0, 0, 4, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = palette.labelText;
        ctx.font = '700 11px Inter, "PingFang SC", sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillText(title, 0, -boxH - 3);

        ctx.fillStyle = accent;
        ctx.font = '600 9.5px Inter, "PingFang SC", sans-serif';
        ctx.fillText(sub, 0, -boxH + 13);
      });
    }
  }

  private drawRoads(ctx: CanvasRenderingContext2D, palette: WorldPalette, nightLamps: boolean): void {
    const minor: typeof this.world.roads = [];
    const tertiary: typeof this.world.roads = [];
    const secondary: typeof this.world.roads = [];
    const primary: typeof this.world.roads = [];
    const trunk: typeof this.world.roads = [];

    for (const road of this.world.roads) {
      if (road.kind === 'trunk') trunk.push(road);
      else if (road.kind === 'primary') primary.push(road);
      else if (road.kind === 'secondary') secondary.push(road);
      else if (road.kind === 'tertiary') tertiary.push(road);
      else minor.push(road);
    }

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const drawBatch = (roads: typeof this.world.roads, widthMeters: number, color: string): void => {
      if (roads.length === 0) return;
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(widthMeters, widthMeters * 0.65);
      ctx.beginPath();
      for (const r of roads) {
        if (r.points.length < 2) continue;
        ctx.moveTo(r.points[0].x, r.points[0].y);
        for (let i = 1; i < r.points.length; i += 1) {
          ctx.lineTo(r.points[i].x, r.points[i].y);
        }
      }
      ctx.stroke();
    };

    const drawOffsetBatch = (
      roads: typeof this.world.roads,
      offsetM: number,
      widthMeters: number,
      color: string,
    ): void => {
      if (roads.length === 0) return;
      ctx.strokeStyle = color;
      ctx.lineWidth = widthMeters;
      ctx.beginPath();
      for (const r of roads) {
        if (r.points.length < 2) continue;
        const pts = offsetPolyline(r.points, offsetM);
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length; i += 1) {
          ctx.lineTo(pts[i].x, pts[i].y);
        }
      }
      ctx.stroke();
    };

    const curbColor = palette.isDark ? 'rgba(15, 23, 42, 0.90)' : 'rgba(100, 116, 139, 0.42)';

    // Minor, tertiary & secondary roads with crisp curb casings
    drawBatch(minor, 8.2, curbColor);
    drawBatch(minor, 6.2, palette.roadMinorBg);

    drawBatch(tertiary, 11.4, curbColor);
    drawBatch(tertiary, 9.2, palette.roadMinorBg);

    drawBatch(secondary, 15.2, curbColor);
    drawBatch(secondary, 12.8, palette.roadSecondaryBg);
    if (this.zoom >= 0.45) {
      ctx.setLineDash([8, 9]);
      drawBatch(secondary, 0.9, palette.isDark ? 'rgba(226, 232, 240, 0.25)' : 'rgba(255, 255, 255, 0.48)');
      ctx.setLineDash([]);
    }

    // Primary roads (中春路 / 沪闵路 / 银都路 / 金都路 / 颛兴路)
    drawBatch(primary, 22, palette.isDark ? 'rgba(15, 23, 42, 0.92)' : 'rgba(100, 116, 139, 0.65)');
    drawBatch(primary, 18.5, palette.roadPrimaryBg);

    if (this.zoom >= 0.42) {
      // Double amber/yellow median divider
      drawOffsetBatch(primary, -0.9, 0.85, palette.isDark ? '#b45309' : '#eab308');
      drawOffsetBatch(primary, 0.9, 0.85, palette.isDark ? '#b45309' : '#eab308');
    } else {
      ctx.setLineDash([12, 12]);
      drawBatch(primary, Math.max(1.1, 1.0 / Math.max(this.zoom, 0.06)), palette.roadLine);
      ctx.setLineDash([]);
    }
    if (this.zoom >= 0.58) {
      ctx.setLineDash([9, 10]);
      drawOffsetBatch(primary, -4.8, 0.75, palette.roadLine);
      drawOffsetBatch(primary, 4.8, 0.75, palette.roadLine);
      ctx.setLineDash([]);
    }

    // Elevated Humin Expwy / S4 trunk: SE viaduct shadow -> concrete parapet -> deck -> twin amber edge trims
    if (trunk.length > 0) {
      ctx.save();
      ctx.translate(7, -7);
      drawBatch(trunk, 23, palette.isDark ? 'rgba(2, 6, 23, 0.52)' : 'rgba(15, 23, 42, 0.26)');
      ctx.restore();

      drawBatch(trunk, 24, palette.isDark ? 'rgba(2, 6, 23, 0.90)' : 'rgba(71, 85, 105, 0.72)');
      drawBatch(trunk, 19.5, palette.isDark ? '#1e293b' : '#cbd5e1');

      if (this.zoom >= 0.35) {
        const edgeAmber = palette.isDark ? '#d97706' : '#f59e0b';
        drawOffsetBatch(trunk, -8.2, 1.15, edgeAmber);
        drawOffsetBatch(trunk, 8.2, 1.15, edgeAmber);
        ctx.setLineDash([10, 10]);
        drawBatch(trunk, 0.95, palette.isDark ? 'rgba(248, 250, 252, 0.42)' : 'rgba(255, 255, 255, 0.75)');
        ctx.setLineDash([]);
      }
    }

    // Subtle warm-amber intersection streetlamp glow pools at night
    if (nightLamps && this.zoom >= 0.48) {
      for (const ix of this.world.intersections) {
        const g = ctx.createRadialGradient(ix.x, ix.y, 1, ix.x, ix.y, 22);
        g.addColorStop(0, 'rgba(253, 224, 71, 0.16)');
        g.addColorStop(1, 'rgba(253, 224, 71, 0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(ix.x, ix.y, 22, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    ctx.restore();
  }

  private drawRoadLabels(ctx: CanvasRenderingContext2D, palette: WorldPalette): void {
    if (this.zoom < 0.28) return;
    for (const rl of this.roadLabels) {
      ctx.font = '600 10px Inter, "PingFang SC", sans-serif';
      const tw = ctx.measureText(rl.name).width;
      if (!this.tryReserveLabelRect(rl.x, rl.y, -tw / 2 - 5, -8, tw + 10, 16, false, 4)) continue;
      this.withUprightScreenAt(ctx, rl.x, rl.y, () => {
        ctx.font = '600 10px Inter, "PingFang SC", sans-serif';
        ctx.fillStyle = palette.isDark ? 'rgba(15, 23, 42, 0.86)' : 'rgba(248, 250, 252, 0.88)';
        ctx.strokeStyle = palette.pillBorder;
        ctx.lineWidth = 0.8;
        roundedRect(ctx, -tw / 2 - 5, -8, tw + 10, 16, 6);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = palette.isDark ? '#e2e8f0' : palette.mutedText;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(rl.name, 0, 0.5);
      });
    }
  }

  private drawWalkConnectors(ctx: CanvasRenderingContext2D, palette: WorldPalette): void {
    // 1. Zebra crosswalk stripes at the intersection crossings
    const crosswalkSegments: Array<[WorldPoint, WorldPoint]> = [
      [{ x: -736, y: 1714 }, { x: -768, y: 1700 }], // 中春路 × 申北路
      [{ x: 478, y: -1582 }, { x: 511, y: -1567 }], // 中春路 × 联农路 (东西向过中春路)
      [{ x: 511, y: -1567 }, { x: 519, y: -1584 }], // 中春路 × 联农路 (南北向过联农路)
      [{ x: 230, y: -1045 }, { x: 264, y: -1031 }], // 中春路 × 颛兴路
    ];

    ctx.save();
    ctx.strokeStyle = palette.isDark ? 'rgba(248, 250, 252, 0.72)' : 'rgba(255, 255, 255, 0.85)';
    ctx.lineCap = 'butt';
    ctx.lineWidth = Math.max(1.6, 1.5 / Math.max(this.zoom, 0.08));
    for (const [a, b] of crosswalkSegments) {
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const segLen = Math.hypot(dx, dy);
      if (segLen < 1) continue;
      const ux = dx / segLen;
      const uy = dy / segLen;
      // Normal perpendicular to crossing direction
      const nx = -uy;
      const ny = ux;
      const stripeHalf = 2.75;
      const count = segLen > 24 ? 7 : 5;
      for (let i = 0; i < count; i += 1) {
        const frac = (i + 0.5) / count;
        const cx = a.x + dx * frac;
        const cy = a.y + dy * frac;
        ctx.beginPath();
        ctx.moveTo(cx - nx * stripeHalf, cy - ny * stripeHalf);
        ctx.lineTo(cx + nx * stripeHalf, cy + ny * stripeHalf);
        ctx.stroke();
      }
    }
    ctx.restore();

    // 2. Dual-color walk connectors (emerald = outbound, sky-blue = return)
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const dashScale = 1 / Math.max(this.zoom, 0.15);

    for (const wc of this.world.walkConnectors) {
      if (wc.points.length < 2) continue;
      const isReturn = wc.kind === 'return';

      // Soft halo
      ctx.strokeStyle = isReturn
        ? 'rgba(56, 189, 248, 0.22)'
        : palette.isDark
          ? 'rgba(16, 185, 129, 0.24)'
          : 'rgba(16, 185, 129, 0.26)';
      ctx.lineWidth = Math.max(5.5, 6 / Math.max(this.zoom, 0.06));
      tracePolyline(ctx, wc.points, false);
      ctx.stroke();

      // Animated walking dash
      ctx.strokeStyle = isReturn ? '#38bdf8' : palette.walkPath;
      ctx.lineWidth = Math.max(2.4, 2.5 / Math.max(this.zoom, 0.06));
      ctx.setLineDash([7 * dashScale, 6 * dashScale]);
      ctx.lineDashOffset = -this.walkAnimPhase * dashScale * 0.45;
      tracePolyline(ctx, wc.points, false);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.restore();
  }

  private drawWalkAndGateBadges(ctx: CanvasRenderingContext2D, palette: WorldPalette): void {
    ctx.save();
    // 1. Walk connector timing pills (drawn above bus routes & trains)
    if (this.zoom >= 0.34) {
      for (const wc of this.world.walkConnectors) {
        if (wc.points.length < 2) continue;
        if (wc.id === 'walk-zhuanxing-school' && this.zoom < 0.55) continue;
        const isReturn = wc.kind === 'return';
        const anchor = wc.badgePoint ?? wc.points[Math.floor(wc.points.length / 2)];
        const text = wc.shortTag
          ? `🚶 ${wc.shortTag} ${wc.walkMinutes}m`
          : `🚶 ${wc.walkMinutes.toFixed(0)}m (${wc.distanceMeters}m)`;
        ctx.font = '600 9.5px Inter, "PingFang SC", sans-serif';
        const tw = ctx.measureText(text).width;
        if (this.tryReserveLabelRect(anchor.x, anchor.y, -tw / 2 - 6, -8, tw + 12, 16, false, 3)) {
          this.withUprightScreenAt(ctx, anchor.x, anchor.y, () => {
            ctx.font = '600 9.5px Inter, "PingFang SC", sans-serif';
            ctx.fillStyle = isReturn ? 'rgba(12, 74, 110, 0.92)' : 'rgba(6, 78, 59, 0.92)';
            ctx.strokeStyle = isReturn ? '#38bdf8' : '#34d399';
            ctx.lineWidth = 1;
            roundedRect(ctx, -tw / 2 - 6, -8, tw + 12, 16, 8);
            ctx.fill();
            ctx.stroke();
            ctx.fillStyle = isReturn ? '#f0f9ff' : '#ecfdf5';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(text, 0, 0.5);
          });
        }
      }
    }

    // 2. Compound & school gate markers when zoomed in
    if (this.zoom >= 0.45) {
      const gates: Array<{ label: string; x: number; y: number; accent: string; dx: number; dy: number }> = [
        { label: '南门(申北路566弄)', x: -648, y: 1760, accent: '#f59e0b', dx: 12, dy: -22 },
        { label: '巴黎风情西门', x: -788, y: 1852, accent: '#38bdf8', dx: 12, dy: -20 },
        { label: '联农路校门(626号)', x: 595, y: -1522, accent: '#10b981', dx: 8, dy: 8 },
        ...this.campusDetails.tianyuanGates,
      ];

      for (const gate of gates) {
        this.withUprightScreenAt(ctx, gate.x, gate.y, () => {
          ctx.fillStyle = gate.accent;
          ctx.beginPath();
          ctx.arc(0, 0, 3.6, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = palette.isDark ? '#0f172a' : '#ffffff';
          ctx.lineWidth = 1.2;
          ctx.stroke();

          ctx.font = '700 9.5px Inter, "PingFang SC", sans-serif';
          const tw = ctx.measureText(gate.label).width;
          const bx = gate.dx;
          const by = gate.dy;
          ctx.fillStyle = palette.isDark ? 'rgba(15, 23, 42, 0.90)' : 'rgba(255, 255, 255, 0.95)';
          ctx.strokeStyle = gate.accent;
          ctx.lineWidth = 1.1;
          roundedRect(ctx, bx, by, tw + 12, 16, 7);
          ctx.fill();
          ctx.stroke();

          ctx.fillStyle = palette.labelText;
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillText(gate.label, bx + 6, by + 8.5);
        });
      }
    }
    ctx.restore();
  }

  private drawRoutes(ctx: CanvasRenderingContext2D): void {
    const bgRoutes = this.world.routes.filter((r) => r.role === 'background');
    const primaryRoutes = this.world.routes.filter((r) => r.role === 'primary');

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Background routes first (subtle context)
    for (const r of bgRoutes) {
      if (r.points.length < 2) continue;
      ctx.save();
      ctx.globalAlpha = 0.28;
      ctx.strokeStyle = r.color;
      ctx.lineWidth = Math.max(2.2, 2.0 / Math.max(this.zoom, 0.08));
      tracePolyline(ctx, r.points, false);
      ctx.stroke();
      ctx.restore();
    }

    // Primary commute routes with slight lane offset so shared Zhongchun Rd segments remain distinct
    const offsetMap: Record<string, number> = {
      '闵行21路': -3.2,
      '闵行21路B线': 0,
      '747路': 3.2
    };

    for (const r of primaryRoutes) {
      if (r.points.length < 2) continue;
      // Emphasize southbound commute direction slightly more than northbound return
      const isSouth = r.direction === 'south';
      const offset = (offsetMap[r.lineName] ?? 0) * (this.zoom < 0.35 ? 1.8 : 1.0);
      const pts = offsetPolyline(r.points, offset);
      const isExpress = r.lineName === '闵行21路B线';

      ctx.save();
      ctx.globalAlpha = isSouth ? 0.85 : 0.36;
      ctx.strokeStyle = r.color;
      ctx.lineWidth = Math.max(isSouth ? 4.2 : 2.6, (isSouth ? 3.8 : 2.4) / Math.max(this.zoom, 0.1));
      if (isExpress) {
        const d = 10 / Math.max(this.zoom, 0.12);
        ctx.setLineDash([d, d * 0.7]);
      }
      tracePolyline(ctx, pts, false);
      ctx.stroke();
      ctx.restore();
    }

    ctx.restore();
  }

  private drawStops(
    ctx: CanvasRenderingContext2D,
    palette: WorldPalette,
    showLabels: boolean,
    selectedStopName: string | null = null
  ): void {
    const stopRadius = Math.max(4.5, 4.2 / Math.max(this.zoom, 0.08));
    const nowSec = performance.now() * 0.001;

    const seenStopLabelNames = new Set<string>();
    for (const stop of this.uniqueStops) {
      if (!stop.isKey && this.zoom < 0.45) continue;
      const isSelected = Boolean(selectedStopName && stop.name === selectedStopName);

      if (isSelected) {
        const pulse = 1 + 0.14 * Math.sin(nowSec * 5);
        ctx.save();
        ctx.strokeStyle = '#38bdf8';
        ctx.fillStyle = 'rgba(56, 189, 248, 0.22)';
        ctx.lineWidth = 2.2 / Math.max(this.zoom, 0.08);
        ctx.beginPath();
        ctx.arc(stop.x, stop.y, stopRadius * 2.5 * pulse, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }

      ctx.save();
      ctx.fillStyle = isSelected ? '#38bdf8' : stop.isCommute ? '#10b981' : palette.stopFill;
      ctx.strokeStyle = isSelected ? '#f0f9ff' : stop.isCommute ? '#ecfdf5' : palette.stopStroke;
      ctx.lineWidth = Math.max(1.5, 1.6 / Math.max(this.zoom, 0.08));
      ctx.beginPath();
      ctx.arc(
        stop.x,
        stop.y,
        isSelected ? stopRadius * 1.65 : stop.isCommute ? stopRadius * 1.45 : stopRadius,
        0,
        Math.PI * 2
      );
      ctx.fill();
      ctx.stroke();
      ctx.restore();

      if (!showLabels) continue;
      const shouldShowLabel =
        stop.isCommute || (stop.isKey && this.zoom >= 0.32) || this.zoom >= 0.82;
      if (!shouldShowLabel) continue;

      const isNorthOnly = stop.hasNorth && !stop.hasSouth;
      const tag =
        stop.name === '中春路申北路'
          ? isNorthOnly
            ? '返程 · 中春路申北路(北行)'
            : '上车站 · 中春路申北路'
          : stop.name === '中春路联农路'
            ? isNorthOnly
              ? '返程 · 中春路联农路(北行)'
              : '下车站 · 中春路联农路'
            : stop.name;
      if (!stop.isCommute) {
        if (seenStopLabelNames.has(stop.name)) continue;
        seenStopLabelNames.add(stop.name);
      }
      ctx.font = stop.isCommute
        ? '700 10.5px Inter, "PingFang SC", sans-serif'
        : '600 9.5px Inter, "PingFang SC", sans-serif';
      const tw = ctx.measureText(tag).width;
      const boxW = tw + 12;
      const placeLeft = stop.isCommute && !isNorthOnly;
      const px = placeLeft ? -10 - boxW : 10;
      const py = isNorthOnly ? -22 : -9;
      if (!this.tryReserveLabelRect(stop.x, stop.y, px, py, boxW, 18, false, 3)) continue;

      this.withUprightScreenAt(ctx, stop.x, stop.y, () => {
        ctx.font = stop.isCommute
          ? '700 10.5px Inter, "PingFang SC", sans-serif'
          : '600 9.5px Inter, "PingFang SC", sans-serif';

        ctx.fillStyle = isNorthOnly && stop.isCommute
          ? 'rgba(12, 74, 110, 0.90)'
          : stop.isCommute
            ? 'rgba(6, 95, 70, 0.92)'
            : palette.pillBg;
        ctx.strokeStyle = isNorthOnly && stop.isCommute
          ? '#38bdf8'
          : stop.isCommute
            ? '#34d399'
            : palette.pillBorder;
        ctx.lineWidth = stop.isCommute ? 1.4 : 1;
        roundedRect(ctx, px, py, boxW, 18, 9);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = stop.isCommute ? '#ecfdf5' : palette.labelText;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(tag, px + 6, py + 9.5);
      });
    }
  }

  private drawSignals(
    ctx: CanvasRenderingContext2D,
    getSignalState: (intersection: SignalIntersection) => SignalPhase,
    palette: WorldPalette
  ): void {
    const r = Math.max(5.5, 5.2 / Math.max(this.zoom, 0.08));

    for (const ix of this.world.intersections) {
      const phase = getSignalState(ix);
      const color = phase === 'GREEN' ? '#22c55e' : phase === 'AMBER' ? '#f59e0b' : '#ef4444';
      const glow =
        phase === 'GREEN'
          ? 'rgba(34, 197, 94, 0.32)'
          : phase === 'AMBER'
            ? 'rgba(245, 158, 11, 0.34)'
            : 'rgba(239, 68, 68, 0.34)';

      ctx.save();
      // Glow halo
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(ix.x, ix.y, r * 2.1, 0, Math.PI * 2);
      ctx.fill();

      // Housing ring
      ctx.fillStyle = palette.isDark ? '#0f172a' : '#1e293b';
      ctx.beginPath();
      ctx.arc(ix.x, ix.y, r * 1.28, 0, Math.PI * 2);
      ctx.fill();

      // Phase dot
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(ix.x, ix.y, r * 0.86, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  private drawWeatherOverlay(
    ctx: CanvasRenderingContext2D,
    palette: WorldPalette,
    weather: WeatherApiResponse,
    dtSec: number
  ): void {
    // Time-of-day ambient tint
    if (palette.ambientTint && palette.ambientTint !== 'transparent') {
      ctx.save();
      ctx.fillStyle = palette.ambientTint;
      ctx.fillRect(0, 0, this.width, this.height);
      ctx.restore();
    }

    if (weather.condition === 'MIST') {
      ctx.save();
      const grad = ctx.createLinearGradient(0, 0, 0, this.height);
      grad.addColorStop(0, 'rgba(203, 213, 225, 0.14)');
      grad.addColorStop(0.5, 'rgba(203, 213, 225, 0.05)');
      grad.addColorStop(1, 'rgba(203, 213, 225, 0.18)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, this.width, this.height);
      ctx.restore();
      return;
    }

    if (weather.condition === 'RAIN' || weather.condition === 'STORM') {
      const isStorm = weather.condition === 'STORM';
      const count = isStorm ? this.rainDrops.length : Math.floor(this.rainDrops.length * 0.65);
      const windTilt = clamp((weather.windSpeedKmh || 12) * 0.015, 0.08, 0.45);
      const fallRate = isStorm ? 1.45 : 1.0;

      ctx.save();
      if (isStorm) {
        ctx.fillStyle = 'rgba(15, 23, 42, 0.16)';
        ctx.fillRect(0, 0, this.width, this.height);
      }
      ctx.lineWidth = isStorm ? 1.4 : 1.0;
      ctx.lineCap = 'round';

      for (let i = 0; i < count; i += 1) {
        const drop = this.rainDrops[i];
        drop.y = (drop.y + dtSec * drop.speed * fallRate) % 1;
        drop.x = (drop.x + dtSec * drop.speed * windTilt * fallRate) % 1;

        const sx = drop.x * this.width;
        const sy = drop.y * this.height;
        const dx = drop.len * windTilt;
        const dy = drop.len;

        ctx.strokeStyle = `rgba(186, 230, 253, ${isStorm ? drop.alpha * 1.4 : drop.alpha})`;
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(sx + dx, sy + dy);
        ctx.stroke();
      }
      ctx.restore();
    }
  }
}
