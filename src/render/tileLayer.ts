import type { BasemapMode } from '../types/bus';
import { latLonToWorld, worldToLatLon } from '../world/projection';

type GoogleTileLayerId = 'roadmap' | 'satellite';

interface CachedTile {
  key: string;
  url: string;
  img: HTMLImageElement;
  loaded: boolean;
  failed: boolean;
}

const MAX_CACHE_ENTRIES = 320;
const MAX_TILES_PER_PASS = 64;
const METERS_PER_PIXEL_AT_Z0 = 134_090; // 40075017 * cos(31.0745°) / 256

const GCJ_A = 6378245.0;
const GCJ_EE = 0.00669342162296594323;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function transformLat(x: number, y: number): number {
  let ret = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
  ret += ((20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * 2.0) / 3.0;
  ret += ((20.0 * Math.sin(y * Math.PI) + 40.0 * Math.sin((y / 3.0) * Math.PI)) * 2.0) / 3.0;
  ret += ((160.0 * Math.sin((y / 12.0) * Math.PI) + 320.0 * Math.sin((y * Math.PI) / 30.0)) * 2.0) / 3.0;
  return ret;
}

function transformLon(x: number, y: number): number {
  let ret = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
  ret += ((20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * 2.0) / 3.0;
  ret += ((20.0 * Math.sin(x * Math.PI) + 40.0 * Math.sin((x / 3.0) * Math.PI)) * 2.0) / 3.0;
  ret += ((150.0 * Math.sin((x / 12.0) * Math.PI) + 300.0 * Math.sin((x / 30.0) * Math.PI)) * 2.0) / 3.0;
  return ret;
}

function wgs84ToGcj02(lat: number, lon: number): { lat: number; lon: number } {
  let dLat = transformLat(lon - 105.0, lat - 35.0);
  let dLon = transformLon(lon - 105.0, lat - 35.0);
  const radLat = (lat / 180.0) * Math.PI;
  let magic = Math.sin(radLat);
  magic = 1 - GCJ_EE * magic * magic;
  const sqrtMagic = Math.sqrt(magic);
  dLat = (dLat * 180.0) / (((GCJ_A * (1 - GCJ_EE)) / (magic * sqrtMagic)) * Math.PI);
  dLon = (dLon * 180.0) / ((GCJ_A / sqrtMagic) * Math.cos(radLat) * Math.PI);
  return { lat: lat + dLat, lon: lon + dLon };
}

function gcj02ToWgs84(lat: number, lon: number): { lat: number; lon: number } {
  const shifted = wgs84ToGcj02(lat, lon);
  return {
    lat: lat * 2 - shifted.lat,
    lon: lon * 2 - shifted.lon,
  };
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

export class GoogleTileLayer {
  private readonly cache = new Map<string, CachedTile>();
  private errorHandler: ((message: string | null) => void) | null = null;
  private probingError = false;
  private lastErrorReportedAt = 0;

  public setErrorHandler(handler: ((message: string | null) => void) | null): void {
    this.errorHandler = handler;
  }

  private reportTileFailure(tileUrl: string): void {
    if (!this.errorHandler || this.probingError) return;
    const now = Date.now();
    if (now - this.lastErrorReportedAt < 15_000) return;
    this.probingError = true;
    this.lastErrorReportedAt = now;

    void fetch(tileUrl)
      .then(async (res) => {
        if (res.ok) return;
        const data = (await res.json().catch(() => null)) as { error?: unknown } | null;
        const detail =
          data && typeof data.error === 'string' && data.error.trim()
            ? data.error.trim()
            : `Google Map Tiles 请求失败 (HTTP ${res.status})`;
        this.errorHandler?.(detail);
      })
      .catch(() => {
        this.errorHandler?.('无法连接 Google Map Tiles 代理服务，请检查网络后重试。');
      })
      .finally(() => {
        this.probingError = false;
      });
  }

  private getOrRequestTile(layer: GoogleTileLayerId, z: number, x: number, y: number): CachedTile {
    const key = `${layer}/${z}/${x}/${y}`;
    const existing = this.cache.get(key);
    if (existing) {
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

    const url = `/api/google/tile/${layer}/${z}/${x}/${y}`;
    const img = new Image();
    img.decoding = 'async';
    const entry: CachedTile = { key, url, img, loaded: false, failed: false };
    img.onload = () => {
      entry.loaded = true;
      this.errorHandler?.(null);
    };
    img.onerror = () => {
      entry.failed = true;
      this.reportTileFailure(url);
    };
    img.src = url;
    this.cache.set(key, entry);
    return entry;
  }

  private drawTileImage(
    ctx: CanvasRenderingContext2D,
    layer: GoogleTileLayerId,
    z: number,
    tx: number,
    ty: number,
    padWorld: number,
    useGcjAlignment: boolean,
  ): void {
    const rawWestLon = tileXToLon(tx, z);
    const rawEastLon = tileXToLon(tx + 1, z);
    const rawNorthLat = tileYToLat(ty, z);
    const rawSouthLat = tileYToLat(ty + 1, z);

    // Google Roadmap tiles in mainland China use GCJ-02; map tile corners back to WGS-84 so they align with OSM routes
    const nwGeo = useGcjAlignment ? gcj02ToWgs84(rawNorthLat, rawWestLon) : { lat: rawNorthLat, lon: rawWestLon };
    const seGeo = useGcjAlignment ? gcj02ToWgs84(rawSouthLat, rawEastLon) : { lat: rawSouthLat, lon: rawEastLon };

    const nw = latLonToWorld(nwGeo.lat, nwGeo.lon);
    const se = latLonToWorld(seGeo.lat, seGeo.lon);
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
    _showAnnotations: boolean,
    viewBox: { minX: number; maxX: number; minY: number; maxY: number },
    zoom: number,
    dpr: number,
    isDark: boolean,
  ): void {
    if (mode === 'diorama') return;

    const layer: GoogleTileLayerId = mode === 'google-img' ? 'satellite' : 'roadmap';
    const useGcjAlignment = layer === 'roadmap';

    const effectiveDpr = Math.min(Math.max(dpr, 1), 1.5);
    let z = clamp(Math.round(Math.log2(METERS_PER_PIXEL_AT_Z0 * zoom * effectiveDpr)), 12, 18);

    const swWgs = worldToLatLon(viewBox.minX, viewBox.minY);
    const neWgs = worldToLatLon(viewBox.maxX, viewBox.maxY);

    const swTileGeo = useGcjAlignment ? wgs84ToGcj02(swWgs.lat, swWgs.lon) : swWgs;
    const neTileGeo = useGcjAlignment ? wgs84ToGcj02(neWgs.lat, neWgs.lon) : neWgs;

    let maxCoord = 1 << z;
    let txMin = clamp(lonToTileX(swTileGeo.lon, z), 0, maxCoord - 1);
    let txMax = clamp(lonToTileX(neTileGeo.lon, z), 0, maxCoord - 1);
    let tyMin = clamp(latToTileY(neTileGeo.lat, z), 0, maxCoord - 1);
    let tyMax = clamp(latToTileY(swTileGeo.lat, z), 0, maxCoord - 1);

    while (z > 12 && (txMax - txMin + 1) * (tyMax - tyMin + 1) > MAX_TILES_PER_PASS) {
      z -= 1;
      maxCoord = 1 << z;
      txMin = clamp(lonToTileX(swTileGeo.lon, z), 0, maxCoord - 1);
      txMax = clamp(lonToTileX(neTileGeo.lon, z), 0, maxCoord - 1);
      tyMin = clamp(latToTileY(neTileGeo.lat, z), 0, maxCoord - 1);
      tyMax = clamp(latToTileY(swTileGeo.lat, z), 0, maxCoord - 1);
    }

    const padWorld = 0.7 / Math.max(zoom, 0.08);

    for (let tx = txMin; tx <= txMax; tx += 1) {
      for (let ty = tyMin; ty <= tyMax; ty += 1) {
        this.drawTileImage(ctx, layer, z, tx, ty, padWorld, useGcjAlignment);
      }
    }

    // Subtle veil so transit corridors, live buses, and labels remain crisp over imagery/roadmap
    ctx.save();
    if (mode === 'google-img') {
      ctx.fillStyle = isDark ? 'rgba(6, 12, 28, 0.44)' : 'rgba(15, 23, 42, 0.14)';
    } else {
      ctx.fillStyle = isDark ? 'rgba(8, 15, 32, 0.56)' : 'rgba(248, 250, 252, 0.14)';
    }
    ctx.fillRect(
      viewBox.minX - 50,
      viewBox.minY - 50,
      viewBox.maxX - viewBox.minX + 100,
      viewBox.maxY - viewBox.minY + 100,
    );
    ctx.restore();
  }
}
