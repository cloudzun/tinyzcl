import type {
  CorridorSnapshotResponse,
  LiveBusApiResponse,
  LiveHealthResponse,
  RouteDirection,
  WeatherApiResponse,
} from '../types/bus';

const FETCH_TIMEOUT_MS = 6500;
const LIVE_BUS_CACHE_TTL_MS = 30_000;

interface BusCacheEntry {
  cachedAtMs: number;
  payload: LiveBusApiResponse;
}

const busCache = new Map<string, BusCacheEntry>();

const FALLBACK_WEATHER: WeatherApiResponse = {
  source: 'fallback',
  fetchedAt: new Date(0).toISOString(),
  tempC: 18,
  humidityPct: 60,
  windSpeedKmh: 8,
  windDirDeg: 110,
  weatherCode: 0,
  condition: 'CLEAR',
  label: '晴朗',
};

const FALLBACK_HEALTH: LiveHealthResponse = {
  hasToken: false,
  hasUrl: false,
  mode: 'l1-sim',
  supportedLines: ['747路', '闵行21路', '708路', '莘庄工业区2路', '闵行17路'],
};

async function fetchJsonSafe<T>(url: string, timeoutMs = FETCH_TIMEOUT_MS): Promise<T | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) {
      return null;
    }
    return (await response.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchCorridorSnapshot(): Promise<CorridorSnapshotResponse | null> {
  const data = await fetchJsonSafe<CorridorSnapshotResponse>('/api/corridor/snapshot', 8000);
  if (data && data.weather && data.l2Health && data.airQuality && data.commuteRoutes) {
    return data;
  }
  return null;
}

export async function fetchWeather(): Promise<WeatherApiResponse> {
  const data = await fetchJsonSafe<WeatherApiResponse>('/api/weather');
  if (data && typeof data.tempC === 'number' && typeof data.condition === 'string') {
    return data;
  }
  return {
    ...FALLBACK_WEATHER,
    fetchedAt: new Date().toISOString(),
  };
}

export async function fetchLiveHealth(): Promise<LiveHealthResponse> {
  const data = await fetchJsonSafe<LiveHealthResponse>('/api/live/health');
  if (data && typeof data.hasToken === 'boolean' && typeof data.hasUrl === 'boolean') {
    return data;
  }
  return { ...FALLBACK_HEALTH };
}

export async function fetchLiveBus(
  line: string,
  stop: string,
  dir: RouteDirection,
  force = false,
): Promise<LiveBusApiResponse> {
  const cacheKey = `${line}::${stop}::${dir}`;
  if (!force) {
    const cached = busCache.get(cacheKey);
    if (cached && Date.now() - cached.cachedAtMs < LIVE_BUS_CACHE_TTL_MS) {
      return cached.payload;
    }
  }

  const url = `/api/live/bus?line=${encodeURIComponent(line)}&stop=${encodeURIComponent(
    stop,
  )}&dir=${encodeURIComponent(dir)}`;
  const data = await fetchJsonSafe<LiveBusApiResponse>(url);

  const payload: LiveBusApiResponse =
    data && Array.isArray(data.arrivals)
      ? data
      : {
          source: 'fallback',
          line,
          stop,
          dir,
          fetchedAt: new Date().toISOString(),
          configured: { hasToken: false, hasUrl: false },
          arrivals: [],
          message: 'Live bus endpoint unreachable; running L1 simulation.',
        };

  busCache.set(cacheKey, {
    cachedAtMs: Date.now(),
    payload,
  });

  return payload;
}
