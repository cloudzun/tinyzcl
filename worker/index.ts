import {
  fetchLiveBusPayload,
  fetchTiandituTile,
  fetchWeatherPayload,
  getLiveHealth,
  validateBusQuery,
  validateTilePath,
  type WorkerEnv,
} from './api';

declare global {
  interface CacheStorage {
    readonly default: Cache;
  }

  interface Fetcher {
    fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
  }

  interface ExecutionContext {
    waitUntil(promise: Promise<unknown>): void;
    passThroughOnException(): void;
  }

  interface ExportedHandler<E = unknown> {
    fetch(request: Request, env: E, ctx: ExecutionContext): Promise<Response> | Response;
  }
}

export interface Env extends WorkerEnv {
  ASSETS: Fetcher;
}

function jsonResponse(body: unknown, status: number, cacheControl: string): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': cacheControl,
    },
  });
}

function logApi(route: string, status: number, source: string, startMs: number): void {
  console.log(
    JSON.stringify({
      route,
      status,
      source,
      ms: Date.now() - startMs,
    }),
  );
}

async function handleWithEdgeCache<T extends { source: 'live' | 'fallback' }>(
  cacheUrl: string,
  maxAgeSec: number,
  ctx: ExecutionContext,
  route: string,
  startMs: number,
  fetcher: () => Promise<T>,
): Promise<Response> {
  const cacheKey = new Request(cacheUrl, { method: 'GET' });
  const cache = caches.default;
  const cached = await cache.match(cacheKey);
  if (cached) {
    logApi(route, cached.status, 'cache', startMs);
    return cached;
  }

  const payload = await fetcher();
  const isLive = payload.source === 'live';
  const cacheControl = isLive ? `public, max-age=${maxAgeSec}` : 'no-store';
  const response = jsonResponse(payload, 200, cacheControl);

  if (isLive) {
    ctx.waitUntil(cache.put(cacheKey, response.clone()));
  }

  logApi(route, 200, payload.source, startMs);
  return response;
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) {
      return env.ASSETS.fetch(request);
    }

    const startMs = Date.now();
    const route = url.pathname;

    if (request.method !== 'GET') {
      logApi(route, 405, 'validation', startMs);
      return jsonResponse({ error: 'Method not allowed' }, 405, 'no-store');
    }

    if (route === '/api/weather') {
      return handleWithEdgeCache(
        `${url.origin}/api/weather`,
        300,
        ctx,
        route,
        startMs,
        fetchWeatherPayload,
      );
    }

    if (route === '/api/live/health') {
      const health = getLiveHealth(env);
      logApi(route, 200, health.mode, startMs);
      return jsonResponse(health, 200, 'no-store');
    }

    if (route === '/api/live/bus') {
      const validated = validateBusQuery(url.searchParams);
      if (!validated.ok) {
        logApi(route, 400, 'validation', startMs);
        return jsonResponse({ error: validated.error }, 400, 'no-store');
      }

      const canonicalUrl = `${url.origin}/api/live/bus?line=${encodeURIComponent(
        validated.line,
      )}&stop=${encodeURIComponent(validated.stop)}&dir=${validated.dir}`;

      return handleWithEdgeCache(canonicalUrl, 30, ctx, route, startMs, () =>
        fetchLiveBusPayload(
          { line: validated.line, stop: validated.stop, dir: validated.dir },
          env,
        ),
      );
    }

    if (route.startsWith('/api/tile/')) {
      const parsed = validateTilePath(route);
      if (!parsed.ok) {
        logApi(route, 400, 'validation', startMs);
        return jsonResponse({ error: parsed.error }, 400, 'no-store');
      }

      const cacheKey = new Request(`${url.origin}${route}`, { method: 'GET' });
      const cache = caches.default;
      const cached = await cache.match(cacheKey);
      if (cached) {
        logApi(route, cached.status, 'cache', startMs);
        return cached;
      }

      const result = await fetchTiandituTile(parsed.layer, parsed.z, parsed.x, parsed.y, env);
      if (!result.ok) {
        logApi(route, result.status, 'error', startMs);
        return jsonResponse({ error: result.error }, result.status, 'no-store');
      }

      const response = new Response(result.body, {
        status: 200,
        headers: {
          'Content-Type': result.contentType,
          'Cache-Control': 'public, max-age=86400',
        },
      });
      ctx.waitUntil(cache.put(cacheKey, response.clone()));
      logApi(route, 200, 'live', startMs);
      return response;
    }

    logApi(route, 404, 'not-found', startMs);
    return jsonResponse({ error: 'API route not found' }, 404, 'no-store');
  },
} satisfies ExportedHandler<Env>;
