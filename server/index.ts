import fs from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  fetchLiveBusPayload,
  fetchTiandituTile,
  fetchWeatherPayload,
  getLiveHealth,
  validateBusQuery,
  validateTilePath,
  type WorkerEnv,
} from '../worker/api.js';
import {
  fetchAirQualityPayload,
  fetchCommuteRoutesPayload,
  fetchGoogleMapTile,
  getCachedMapsAttribution,
  getGoogleMapsMetrics,
  isGoogleMapsConfigured,
  validateGoogleTilePath,
} from './googleMaps.js';
import type {
  CorridorSnapshotResponse,
  LiveBusApiResponse,
  WeatherApiResponse,
} from '../src/types/bus';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..', '..');
const DIST_DIR = path.join(ROOT_DIR, 'dist');
const INDEX_HTML_PATH = path.join(DIST_DIR, 'index.html');

// Load local .env.local / .env when running locally (files are excluded on Cloud Run)
for (const envFile of ['.env.local', '.env']) {
  try {
    process.loadEnvFile?.(path.join(ROOT_DIR, envFile));
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      console.error(JSON.stringify({ severity: 'WARNING', event: 'env_load_error', envFile }));
    }
  }
}

const PORT = Number.parseInt(process.env.PORT ?? '8080', 10) || 8080;
const WEATHER_TTL_MS = 300 * 1000;
const LIVE_BUS_TTL_MS = 30 * 1000;
const MAX_TILE_CACHE = 400;

interface CacheEntry<T> {
  timestamp: number;
  payload: T;
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

const workerEnv: WorkerEnv = {
  SH_DATA_TOKEN: process.env.SH_DATA_TOKEN,
  SH_DATA_API_URL: process.env.SH_DATA_API_URL,
  SH_DATA_METHOD: process.env.SH_DATA_METHOD,
  SH_DATA_AUTH_HEADER: process.env.SH_DATA_AUTH_HEADER,
  SH_DATA_EXTRA_PARAMS: process.env.SH_DATA_EXTRA_PARAMS,
  TIANDITU_TK: process.env.TIANDITU_TK,
};

let weatherCache: CacheEntry<WeatherApiResponse> | null = null;
let weatherInflight: Promise<WeatherApiResponse> | null = null;
const liveBusCache = new Map<string, CacheEntry<LiveBusApiResponse>>();
const legacyTileCache = new Map<string, { contentType: string; body: Buffer }>();

function logRequest(
  route: string,
  status: number,
  source: string,
  startMs: number,
  extra?: Record<string, unknown>,
): void {
  console.log(
    JSON.stringify({
      severity: status >= 500 ? 'ERROR' : status >= 400 ? 'WARNING' : 'INFO',
      route,
      status,
      source,
      ms: Date.now() - startMs,
      ...extra,
    }),
  );
}

function sendJson(res: ServerResponse, status: number, body: unknown, cacheControl = 'no-store'): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': cacheControl,
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(payload);
}

async function getWeatherSingleFlight(): Promise<{ payload: WeatherApiResponse; fromCache: boolean }> {
  const now = Date.now();
  if (weatherCache && now - weatherCache.timestamp < WEATHER_TTL_MS) {
    return { payload: weatherCache.payload, fromCache: true };
  }
  if (!weatherInflight) {
    weatherInflight = fetchWeatherPayload()
      .then((payload) => {
        if (payload.source === 'live') {
          weatherCache = { timestamp: Date.now(), payload };
        }
        return payload;
      })
      .finally(() => {
        weatherInflight = null;
      });
  }
  return { payload: await weatherInflight, fromCache: false };
}

function serveFile(res: ServerResponse, filePath: string, cacheControl: string, headOnly: boolean): boolean {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return false;
    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': String(stat.size),
      'Cache-Control': cacheControl,
      'X-Content-Type-Options': 'nosniff',
    });
    if (headOnly) {
      res.end();
    } else {
      fs.createReadStream(filePath).pipe(res);
    }
    return true;
  } catch {
    return false;
  }
}

