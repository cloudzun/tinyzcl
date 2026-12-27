import type {
  AirQualityApiResponse,
  CommuteRoutesApiResponse,
  RouteAlternativeMetric,
} from '../src/types/bus';

export type GoogleTileLayer = 'roadmap' | 'satellite';

const GOOGLE_TILE_LAYERS = new Set<string>(['roadmap', 'satellite']);
const SOLUTION_HEADER = { 'X-Goog-Maps-Solution-ID': 'gmp_git_agentskills_v1' };
const UPSTREAM_TIMEOUT_MS = 6500;

// Corridor endpoints: 名仕世家花苑 (申北路566弄) -> 七宝中学附属鑫都实验中学 (联农路626号)
const COMMUTE_ORIGIN_WGS84 = { lat: 31.09110, lon: 121.37054 };
const COMMUTE_DEST_WGS84 = { lat: 31.05788, lon: 121.38553 };
const CORRIDOR_CENTER_WGS84 = { lat: 31.0745, lon: 121.3790 };
const CORRIDOR_BOUNDS = { north: 31.12, south: 31.04, east: 121.42, west: 121.34 };

const ROUTES_TTL_MS = 10 * 60 * 1000; // 10 min cache to conserve Demo Key quota
const AQI_TTL_MS = 15 * 60 * 1000; // 15 min cache
const TILE_CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6h in-memory cap (respecting upstream max-age)
const MAX_GOOGLE_TILE_CACHE = 480;

interface TileSessionEntry {
  token: string;
  expiryMs: number;
  attribution: string | null;
}

interface CachedTileEntry {
  contentType: string;
  body: Buffer;
  expiresAtMs: number;
}

interface TimedCache<T> {
  expiresAtMs: number;
  value: T;
}

const tileSessions = new Map<GoogleTileLayer, TileSessionEntry>();
const tileSessionInflight = new Map<GoogleTileLayer, Promise<TileSessionEntry>>();
const tileCache = new Map<string, CachedTileEntry>();
const tileInflight = new Map<
  string,
  Promise<{ ok: true; status: 200; contentType: string; body: Buffer } | { ok: false; status: number; error: string }>
>();

let routesCache: TimedCache<CommuteRoutesApiResponse> | null = null;
let routesInflight: Promise<CommuteRoutesApiResponse> | null = null;

let aqiCache: TimedCache<AirQualityApiResponse> | null = null;
let aqiInflight: Promise<AirQualityApiResponse> | null = null;

export interface GoogleMapsMetrics {
  tileCacheHits: number;
  tileCacheMisses: number;
  routesCacheHits: number;
  routesCacheMisses: number;
  aqiCacheHits: number;
  aqiCacheMisses: number;
}

const metrics: GoogleMapsMetrics = {
  tileCacheHits: 0,
  tileCacheMisses: 0,
  routesCacheHits: 0,
  routesCacheMisses: 0,
  aqiCacheHits: 0,
  aqiCacheMisses: 0,
};

export function getGoogleMapsMetrics(): GoogleMapsMetrics {
  return { ...metrics };
}

function getApiKey(explicitKey?: string): string {
  return (explicitKey ?? process.env.GOOGLE_MAPS_API_KEY ?? '').trim();
}

export function isGoogleMapsConfigured(explicitKey?: string): boolean {
  return getApiKey(explicitKey).length > 0;
}

function parseDurationSec(raw: unknown): number | null {
  if (typeof raw !== 'string') return null;
  const m = /^(\d+(?:\.\d+)?)s$/.exec(raw.trim());
  if (!m) return null;
  const sec = Number.parseFloat(m[1]);
  return Number.isFinite(sec) ? sec : null;
}

function formatColorCss(color: unknown): string | null {
  if (!color || typeof color !== 'object') return null;
  const c = color as { red?: number; green?: number; blue?: number };
  const normalize = (v: number | undefined): number => {
    if (typeof v !== 'number' || !Number.isFinite(v)) return 0;
    return v <= 1 ? Math.round(v * 255) : Math.round(Math.max(0, Math.min(255, v)));
  };
  return `rgb(${normalize(c.red)}, ${normalize(c.green)}, ${normalize(c.blue)})`;
}

