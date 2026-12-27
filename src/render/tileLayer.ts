import type { BasemapMode } from '../types/bus';
import { latLonToWorld, worldToLatLon } from '../world/projection';

type TileLayerId = 'vec' | 'cva' | 'img' | 'cia';

interface CachedTile {
  key: string;
  img: HTMLImageElement;
  loaded: boolean;
  failed: boolean;
}

const MAX_CACHE_ENTRIES = 320;
const MAX_TILES_PER_PASS = 64;
const METERS_PER_PIXEL_AT_Z0 = 134_090; // 40075017 * cos(31.0745°) / 256

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function lonToTileX(lon: number, z: number): number {
  return Math.floor(((lon + 180) / 360) * (1 << z));
}

function latToTileY(lat: number, z: number): number {
  const latRad = (lat * Math.PI) / 180;
  return Math.floor(
    ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * (1 << z),
  );
}

function tileXToLon(tx: number, z: number): number {
  return (tx / (1 << z)) * 360 - 180;
}

function tileYToLat(ty: number, z: number): number {
  const n = Math.PI - (2 * Math.PI * ty) / (1 << z);
  return (180 / Math.PI) * Math.atan(Math.sinh(n));
}

export class TiandituTileLayer {
  private readonly cache = new Map<string, CachedTile>();

  private getOrRequestTile(layer: TileLayerId, z: number, x: number, y: number): CachedTile {
    const key = `${layer}/${z}/${x}/${y}`;
    const existing = this.cache.get(key);
    if (existing) {
      // Refresh LRU order
      this.cache.delete(key);
      this.cache.set(key, existing);
      return existing;
    }

    if (this.cache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey !== undefined) {
        this.cache.delete(oldestKey);
      }
    }

    const img = new Image();
    img.decoding = 'async';
    const entry: CachedTile = { key, img, loaded: false, failed: false };
    img.onload = () => {
      entry.loaded = true;
    };
    img.onerror = () => {
      entry.failed = true;
    };
    img.src = `/api/tile/${layer}/${z}/${x}/${y}`;
    this.cache.set(key, entry);
    return entry;
  }

  private drawTileImage(
    ctx: CanvasRenderingContext2D,
    layer: TileLayerId,
    z: number,
    tx: number,
    ty: number,
    padWorld: number,
  ): void {
    const westLon = tileXToLon(tx, z);
    const eastLon = tileXToLon(tx + 1, z);
    const northLat = tileYToLat(ty, z);
    const southLat = tileYToLat(ty + 1, z);

    const nw = latLonToWorld(northLat, westLon);
    const se = latLonToWorld(southLat, eastLon);
    const dw = se.x - nw.x;
    const dh = nw.y - se.y;
    if (dw <= 0 || dh <= 0) return;

    const entry = this.getOrRequestTile(layer, z, tx, ty);
    if (entry.loaded && entry.img.naturalWidth > 0) {
      ctx.save();
      ctx.translate(nw.x, nw.y);
      ctx.scale(1, -1);
      ctx.drawImage(entry.img, 0, 0, dw + padWorld, dh + padWorld);
      ctx.restore();
      return;
    }

    // Smooth fallback: crop from already-cached parent tile if available
    for (let pz = z - 1; pz >= Math.max(12, z - 3); pz -= 1) {
      const shift = z - pz;
      const ptx = tx >> shift;
      const pty = ty >> shift;
      const parent = this.cache.get(`${layer}/${pz}/${ptx}/${pty}`);
      if (parent && parent.loaded && parent.img.naturalWidth > 0) {
        const scale = 1 << shift;
        const sw = parent.img.naturalWidth / scale;
        const sh = parent.img.naturalHeight / scale;
        const sx = (tx % scale) * sw;
        const sy = (ty % scale) * sh;
        ctx.save();
        ctx.translate(nw.x, nw.y);
        ctx.scale(1, -1);
        ctx.drawImage(parent.img, sx, sy, sw, sh, 0, 0, dw + padWorld, dh + padWorld);
        ctx.restore();
        return;
      }
    }
  }

  public draw(
    ctx: CanvasRenderingContext2D,
    mode: BasemapMode,
    showAnnotations: boolean,
    viewBox: { minX: number; maxX: number; minY: number; maxY: number },
    zoom: number,
    dpr: number,
    isDark: boolean,
  ): void {
    if (mode === 'diorama') return;

    const baseLayer: TileLayerId = mode === 'tianditu-img' ? 'img' : 'vec';
    const labelLayer: TileLayerId = mode === 'tianditu-img' ? 'cia' : 'cva';

    const effectiveDpr = Math.min(Math.max(dpr, 1), 1.5);
    let z = clamp(Math.round(Math.log2(METERS_PER_PIXEL_AT_Z0 * zoom * effectiveDpr)), 12, 18);

    const swLL = worldToLatLon(viewBox.minX, viewBox.minY);
    const neLL = worldToLatLon(viewBox.maxX, viewBox.maxY);

    let maxCoord = 1 << z;
    let txMin = clamp(lonToTileX(swLL.lon, z), 0, maxCoord - 1);
    let txMax = clamp(lonToTileX(neLL.lon, z), 0, maxCoord - 1);
    let tyMin = clamp(latToTileY(neLL.lat, z), 0, maxCoord - 1);
    let tyMax = clamp(latToTileY(swLL.lat, z), 0, maxCoord - 1);

    // Prevent excessive tile count when zoomed far out
    while (z > 12 && (txMax - txMin + 1) * (tyMax - tyMin + 1) > MAX_TILES_PER_PASS) {
      z -= 1;
      maxCoord = 1 << z;
      txMin = clamp(lonToTileX(swLL.lon, z), 0, maxCoord - 1);
      txMax = clamp(lonToTileX(neLL.lon, z), 0, maxCoord - 1);
      tyMin = clamp(latToTileY(neLL.lat, z), 0, maxCoord - 1);
      tyMax = clamp(latToTileY(swLL.lat, z), 0, maxCoord - 1);
    }

    const padWorld = 0.65 / Math.max(zoom, 0.08);

    // 1. Base map tiles (vector or satellite)
    for (let tx = txMin; tx <= txMax; tx += 1) {
      for (let ty = tyMin; ty <= tyMax; ty += 1) {
        this.drawTileImage(ctx, baseLayer, z, tx, ty, padWorld);
      }
    }

    // 2. Contrast & time-of-day veil so bus routes, vehicles & badges stay legible
    ctx.save();
    if (mode === 'tianditu-img') {
      ctx.fillStyle = isDark ? 'rgba(6, 12, 28, 0.44)' : 'rgba(15, 23, 42, 0.14)';
    } else {
      ctx.fillStyle = isDark ? 'rgba(8, 15, 32, 0.58)' : 'rgba(248, 250, 252, 0.16)';
    }
    ctx.fillRect(
      viewBox.minX - 50,
      viewBox.minY - 50,
      viewBox.maxX - viewBox.minX + 100,
      viewBox.maxY - viewBox.minY + 100,
    );
    ctx.restore();

    // 3. Tianditu Chinese road/place annotations overlay
    if (showAnnotations) {
      for (let tx = txMin; tx <= txMax; tx += 1) {
        for (let ty = tyMin; ty <= tyMax; ty += 1) {
          this.drawTileImage(ctx, labelLayer, z, tx, ty, padWorld);
        }
      }
    }
  }
}