async function handleApi(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  const startMs = Date.now();
  const route = url.pathname;

  if (req.method !== 'GET') {
    logRequest(route, 405, 'validation', startMs);
    sendJson(res, 405, { error: 'Method not allowed' });
    return;
  }

  if (route === '/api/healthz') {
    sendJson(res, 200, {
      ok: true,
      runtime: 'cloud-run',
      googleMapsConfigured: isGoogleMapsConfigured(),
      cacheMetrics: getGoogleMapsMetrics(),
    });
    return;
  }

  if (route === '/api/corridor/snapshot') {
    const [weatherRes, aqiRes, routesRes] = await Promise.all([
      getWeatherSingleFlight(),
      fetchAirQualityPayload(),
      fetchCommuteRoutesPayload(),
    ]);
    const l2Health = getLiveHealth(workerEnv);
    const attr = getCachedMapsAttribution();
    const snapshot: CorridorSnapshotResponse = {
      fetchedAt: new Date().toISOString(),
      weather: weatherRes.payload,
      l2Health,
      airQuality: aqiRes.payload,
      commuteRoutes: routesRes.payload,
      maps: {
        configured: isGoogleMapsConfigured(),
        roadmapAttribution: attr.roadmapAttribution,
        satelliteAttribution: attr.satelliteAttribution,
      },
    };
    logRequest(route, 200, 'snapshot', startMs, {
      weatherCache: weatherRes.fromCache,
      aqiCache: aqiRes.fromCache,
      routesCache: routesRes.fromCache,
      aqiSource: aqiRes.payload.source,
      routesSource: routesRes.payload.source,
    });
    sendJson(res, 200, snapshot, 'private, max-age=60');
    return;
  }

  if (route === '/api/commute/alternatives') {
    const { payload, fromCache } = await fetchCommuteRoutesPayload();
    logRequest(route, 200, fromCache ? 'cache' : payload.source, startMs);
    sendJson(res, 200, payload, payload.source === 'live' ? 'private, max-age=300' : 'no-store');
    return;
  }

  if (route === '/api/airquality') {
    const { payload, fromCache } = await fetchAirQualityPayload();
    logRequest(route, 200, fromCache ? 'cache' : payload.source, startMs);
    sendJson(res, 200, payload, payload.source === 'live' ? 'private, max-age=300' : 'no-store');
    return;
  }

  if (route.startsWith('/api/google/tile/')) {
    const parsed = validateGoogleTilePath(route);
    if (!parsed.ok) {
      logRequest(route, 400, 'validation', startMs);
      sendJson(res, 400, { error: parsed.error });
      return;
    }

    const result = await fetchGoogleMapTile(parsed.layer, parsed.z, parsed.x, parsed.y);
    if (!result.ok) {
      logRequest(route, result.status, 'error', startMs, { layer: parsed.layer, error: result.error });
      sendJson(res, result.status, { error: result.error });
      return;
    }

    res.writeHead(200, {
      'Content-Type': result.contentType,
      'Content-Length': String(result.body.length),
      'Cache-Control': 'private, max-age=3600',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(result.body);
    logRequest(route, 200, result.fromCache ? 'cache' : 'live', startMs, {
      layer: parsed.layer,
      z: parsed.z,
    });
    return;
  }

  if (route === '/api/weather') {
    const { payload, fromCache } = await getWeatherSingleFlight();
    logRequest(route, 200, fromCache ? 'cache' : payload.source, startMs);
    sendJson(res, 200, payload, payload.source === 'live' ? 'public, max-age=300' : 'no-store');
    return;
  }

  if (route === '/api/live/health') {
    const health = getLiveHealth(workerEnv);
    logRequest(route, 200, health.mode, startMs);
    sendJson(res, 200, health, 'no-store');
    return;
  }

  if (route === '/api/live/bus') {
    const validated = validateBusQuery(url.searchParams);
    if (!validated.ok) {
      logRequest(route, 400, 'validation', startMs);
      sendJson(res, 400, { error: validated.error });
      return;
    }

    const cacheKey = `${validated.line}::${validated.stop}::${validated.dir}`;
    const now = Date.now();
    const cached = liveBusCache.get(cacheKey);
    if (cached && now - cached.timestamp < LIVE_BUS_TTL_MS) {
      logRequest(route, 200, 'cache', startMs);
      sendJson(res, 200, cached.payload, 'public, max-age=30');
      return;
    }

    const payload = await fetchLiveBusPayload(
      { line: validated.line, stop: validated.stop, dir: validated.dir },
      workerEnv,
    );
    if (payload.source === 'live') {
      liveBusCache.set(cacheKey, { timestamp: now, payload });
    }
    logRequest(route, 200, payload.source, startMs);
    sendJson(res, 200, payload, payload.source === 'live' ? 'public, max-age=30' : 'no-store');
    return;
  }

  if (route.startsWith('/api/tile/')) {
    const parsed = validateTilePath(route);
    if (!parsed.ok) {
      logRequest(route, 400, 'validation', startMs);
      sendJson(res, 400, { error: parsed.error });
      return;
    }

    const cacheKey = `${parsed.layer}/${parsed.z}/${parsed.x}/${parsed.y}`;
    const cached = legacyTileCache.get(cacheKey);
    if (cached) {
      legacyTileCache.delete(cacheKey);
      legacyTileCache.set(cacheKey, cached);
      res.writeHead(200, {
        'Content-Type': cached.contentType,
        'Content-Length': String(cached.body.length),
        'Cache-Control': 'public, max-age=86400',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(cached.body);
      logRequest(route, 200, 'cache', startMs);
      return;
    }

    const result = await fetchTiandituTile(parsed.layer, parsed.z, parsed.x, parsed.y, workerEnv);
    if (!result.ok) {
      logRequest(route, result.status, 'error', startMs);
      sendJson(res, result.status, { error: result.error });
      return;
    }

    const buf = Buffer.from(result.body);
    if (legacyTileCache.size >= MAX_TILE_CACHE) {
      const oldestKey = legacyTileCache.keys().next().value;
      if (oldestKey !== undefined) legacyTileCache.delete(oldestKey);
    }
    legacyTileCache.set(cacheKey, { contentType: result.contentType, body: buf });
    res.writeHead(200, {
      'Content-Type': result.contentType,
      'Content-Length': String(buf.length),
      'Cache-Control': 'public, max-age=86400',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(buf);
    logRequest(route, 200, 'live', startMs);
    return;
  }

  logRequest(route, 404, 'not-found', startMs);
  sendJson(res, 404, { error: 'API route not found' });
}

function handleStatic(req: IncomingMessage, res: ServerResponse, url: URL): void {
  const method = req.method ?? 'GET';
  if (method !== 'GET' && method !== 'HEAD') {
    sendJson(res, 405, { error: 'Method not allowed' });
    return;
  }
  const headOnly = method === 'HEAD';

  let decodedPath = '/';
  try {
    decodedPath = decodeURIComponent(url.pathname);
  } catch {
    sendJson(res, 400, { error: 'Invalid URL path' });
    return;
  }

  const relativePath = decodedPath === '/' ? 'index.html' : decodedPath.replace(/^\/+/, '');
  const resolvedPath = path.resolve(DIST_DIR, relativePath);
  const insideDist = resolvedPath === DIST_DIR || resolvedPath.startsWith(`${DIST_DIR}${path.sep}`);

  if (insideDist) {
    const isHashedAsset = relativePath.startsWith('assets/');
    const cacheControl = isHashedAsset
      ? 'public, max-age=31536000, immutable'
      : relativePath === 'index.html'
        ? 'no-cache'
        : 'public, max-age=3600';
    if (serveFile(res, resolvedPath, cacheControl, headOnly)) {
      return;
    }
  }

  // SPA fallback to index.html for client-side routes
  if (serveFile(res, INDEX_HTML_PATH, 'no-cache', headOnly)) {
    return;
  }

  sendJson(res, 404, { error: 'Static bundle not found. Run npm run build first.' });
}

const server = http.createServer((req, res) => {
  const host = req.headers.host || `localhost:${PORT}`;
  const url = new URL(req.url ?? '/', `http://${host}`);

  if (url.pathname.startsWith('/api/')) {
    void handleApi(req, res, url).catch((err) => {
      console.error(
        JSON.stringify({
          severity: 'ERROR',
          route: url.pathname,
          error: err instanceof Error ? err.message : String(err),
        }),
      );
      if (!res.headersSent) {
        sendJson(res, 500, { error: 'Internal server error' });
      }
    });
    return;
  }

  handleStatic(req, res, url);
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(
    JSON.stringify({
      severity: 'INFO',
      event: 'server_started',
      port: PORT,
      distDir: DIST_DIR,
      googleMapsConfigured: isGoogleMapsConfigured(),
    }),
  );
});

function shutdown(signal: string): void {
  console.log(JSON.stringify({ severity: 'INFO', event: 'server_shutdown', signal }));
  server.close(() => {
    process.exit(0);
  });
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