async function fetchWithTimeout(url: string, init: RequestInit = {}, timeoutMs = UPSTREAM_TIMEOUT_MS): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function extractGoogleError(status: number, body: unknown, fallbackLabel: string): string {
  if (body && typeof body === 'object') {
    const errObj = (body as { error?: { message?: unknown; status?: unknown } }).error;
    if (errObj && typeof errObj.message === 'string' && errObj.message.trim()) {
      const code = typeof errObj.status === 'string' ? ` (${errObj.status})` : '';
      return `${fallbackLabel}${code}: ${errObj.message.trim()}`;
    }
  }
  if (status === 429) {
    return `${fallbackLabel}: Google Maps 演示密钥今日配额已达上限，请次日重试或升级项目。`;
  }
  return `${fallbackLabel}: HTTP ${status}`;
}

export function validateGoogleTilePath(
  pathname: string,
): { ok: true; layer: GoogleTileLayer; z: number; x: number; y: number } | { ok: false; error: string } {
  const m = /^\/api\/google\/tile\/([a-z]+)\/(\d+)\/(\d+)\/(\d+)$/.exec(pathname);
  if (!m) {
    return {
      ok: false,
      error: 'Invalid Google tile path (expected /api/google/tile/{roadmap|satellite}/{z}/{x}/{y}).',
    };
  }
  const layer = m[1];
  if (!GOOGLE_TILE_LAYERS.has(layer)) {
    return { ok: false, error: 'Unsupported Google tile layer (expected "roadmap" or "satellite").' };
  }
  const z = Number(m[2]);
  const x = Number(m[3]);
  const y = Number(m[4]);
  if (!Number.isInteger(z) || z < 11 || z > 19) {
    return { ok: false, error: 'Tile zoom z must be between 11 and 19.' };
  }
  const maxCoord = 1 << z;
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= maxCoord || y >= maxCoord) {
    return { ok: false, error: 'Tile x/y out of bounds for zoom level.' };
  }
  return { ok: true, layer: layer as GoogleTileLayer, z, x, y };
}

async function fetchViewportAttribution(sessionToken: string, apiKey: string): Promise<string | null> {
  try {
    const u = new URL('https://tile.googleapis.com/tile/v1/viewport');
    u.searchParams.set('session', sessionToken);
    u.searchParams.set('zoom', '15');
    u.searchParams.set('north', String(CORRIDOR_BOUNDS.north));
    u.searchParams.set('south', String(CORRIDOR_BOUNDS.south));
    u.searchParams.set('east', String(CORRIDOR_BOUNDS.east));
    u.searchParams.set('west', String(CORRIDOR_BOUNDS.west));
    u.searchParams.set('key', apiKey);
    const res = await fetchWithTimeout(u.toString(), { headers: SOLUTION_HEADER }, 4000);
    if (!res.ok) return null;
    const data = (await res.json()) as { copyright?: unknown };
    return typeof data.copyright === 'string' && data.copyright.trim() ? data.copyright.trim() : null;
  } catch {
    return null;
  }
}

