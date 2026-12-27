import { defineConfig, loadEnv, type Plugin } from 'vite';
import {
  fetchLiveBusPayload,
  fetchTiandituTile,
  fetchWeatherPayload,
  getLiveHealth,
  validateBusQuery,
  validateTilePath,
  type WorkerEnv,
} from './worker/api';
import {
  fetchAirQualityPayload,
  fetchCommuteRoutesPayload,
  fetchGoogleMapTile,
  getCachedMapsAttribution,
  isGoogleMapsConfigured,
  validateGoogleTilePath,
} from './server/googleMaps';
import type { LiveBusApiResponse, WeatherApiResponse } from './src/types/bus';

interface CacheEntry<T> {
  timestamp: number;
  payload: T;
}

const WEATHER_TTL_MS = 300 * 1000;
const LIVE_BUS_TTL_MS = 30 * 1000;

function sendJson(
  res: {
    statusCode: number;
    setHeader: (name: string, value: string) => void;
    end: (body: string) => void;
  },
  status: number,
  payload: unknown,
): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(payload));
}

function tinyZclProxyPlugin(workerEnv: WorkerEnv, googleMapsApiKey?: string): Plugin {
  let weatherCache: CacheEntry<WeatherApiResponse> | null = null;
  const liveBusCache = new Map<string, CacheEntry<LiveBusApiResponse>>();
  const tileCache = new Map<string, { contentType: string; body: Buffer }>();
  const MAX_TILE_CACHE = 400;

  return {
    name: 'tinyzcl-api-proxy',
    configureServer(server) {
      server.middlewares.use('/api/corridor/snapshot', async (req, res) => {
        if (req.method !== 'GET') {
          sendJson(res, 405, { error: 'Method not allowed' });
          return;
        }
        const now = Date.now();
        const weather =
          weatherCache && now - weatherCache.timestamp < WEATHER_TTL_MS
            ? weatherCache.payload
            : await fetchWeatherPayload();
        if (weather.source === 'live') {
          weatherCache = { timestamp: now, payload: weather };
        }
        const [aqiRes, routesRes] = await Promise.all([
          fetchAirQualityPayload(googleMapsApiKey),
          fetchCommuteRoutesPayload(googleMapsApiKey),
        ]);
        const attr = getCachedMapsAttribution();
        sendJson(res, 200, {
          fetchedAt: new Date().toISOString(),
          weather,
          l2Health: getLiveHealth(workerEnv),
          airQuality: aqiRes.payload,
          commuteRoutes: routesRes.payload,
          maps: {
            configured: isGoogleMapsConfigured(googleMapsApiKey),
            roadmapAttribution: attr.roadmapAttribution,
            satelliteAttribution: attr.satelliteAttribution,
          },
        });
      });

      server.middlewares.use('/api/commute/alternatives', async (req, res) => {
        if (req.method !== 'GET') {
          sendJson(res, 405, { error: 'Method not allowed' });
          return;
        }
        const { payload } = await fetchCommuteRoutesPayload(googleMapsApiKey);
        sendJson(res, 200, payload);
      });

      server.middlewares.use('/api/airquality', async (req, res) => {
        if (req.method !== 'GET') {
          sendJson(res, 405, { error: 'Method not allowed' });
          return;
        }
        const { payload } = await fetchAirQualityPayload(googleMapsApiKey);
        sendJson(res, 200, payload);
      });

      server.middlewares.use('/api/google/tile', async (req, res) => {
        if (req.method !== 'GET') {
          sendJson(res, 405, { error: 'Method not allowed' });
          return;
        }
        const pathOnly = (req.url ?? '').split('?')[0];
        const parsed = validateGoogleTilePath(`/api/google/tile${pathOnly}`);
        if (!parsed.ok) {
          sendJson(res, 400, { error: parsed.error });
          return;
        }
        const result = await fetchGoogleMapTile(
          parsed.layer,
          parsed.z,
          parsed.x,
          parsed.y,
          googleMapsApiKey,
        );
        if (!result.ok) {
          sendJson(res, result.status, { error: result.error });
          return;
        }
        res.statusCode = 200;
        res.setHeader('Content-Type', result.contentType);
        res.setHeader('Cache-Control', 'private, max-age=3600');
        res.end(result.body);
      });

      server.middlewares.use('/api/weather', async (req, res) => {
        if (req.method !== 'GET') {
          sendJson(res, 405, { error: 'Method not allowed' });
          return;
        }

        const now = Date.now();
        if (weatherCache && now - weatherCache.timestamp < WEATHER_TTL_MS) {
          sendJson(res, 200, weatherCache.payload);
          return;
        }

        const payload = await fetchWeatherPayload();
        if (payload.source === 'live') {
          weatherCache = { timestamp: now, payload };
        }
        sendJson(res, 200, payload);
      });

      server.middlewares.use('/api/live/health', (req, res) => {
        if (req.method !== 'GET') {
          sendJson(res, 405, { error: 'Method not allowed' });
          return;
        }
        sendJson(res, 200, getLiveHealth(workerEnv));
      });

      server.middlewares.use('/api/live/bus', async (req, res) => {
        if (req.method !== 'GET') {
          sendJson(res, 405, { error: 'Method not allowed' });
          return;
        }

        const url = new URL(req.url ?? '/', 'http://localhost');
        const validated = validateBusQuery(url.searchParams);
        if (!validated.ok) {
          sendJson(res, 400, { error: validated.error });
          return;
        }

        const cacheKey = `${validated.line}::${validated.stop}::${validated.dir}`;
        const now = Date.now();
        const cached = liveBusCache.get(cacheKey);
        if (cached && now - cached.timestamp < LIVE_BUS_TTL_MS) {
          sendJson(res, 200, cached.payload);
          return;
        }

        const payload = await fetchLiveBusPayload(
          { line: validated.line, stop: validated.stop, dir: validated.dir },
          workerEnv,
        );
        if (payload.source === 'live') {
          liveBusCache.set(cacheKey, { timestamp: now, payload });
        }
        sendJson(res, 200, payload);
      });

      server.middlewares.use('/api/tile', async (req, res) => {
        if (req.method !== 'GET') {
          sendJson(res, 405, { error: 'Method not allowed' });
          return;
        }
        const pathOnly = (req.url ?? '').split('?')[0];
        const parsed = validateTilePath(`/api/tile${pathOnly}`);
        if (!parsed.ok) {
          sendJson(res, 400, { error: parsed.error });
          return;
        }
        const cacheKey = `${parsed.layer}/${parsed.z}/${parsed.x}/${parsed.y}`;
        const cached = tileCache.get(cacheKey);
        if (cached) {
          // Refresh LRU order
          tileCache.delete(cacheKey);
          tileCache.set(cacheKey, cached);
          res.statusCode = 200;
          res.setHeader('Content-Type', cached.contentType);
          res.setHeader('Cache-Control', 'public, max-age=86400');
          res.end(cached.body);
          return;
        }

        const result = await fetchTiandituTile(parsed.layer, parsed.z, parsed.x, parsed.y, workerEnv);
        if (!result.ok) {
          sendJson(res, result.status, { error: result.error });
          return;
        }

        const buf = Buffer.from(result.body);
        if (tileCache.size >= MAX_TILE_CACHE) {
          const oldestKey = tileCache.keys().next().value;
          if (oldestKey !== undefined) tileCache.delete(oldestKey);
        }
        tileCache.set(cacheKey, { contentType: result.contentType, body: buf });
        res.statusCode = 200;
        res.setHeader('Content-Type', result.contentType);
        res.setHeader('Cache-Control', 'public, max-age=86400');
        res.end(buf);
      });
    },
  };
}

export default defineConfig(({ mode }) => {
  // Read .env.local in Node dev server only; never exposed to client bundle.
  const env = loadEnv(mode, process.cwd(), '');
  const workerEnv: WorkerEnv = {
    SH_DATA_TOKEN: env.SH_DATA_TOKEN,
    SH_DATA_API_URL: env.SH_DATA_API_URL,
    SH_DATA_METHOD: env.SH_DATA_METHOD,
    SH_DATA_AUTH_HEADER: env.SH_DATA_AUTH_HEADER,
    SH_DATA_EXTRA_PARAMS: env.SH_DATA_EXTRA_PARAMS,
    TIANDITU_TK: env.TIANDITU_TK,
  };

  return {
    plugins: [tinyZclProxyPlugin(workerEnv, env.GOOGLE_MAPS_API_KEY)],
  };
});