async function getOrCreateTileSession(layer: GoogleTileLayer, apiKey: string): Promise<TileSessionEntry> {
  const existing = tileSessions.get(layer);
  const now = Date.now();
  if (existing && now < existing.expiryMs - 5 * 60 * 1000) {
    return existing;
  }

  const inflight = tileSessionInflight.get(layer);
  if (inflight) return inflight;

  const task = (async (): Promise<TileSessionEntry> => {
    const body =
      layer === 'roadmap'
        ? { mapType: 'roadmap', language: 'zh-CN', region: 'CN' }
        : { mapType: 'satellite', language: 'zh-CN', region: 'CN' };

    const res = await fetchWithTimeout(
      `https://tile.googleapis.com/v1/createSession?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...SOLUTION_HEADER,
        },
        body: JSON.stringify(body),
      },
    );

    const data = (await res.json().catch(() => ({}))) as {
      session?: unknown;
      expiry?: unknown;
      error?: { message?: unknown; status?: unknown };
    };

    if (!res.ok || typeof data.session !== 'string' || !data.session) {
      throw Object.assign(new Error(extractGoogleError(res.status, data, 'Map Tiles session failed')), {
        httpStatus: res.status || 502,
      });
    }

    const expirySec = typeof data.expiry === 'string' || typeof data.expiry === 'number' ? Number(data.expiry) : 0;
    const expiryMs = Number.isFinite(expirySec) && expirySec > 0 ? expirySec * 1000 : Date.now() + 12 * 60 * 60 * 1000;
    const attribution = await fetchViewportAttribution(data.session, apiKey);

    const entry: TileSessionEntry = {
      token: data.session,
      expiryMs,
      attribution,
    };
    tileSessions.set(layer, entry);
    return entry;
  })().finally(() => {
    tileSessionInflight.delete(layer);
  });

  tileSessionInflight.set(layer, task);
  return task;
}

export function getCachedMapsAttribution(): { roadmapAttribution: string | null; satelliteAttribution: string | null } {
  return {
    roadmapAttribution: tileSessions.get('roadmap')?.attribution ?? null,
    satelliteAttribution: tileSessions.get('satellite')?.attribution ?? null,
  };
}

export async function fetchGoogleMapTile(
  layer: GoogleTileLayer,
  z: number,
  x: number,
  y: number,
  explicitKey?: string,
): Promise<
  | { ok: true; status: 200; contentType: string; body: Buffer; fromCache: boolean }
  | { ok: false; status: number; error: string }
> {
  const apiKey = getApiKey(explicitKey);
  if (!apiKey) {
    return { ok: false, status: 503, error: 'GOOGLE_MAPS_API_KEY not configured on server.' };
  }

  const cacheKey = `${layer}/${z}/${x}/${y}`;
  const now = Date.now();
  const cached = tileCache.get(cacheKey);
  if (cached && now < cached.expiresAtMs) {
    tileCache.delete(cacheKey);
    tileCache.set(cacheKey, cached);
    metrics.tileCacheHits += 1;
    return {
      ok: true,
      status: 200,
      contentType: cached.contentType,
      body: cached.body,
      fromCache: true,
    };
  }
  if (cached) {
    tileCache.delete(cacheKey);
  }

  let inflight = tileInflight.get(cacheKey);
  if (!inflight) {
    metrics.tileCacheMisses += 1;
    inflight = (async () => {
      try {
        const session = await getOrCreateTileSession(layer, apiKey);
        const tileUrl = `https://tile.googleapis.com/v1/2dtiles/${z}/${x}/${y}?session=${encodeURIComponent(
          session.token,
        )}&key=${encodeURIComponent(apiKey)}`;
        let res = await fetchWithTimeout(tileUrl, { headers: SOLUTION_HEADER });

        // Retry once if session token expired early
        if (res.status === 400 || res.status === 401 || res.status === 403) {
          const text = await res.clone().text().catch(() => '');
          if (text.toLowerCase().includes('session')) {
            tileSessions.delete(layer);
            const renewed = await getOrCreateTileSession(layer, apiKey);
            const retryUrl = `https://tile.googleapis.com/v1/2dtiles/${z}/${x}/${y}?session=${encodeURIComponent(
              renewed.token,
            )}&key=${encodeURIComponent(apiKey)}`;
            res = await fetchWithTimeout(retryUrl, { headers: SOLUTION_HEADER });
          }
        }

        if (!res.ok) {
          const errJson = await res.json().catch(() => ({}));
          return {
            ok: false as const,
            status: res.status === 429 ? 429 : res.status >= 400 && res.status < 500 ? res.status : 502,
            error: extractGoogleError(res.status, errJson, 'Google Map Tiles API'),
          };
        }

        const contentType = res.headers.get('content-type') || 'image/png';
        if (!contentType.startsWith('image/')) {
          return { ok: false as const, status: 502, error: `Unexpected Google tile content-type: ${contentType}` };
        }

        const buf = Buffer.from(await res.arrayBuffer());
        if (tileCache.size >= MAX_GOOGLE_TILE_CACHE) {
          const oldest = tileCache.keys().next().value;
          if (oldest !== undefined) tileCache.delete(oldest);
        }
        tileCache.set(cacheKey, {
          contentType,
          body: buf,
          expiresAtMs: Date.now() + TILE_CACHE_TTL_MS,
        });
        return { ok: true as const, status: 200 as const, contentType, body: buf };
      } catch (err) {
        const httpStatus =
          err && typeof err === 'object' && 'httpStatus' in err && typeof (err as { httpStatus: unknown }).httpStatus === 'number'
            ? (err as { httpStatus: number }).httpStatus
            : 502;
        return {
          ok: false as const,
          status: httpStatus,
          error: err instanceof Error ? err.message : 'Google Map Tiles request failed.',
        };
      }
    })().finally(() => {
      tileInflight.delete(cacheKey);
    });
    tileInflight.set(cacheKey, inflight);
  }

  const result = await inflight;
  if (!result.ok) return result;
  return { ...result, fromCache: false };
}

async function computeSingleRoute(
  travelMode: 'DRIVE' | 'WALK',
  apiKey: string,
): Promise<{ ok: true; metric: RouteAlternativeMetric | null } | { ok: false; error: string }> {
  const body: Record<string, unknown> = {
    origin: {
      location: {
        latLng: {
          latitude: COMMUTE_ORIGIN_WGS84.lat,
          longitude: COMMUTE_ORIGIN_WGS84.lon,
        },
      },
    },
    destination: {
      location: {
        latLng: {
          latitude: COMMUTE_DEST_WGS84.lat,
          longitude: COMMUTE_DEST_WGS84.lon,
        },
      },
    },
    travelMode,
  };
  if (travelMode === 'DRIVE') {
    body.routingPreference = 'TRAFFIC_AWARE';
  }

  const res = await fetchWithTimeout('https://routes.googleapis.com/directions/v2:computeRoutes', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': apiKey,
      'X-Goog-FieldMask': 'routes.distanceMeters,routes.duration,routes.staticDuration',
      ...SOLUTION_HEADER,
    },
    body: JSON.stringify(body),
  });

  const data = (await res.json().catch(() => ({}))) as {
    routes?: Array<{ distanceMeters?: unknown; duration?: unknown; staticDuration?: unknown }>;
    error?: { message?: unknown; status?: unknown };
  };

  if (!res.ok) {
    return { ok: false, error: extractGoogleError(res.status, data, `Google Routes API (${travelMode})`) };
  }

  const first = Array.isArray(data.routes) ? data.routes[0] : undefined;
  if (!first || typeof first.distanceMeters !== 'number') {
    return { ok: true, metric: null };
  }

  const durSec = parseDurationSec(first.duration);
  const staticSec = parseDurationSec(first.staticDuration) ?? durSec;
  if (durSec === null) {
    return { ok: true, metric: null };
  }

  const durationMin = Math.max(1, Math.round(durSec / 60));
  const staticDurationMin = Math.max(1, Math.round((staticSec ?? durSec) / 60));
  const trafficDelayMin = Math.max(0, Math.round((durSec - (staticSec ?? durSec)) / 60));

  return {
    ok: true,
    metric: {
      distanceMeters: Math.round(first.distanceMeters),
      durationMin,
      staticDurationMin,
      trafficDelayMin,
    },
  };
}

export async function fetchCommuteRoutesPayload(
  explicitKey?: string,
): Promise<{ payload: CommuteRoutesApiResponse; fromCache: boolean }> {
  const apiKey = getApiKey(explicitKey);
  const fetchedAt = new Date().toISOString();
  if (!apiKey) {
    return {
      fromCache: false,
      payload: {
        source: 'unavailable',
        fetchedAt,
        drive: null,
        walk: null,
        bicycle: null,
        error: 'GOOGLE_MAPS_API_KEY not configured on server.',
      },
    };
  }

  const now = Date.now();
  if (routesCache && now < routesCache.expiresAtMs) {
    metrics.routesCacheHits += 1;
    return { payload: routesCache.value, fromCache: true };
  }

  if (!routesInflight) {
    metrics.routesCacheMisses += 1;
    routesInflight = (async (): Promise<CommuteRoutesApiResponse> => {
      try {
        const [driveRes, walkRes] = await Promise.all([
          computeSingleRoute('DRIVE', apiKey),
          computeSingleRoute('WALK', apiKey),
        ]);

        const errors: string[] = [];
        const drive = driveRes.ok ? driveRes.metric : (errors.push(driveRes.error), null);
        const walk = walkRes.ok ? walkRes.metric : (errors.push(walkRes.error), null);

        const payload: CommuteRoutesApiResponse = {
          source: drive || walk ? 'live' : 'unavailable',
          fetchedAt: new Date().toISOString(),
          drive,
          walk,
          bicycle: null,
          error: errors.length > 0 ? errors.join('；') : null,
        };

        if (payload.source === 'live') {
          routesCache = { expiresAtMs: Date.now() + ROUTES_TTL_MS, value: payload };
        }
        return payload;
      } catch (err) {
        return {
          source: 'unavailable',
          fetchedAt: new Date().toISOString(),
          drive: null,
          walk: null,
          bicycle: null,
          error: err instanceof Error ? `Google Routes API 请求失败: ${err.message}` : 'Google Routes API 请求失败',
        };
      }
    })().finally(() => {
      routesInflight = null;
    });
  }

  return { payload: await routesInflight, fromCache: false };
}

export async function fetchAirQualityPayload(
  explicitKey?: string,
): Promise<{ payload: AirQualityApiResponse; fromCache: boolean }> {
  const apiKey = getApiKey(explicitKey);
  const fetchedAt = new Date().toISOString();
  if (!apiKey) {
    return {
      fromCache: false,
      payload: {
        source: 'unavailable',
        fetchedAt,
        aqi: null,
        aqiDisplay: null,
        indexCode: null,
        indexName: null,
        category: null,
        dominantPollutant: null,
        colorCss: null,
        healthAdvice: null,
        error: 'GOOGLE_MAPS_API_KEY not configured on server.',
      },
    };
  }

  const now = Date.now();
  if (aqiCache && now < aqiCache.expiresAtMs) {
    metrics.aqiCacheHits += 1;
    return { payload: aqiCache.value, fromCache: true };
  }

  if (!aqiInflight) {
    metrics.aqiCacheMisses += 1;
    aqiInflight = (async (): Promise<AirQualityApiResponse> => {
      try {
        const res = await fetchWithTimeout(
          `https://airquality.googleapis.com/v1/currentConditions:lookup?key=${encodeURIComponent(apiKey)}`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...SOLUTION_HEADER,
            },
            body: JSON.stringify({
              universalAqi: true,
              location: {
                latitude: CORRIDOR_CENTER_WGS84.lat,
                longitude: CORRIDOR_CENTER_WGS84.lon,
              },
              extraComputations: ['LOCAL_AQI', 'HEALTH_RECOMMENDATIONS'],
              languageCode: 'zh-CN',
            }),
          },
        );

        const data = (await res.json().catch(() => ({}))) as {
          dateTime?: unknown;
          indexes?: Array<{
            code?: unknown;
            displayName?: unknown;
            aqi?: unknown;
            aqiDisplay?: unknown;
            category?: unknown;
            dominantPollutant?: unknown;
            color?: unknown;
          }>;
          healthRecommendations?: { generalPopulation?: unknown };
          error?: { message?: unknown; status?: unknown };
        };

        if (!res.ok) {
          return {
            source: 'unavailable',
            fetchedAt: new Date().toISOString(),
            aqi: null,
            aqiDisplay: null,
            indexCode: null,
            indexName: null,
            category: null,
            dominantPollutant: null,
            colorCss: null,
            healthAdvice: null,
            error: extractGoogleError(res.status, data, 'Google Air Quality API'),
          };
        }

        const indexes = Array.isArray(data.indexes) ? data.indexes : [];
        const chosen = indexes.find((idx) => idx.code === 'chn_mep') ?? indexes[0];
        if (!chosen || typeof chosen.aqi !== 'number') {
          return {
            source: 'unavailable',
            fetchedAt: new Date().toISOString(),
            aqi: null,
            aqiDisplay: null,
            indexCode: null,
            indexName: null,
            category: null,
            dominantPollutant: null,
            colorCss: null,
            healthAdvice: null,
            error: 'Google Air Quality API returned no index data for corridor.',
          };
        }

        const payload: AirQualityApiResponse = {
          source: 'live',
          fetchedAt: typeof data.dateTime === 'string' ? data.dateTime : new Date().toISOString(),
          aqi: Math.round(chosen.aqi),
          aqiDisplay: typeof chosen.aqiDisplay === 'string' ? chosen.aqiDisplay : String(Math.round(chosen.aqi)),
          indexCode: typeof chosen.code === 'string' ? chosen.code : null,
          indexName: typeof chosen.displayName === 'string' ? chosen.displayName : 'AQI',
          category: typeof chosen.category === 'string' ? chosen.category : null,
          dominantPollutant: typeof chosen.dominantPollutant === 'string' ? chosen.dominantPollutant.toUpperCase() : null,
          colorCss: formatColorCss(chosen.color),
          healthAdvice:
            typeof data.healthRecommendations?.generalPopulation === 'string'
              ? data.healthRecommendations.generalPopulation
              : null,
          error: null,
        };

        aqiCache = { expiresAtMs: Date.now() + AQI_TTL_MS, value: payload };
        return payload;
      } catch (err) {
        return {
          source: 'unavailable',
          fetchedAt: new Date().toISOString(),
          aqi: null,
          aqiDisplay: null,
          indexCode: null,
          indexName: null,
          category: null,
          dominantPollutant: null,
          colorCss: null,
          healthAdvice: null,
          error: err instanceof Error ? `Google Air Quality API 请求失败: ${err.message}` : 'Google Air Quality API 请求失败',
        };
      }
    })().finally(() => {
      aqiInflight = null;
    });
  }

  return { payload: await aqiInflight, fromCache: false };
}
