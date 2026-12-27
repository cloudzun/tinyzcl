import type {
  ComfortLevel,
  LiveBusApiResponse,
  LiveBusArrival,
  LiveHealthResponse,
  RouteDirection,
  ShOpenBusRecord,
  WeatherApiResponse,
  WeatherCondition,
} from '../src/types/bus';

export interface WorkerEnv {
  SH_DATA_TOKEN?: string;
  SH_DATA_API_URL?: string;
  SH_DATA_METHOD?: string;
  SH_DATA_AUTH_HEADER?: string;
  SH_DATA_EXTRA_PARAMS?: string;
  TIANDITU_TK?: string;
}

export type TiandituLayer = 'vec' | 'cva' | 'img' | 'cia';

const TIANDITU_LAYERS = new Set<string>(['vec', 'cva', 'img', 'cia']);

export const SUPPORTED_L2_LINES: string[] = [
  '747路',
  '闵行21路',
  '708路',
  '莘庄工业区2路',
  '闵行17路',
];

const UPSTREAM_TIMEOUT_MS = 4000;
const NEARBY_CACHE_TTL_MS = 60_000;
const RATE_LIMIT_COOLDOWN_MS = 60_000;
const QUOTA_CIRCUIT_BREAKER_MS = 10 * 60_000;

const STOP_WGS84_COORDS: Record<string, { lon: string; lat: string }> = {
  中春路申北路: { lon: '121.37054', lat: '31.09110' },
  中春路联农路: { lon: '121.38553', lat: '31.05788' },
  中春路颛兴路: { lon: '121.38101', lat: '31.06649' },
};

interface NearbyCacheEntry {
  timestamp: number;
  payload: unknown;
}

const nearbyCache = new Map<string, NearbyCacheEntry>();
const nearbyInflight = new Map<string, Promise<unknown>>();
let quotaBlockedUntilMs = 0;
let quotaBlockedMessage = '';

const OPEN_METEO_URL =
  'https://api.open-meteo.com/api/forecast?latitude=31.0745&longitude=121.3790&current=temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m,wind_direction_10m&timezone=Asia%2FShanghai';

function mapWmoCode(code: number): { condition: WeatherCondition; label: string } {
  if (code === 0) return { condition: 'CLEAR', label: '晴朗' };
  if (code === 1) return { condition: 'CLEAR', label: '晴间多云' };
  if (code === 2) return { condition: 'CLOUDY', label: '多云' };
  if (code === 3) return { condition: 'CLOUDY', label: '阴天' };
  if (code === 45 || code === 48) return { condition: 'MIST', label: '大雾' };
  if (code >= 51 && code <= 57) return { condition: 'RAIN', label: '毛毛雨' };
  if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82)) {
    return { condition: 'RAIN', label: '降雨' };
  }
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) {
    return { condition: 'MIST', label: '雨雪' };
  }
  if (code >= 95 && code <= 99) return { condition: 'STORM', label: '雷暴' };
  return { condition: 'CLOUDY', label: '多云' };
}

async function fetchJsonWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs = UPSTREAM_TIMEOUT_MS,
): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

export function validateBusQuery(
  searchParams: URLSearchParams,
):
  | { ok: true; line: string; stop: string; dir: RouteDirection }
  | { ok: false; error: string } {
  const line = searchParams.get('line')?.trim() ?? '';
  if (!line || line.length > 40) {
    return {
      ok: false,
      error: 'Invalid or missing "line" query parameter (expected non-empty string <= 40 chars).',
    };
  }

  const stop = searchParams.get('stop')?.trim() ?? '';
  if (!stop || stop.length > 40) {
    return {
      ok: false,
      error: 'Invalid or missing "stop" query parameter (expected non-empty string <= 40 chars).',
    };
  }

  const rawDir = searchParams.get('dir')?.trim();
  if (rawDir && rawDir !== 'south' && rawDir !== 'north') {
    return {
      ok: false,
      error: 'Invalid "dir" query parameter (expected "south" or "north").',
    };
  }
  const dir: RouteDirection = rawDir === 'north' ? 'north' : 'south';

  return { ok: true, line, stop, dir };
}

export async function fetchWeatherPayload(): Promise<WeatherApiResponse> {
  const fetchedAt = new Date().toISOString();
  try {
    const json = (await fetchJsonWithTimeout(OPEN_METEO_URL, {
      headers: {
        'User-Agent': 'TinyZCL/1.0',
        Accept: 'application/json',
      },
    })) as {
      current?: {
        temperature_2m?: unknown;
        relative_humidity_2m?: unknown;
        weather_code?: unknown;
        wind_speed_10m?: unknown;
        wind_direction_10m?: unknown;
      };
    };

    const c = json?.current;
    if (!c || typeof c !== 'object') {
      throw new Error('Missing current weather object');
    }

    const tempC = typeof c.temperature_2m === 'number' ? Math.round(c.temperature_2m) : 18;
    const humidityPct =
      typeof c.relative_humidity_2m === 'number' ? Math.round(c.relative_humidity_2m) : 60;
    const windSpeedKmh =
      typeof c.wind_speed_10m === 'number' ? Math.round(c.wind_speed_10m) : 8;
    const windDirDeg =
      typeof c.wind_direction_10m === 'number' ? Math.round(c.wind_direction_10m) : 110;
    const weatherCode = typeof c.weather_code === 'number' ? Math.round(c.weather_code) : 0;
    const mapped = mapWmoCode(weatherCode);

    return {
      source: 'live',
      fetchedAt,
      tempC,
      humidityPct,
      windSpeedKmh,
      windDirDeg,
      weatherCode,
      condition: mapped.condition,
      label: mapped.label,
    };
  } catch {
    return {
      source: 'fallback',
      fetchedAt,
      tempC: 18,
      humidityPct: 60,
      windSpeedKmh: 8,
      windDirDeg: 110,
      weatherCode: 0,
      condition: 'CLEAR',
      label: '晴朗',
    };
  }
}

export function getLiveHealth(env: WorkerEnv): LiveHealthResponse {
  const hasToken = Boolean(env.SH_DATA_TOKEN?.trim());
  const hasUrl = Boolean(env.SH_DATA_API_URL?.trim());
  return {
    hasToken,
    hasUrl,
    mode: hasToken && hasUrl ? 'l2-ready' : 'l1-sim',
    supportedLines: [...SUPPORTED_L2_LINES],
  };
}

function parseOptionalInt(raw: unknown): number | null {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? Math.round(raw) : null;
  }
  if (typeof raw === 'string') {
    const cleaned = raw.trim();
    if (!cleaned) return null;
    const match = /-?\d+(\.\d+)?/.exec(cleaned);
    if (!match) return null;
    const val = Number.parseFloat(match[0]);
    return Number.isFinite(val) ? Math.round(val) : null;
  }
  return null;
}

function parseNonNegInt(raw: unknown): number | null {
  const val = parseOptionalInt(raw);
  return val !== null && val >= 0 ? val : null;
}

function parseArriveTimeMin(raw: unknown): number | null {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (trimmed.includes('秒')) {
      const sec = parseNonNegInt(trimmed);
      return sec !== null ? Math.max(0, Math.round(sec / 60)) : null;
    }
    return parseNonNegInt(trimmed);
  }
  const num = parseNonNegInt(raw);
  if (num === null) return null;
  // Official Sai spec is in minutes; only convert if clearly given in seconds (> 120)
  return num > 120 ? Math.max(1, Math.round(num / 60)) : num;
}

function parseComfort(raw: unknown): ComfortLevel {
  const n = parseOptionalInt(raw);
  if (n === 1 || n === 2 || n === 3) return n;
  return 0;
}

function parseBarrierFree(raw: unknown): boolean | null {
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'number') {
    if (raw === 1) return true;
    if (raw === 0) return false;
    return null;
  }
  if (typeof raw === 'string') {
    const s = raw.trim().toLowerCase();
    if (s === 'true' || s === '1' || s === 'yes' || s === '是') return true;
    if (s === 'false' || s === '0' || s === 'no' || s === '否') return false;
  }
  return null;
}

function parseText(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  return s.length > 0 ? s : null;
}

function isRecordObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function flattenNearByTrafficItem(item: Record<string, unknown>): ShOpenBusRecord {
  const flat: Record<string, unknown> = { ...item };

  if (isRecordObject(item.point)) {
    if (item.point.lon !== undefined) flat.lon = item.point.lon;
    if (item.point.lat !== undefined) flat.lat = item.point.lat;
  }

  if (isRecordObject(item.sai)) {
    const sai = item.sai;
    for (const key of [
      'currentBusDistance',
      'currentBusArriveTime',
      'currentBusComfort',
      'currentBusStopCount',
      'currentLicensePlate',
      'currentBarrierFree',
      'nextBusDistance',
      'nextBusArriveTime',
      'nextBusStopCount',
      'nextLicensePlate',
      'nextBarrierFree',
    ]) {
      if (sai[key] !== undefined) flat[key] = sai[key];
    }
    if (flat.upDown === undefined && sai.upDown !== undefined) {
      flat.upDown = sai.upDown;
    }
  }

  if (isRecordObject(item.dispatchCarSchedule)) {
    const sched = item.dispatchCarSchedule;
    for (const key of ['direction', 'scheduleCode', 'scheduleMsgDefault', 'scheduleMsgShort']) {
      if (sched[key] !== undefined) flat[key] = sched[key];
    }
    if (Array.isArray(sched.dispatchCars) && isRecordObject(sched.dispatchCars[0])) {
      const firstCar = sched.dispatchCars[0];
      for (const key of ['vehicle', 'time', 'countdown']) {
        if (firstCar[key] !== undefined) flat[key] = firstCar[key];
      }
    }
  }

  return flat as ShOpenBusRecord;
}

function extractNestedArrayRecords(items: unknown[], out: ShOpenBusRecord[]): void {
  for (const item of items) {
    if (!isRecordObject(item)) continue;
    if ('sai' in item || 'dispatchCarSchedule' in item || 'point' in item) {
      out.push(flattenNearByTrafficItem(item));
      continue;
    }
    const nestedLists = [item.busList, item.lineList, item.lines, item.stopArriveInfo];
    let pushedNested = false;
    for (const sub of nestedLists) {
      if (Array.isArray(sub)) {
        for (const subItem of sub) {
          if (isRecordObject(subItem)) {
            out.push({
              ...(item as ShOpenBusRecord),
              ...(subItem as ShOpenBusRecord),
            });
            pushedNested = true;
          }
        }
      }
    }
    if (!pushedNested) {
      out.push(item as ShOpenBusRecord);
    }
  }
}

function extractRecords(payload: unknown): ShOpenBusRecord[] {
  if (Array.isArray(payload)) {
    const out: ShOpenBusRecord[] = [];
    extractNestedArrayRecords(payload, out);
    return out;
  }
  if (!isRecordObject(payload)) return [];

  if (Array.isArray(payload.nearByTrafficLineStop)) {
    const out: ShOpenBusRecord[] = [];
    extractNestedArrayRecords(payload.nearByTrafficLineStop, out);
    return out;
  }

  const candidates: unknown[] = [];
  if (isRecordObject(payload.data)) {
    candidates.push(
      payload.data.nearByTrafficLineStop,
      payload.data.list,
      payload.data.busList,
      payload.data.lineList,
      payload.data.lines,
      payload.data.stopArriveInfo,
      payload.data.records,
      payload.data,
    );
  } else {
    candidates.push(payload.data);
  }
  if (isRecordObject(payload.result)) {
    candidates.push(
      payload.result.nearByTrafficLineStop,
      payload.result.list,
      payload.result.busList,
      payload.result.lineList,
      payload.result.lines,
      payload.result.stopArriveInfo,
      payload.result.records,
      payload.result,
    );
  } else {
    candidates.push(payload.result);
  }
  candidates.push(payload.list, payload.busList, payload.lineList, payload.lines, payload.stopArriveInfo, payload);

  for (const c of candidates) {
    if (Array.isArray(c)) {
      const out: ShOpenBusRecord[] = [];
      extractNestedArrayRecords(c, out);
      if (out.length > 0) return out;
    }
    if (isRecordObject(c)) {
      const hasBusKeys =
        'lineName' in c ||
        'stopName' in c ||
        'currentBusDistance' in c ||
        'currentBusArriveTime' in c ||
        'currentBusStopCount' in c ||
        'scheduleCode' in c;
      if (hasBusKeys) return [flattenNearByTrafficItem(c)];
    }
  }
  return [];
}

const DIRECTION_END_PATTERNS: Record<string, { south: RegExp; north: RegExp }> = {
  '747路': { south: /鑫都城/, north: /上海南站/ },
  '闵行21路': { south: /浦江路|兰坪路/, north: /顾戴路|秀波路/ },
  '708路': { south: /新桥/, north: /莘庄|莘建/ },
  '莘庄工业区2路': { south: /元江路|元松路/, north: /秀波路|顾戴路/ },
  '闵行17路': { south: /富凯路|银林路|马桥/, north: /颛桥/ },
};

function selectBestRecord(
  records: ShOpenBusRecord[],
  query: { line: string; stop: string; dir: RouteDirection },
): ShOpenBusRecord | null {
  const lineMatched = records.filter((rec) => parseText(rec.lineName) === query.line);
  if (lineMatched.length === 0) return null;

  const targetDirCode = query.dir === 'south' ? '1' : '0';
  const endPatterns = DIRECTION_END_PATTERNS[query.line];

  const scored = lineMatched.map((rec) => {
    let score = 0;
    const stopName = parseText(rec.stopName) ?? '';
    if (stopName === query.stop) score += 6;
    else if (stopName.includes(query.stop) || query.stop.includes(stopName)) score += 3;

    const endStop = parseText(rec.endStopName) ?? '';
    const startStop = parseText(rec.startStopName) ?? '';
    let matchedByTerminus = false;
    if (endPatterns) {
      const wantPat = endPatterns[query.dir];
      const oppPat = endPatterns[query.dir === 'south' ? 'north' : 'south'];
      if (wantPat.test(endStop) || oppPat.test(startStop)) {
        score += 10;
        matchedByTerminus = true;
      } else if (oppPat.test(endStop) || wantPat.test(startStop)) {
        score -= 10;
        matchedByTerminus = true;
      }
    }

    if (!matchedByTerminus) {
      const recDir = rec.direction ?? rec.upDown;
      if (recDir !== undefined && String(recDir).trim() === targetDirCode) score += 2;
    }

    if (rec.currentBusDistance !== undefined || rec.currentBusArriveTime !== undefined) {
      score += 1;
    }

    return { rec, score };
  });

  scored.sort((a, b) => b.score - a.score);
  return scored[0].rec;
}

function recordToArrivals(
  rec: ShOpenBusRecord,
  query: { line: string; stop: string; dir: RouteDirection },
  fetchedAt: string,
): { arrivals: LiveBusArrival[]; scheduleMsg: string | null } {
  const lineName = parseText(rec.lineName) ?? query.line;
  const targetStopName = parseText(rec.stopName) ?? query.stop;
  const scheduleCode = parseOptionalInt(rec.scheduleCode);
  const scheduleMsg =
    parseText(rec.scheduleMsgShort) ?? parseText(rec.scheduleMsgDefault) ?? null;
  const countdown = parseText(rec.countdown);
  const updatedAt = parseText(rec.time) ?? fetchedAt;

  const arrivals: LiveBusArrival[] = [];

  const curDist = parseNonNegInt(rec.currentBusDistance);
  const curArrive = parseArriveTimeMin(rec.currentBusArriveTime);
  const curStops = parseNonNegInt(rec.currentBusStopCount);
  const curPlate = parseText(rec.currentLicensePlate) ?? parseText(rec.vehicle);
  const curBarrierFree = parseBarrierFree(rec.currentBarrierFree);
  const curComfort = parseComfort(rec.currentBusComfort);

  if (curDist !== null || curArrive !== null || curStops !== null || curPlate !== null) {
    arrivals.push({
      lineName,
      direction: query.dir,
      targetStopName,
      slot: 'current',
      distanceMeters: curDist,
      arriveTimeMin: curArrive,
      stopsAway: curStops,
      comfort: curComfort,
      licensePlate: curPlate,
      barrierFree: curBarrierFree,
      scheduleCode,
      scheduleMsg,
      countdown,
      source: 'live',
      updatedAt,
    });
  }

  const nextDist = parseNonNegInt(rec.nextBusDistance);
  const nextArrive = parseArriveTimeMin(rec.nextBusArriveTime);
  const nextStops = parseNonNegInt(rec.nextBusStopCount);
  const nextPlate = parseText(rec.nextLicensePlate);
  const nextBarrierFree = parseBarrierFree(rec.nextBarrierFree);

  if (nextDist !== null || nextArrive !== null || nextStops !== null || nextPlate !== null) {
    arrivals.push({
      lineName,
      direction: query.dir,
      targetStopName,
      slot: 'next',
      distanceMeters: nextDist,
      arriveTimeMin: nextArrive,
      stopsAway: nextStops,
      comfort: 0,
      licensePlate: nextPlate,
      barrierFree: nextBarrierFree,
      scheduleCode,
      scheduleMsg,
      countdown: null,
      source: 'live',
      updatedAt,
    });
  }

  return { arrivals, scheduleMsg };
}

export function parseShOpenBusResponse(
  rawJson: unknown,
  query: { line: string; stop: string; dir: RouteDirection },
  fetchedAt = new Date().toISOString(),
  configured: { hasToken: boolean; hasUrl: boolean } = { hasToken: true, hasUrl: true },
): LiveBusApiResponse {
  const records = extractRecords(rawJson);
  const best = selectBestRecord(records, query);

  if (!best) {
    return {
      source: 'fallback',
      line: query.line,
      stop: query.stop,
      dir: query.dir,
      fetchedAt,
      configured,
      arrivals: [],
      message: 'Upstream returned no matching stop arrival record.',
    };
  }

  const { arrivals, scheduleMsg } = recordToArrivals(best, query, fetchedAt);

  return {
    source: 'live',
    line: query.line,
    stop: query.stop,
    dir: query.dir,
    fetchedAt,
    configured,
    arrivals,
    message: scheduleMsg,
  };
}

export async function fetchLiveBusPayload(
  query: { line: string; stop: string; dir: RouteDirection },
  env: WorkerEnv,
): Promise<LiveBusApiResponse> {
  const fetchedAt = new Date().toISOString();
  const token = env.SH_DATA_TOKEN?.trim() ?? '';
  const apiUrl = env.SH_DATA_API_URL?.trim() ?? '';
  const hasToken = token.length > 0;
  const hasUrl = apiUrl.length > 0;

  if (!hasToken || !hasUrl) {
    return {
      source: 'fallback',
      line: query.line,
      stop: query.stop,
      dir: query.dir,
      fetchedAt,
      configured: { hasToken, hasUrl },
      arrivals: [],
      message: 'SH_DATA_API_URL not configured yet; running L1 simulation.',
    };
  }

  const nowMs = Date.now();
  if (nowMs < quotaBlockedUntilMs) {
    return {
      source: 'fallback',
      line: query.line,
      stop: query.stop,
      dir: query.dir,
      fetchedAt,
      configured: { hasToken, hasUrl },
      arrivals: [],
      message: quotaBlockedMessage || '上游限流(-2903052): 当天请求量超过阈值，已自动保持 L1 推算',
    };
  }

  try {
    let extraParams: Record<string, unknown> = {};
    if (env.SH_DATA_EXTRA_PARAMS?.trim()) {
      try {
        const parsed = JSON.parse(env.SH_DATA_EXTRA_PARAMS);
        if (isRecordObject(parsed)) {
          extraParams = parsed;
        }
      } catch {
        // Ignore malformed optional extra params JSON
      }
    }

    const isShSocietyGateway = apiUrl.includes(
      'data.sh.gov.cn/interface/idmp-api/gateway/portal/society-dataset/',
    );
    const dirCode = query.dir === 'south' ? '1' : '0';
    const stopCoord = STOP_WGS84_COORDS[query.stop] ?? STOP_WGS84_COORDS['中春路申北路'];

    const params: Record<string, unknown> = isShSocietyGateway
      ? {
          cityCode: '310100',
          isGetStopArrive: '1',
          lon: stopCoord.lon,
          lat: stopCoord.lat,
          nearRadiusDistance: '350',
          limit: 40,
          offset: 0,
          coordinateType: 1,
          ...extraParams,
        }
      : {
          ...extraParams,
          lineName: query.line,
          stopName: query.stop,
          direction: dirCode,
          upDown: dirCode,
        };

    const method = (env.SH_DATA_METHOD?.trim() || 'POST').toUpperCase();
    const authHeaderName = env.SH_DATA_AUTH_HEADER?.trim() || 'token';
    const authHeaderValue =
      authHeaderName.toLowerCase() === 'authorization' && !token.toLowerCase().startsWith('bearer ')
        ? `Bearer ${token}`
        : token;

    const headers: Record<string, string> = {
      Accept: 'application/json',
      'Cache-Control': 'no-cache',
      [authHeaderName]: authHeaderValue,
    };

    let targetUrl = apiUrl;
    const init: RequestInit = { method, headers };

    if (method === 'GET') {
      const u = new URL(apiUrl);
      for (const [k, v] of Object.entries(params)) {
        if (v !== undefined && v !== null) {
          u.searchParams.set(k, String(v));
        }
      }
      targetUrl = u.toString();
    } else {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(params);
    }

    let rawJson: unknown;
    const stopCacheKey = `${targetUrl}:${query.stop}`;
    const cachedStop = nearbyCache.get(stopCacheKey);
    if (isShSocietyGateway && cachedStop && nowMs - cachedStop.timestamp < NEARBY_CACHE_TTL_MS) {
      rawJson = cachedStop.payload;
    } else if (isShSocietyGateway) {
      let inflight = nearbyInflight.get(stopCacheKey);
      if (!inflight) {
        inflight = fetchJsonWithTimeout(targetUrl, init).finally(() => {
          nearbyInflight.delete(stopCacheKey);
        });
        nearbyInflight.set(stopCacheKey, inflight);
      }
      rawJson = await inflight;
      nearbyCache.set(stopCacheKey, { timestamp: Date.now(), payload: rawJson });
    } else {
      rawJson = await fetchJsonWithTimeout(targetUrl, init);
    }

    if (isRecordObject(rawJson) && typeof rawJson.retCode === 'number' && rawJson.retCode !== 0) {
      const retMsg = parseText(rawJson.retMsg) ?? '上游接口返回异常';
      const formatted = `上游限流(${rawJson.retCode}): ${retMsg}，已自动保持 L1 推算`;
      if (rawJson.retCode === -2903052 || retMsg.includes('超过阈值')) {
        quotaBlockedUntilMs = Date.now() + QUOTA_CIRCUIT_BREAKER_MS;
        quotaBlockedMessage = formatted;
        nearbyCache.delete(stopCacheKey);
      } else if (rawJson.retCode === -2903051 || retMsg.includes('过于频繁')) {
        quotaBlockedUntilMs = Date.now() + RATE_LIMIT_COOLDOWN_MS;
        quotaBlockedMessage = formatted;
        nearbyCache.delete(stopCacheKey);
      }
      return {
        source: 'fallback',
        line: query.line,
        stop: query.stop,
        dir: query.dir,
        fetchedAt,
        configured: { hasToken, hasUrl },
        arrivals: [],
        message: formatted,
      };
    }

    return parseShOpenBusResponse(rawJson, query, fetchedAt, { hasToken, hasUrl });
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'Upstream request failed';
    return {
      source: 'fallback',
      line: query.line,
      stop: query.stop,
      dir: query.dir,
      fetchedAt,
      configured: { hasToken, hasUrl },
      arrivals: [],
      message: `Live bus API fallback (${errMsg}); running L1 simulation.`,
    };
  }
}

export function validateTilePath(
  pathname: string,
):
  | { ok: true; layer: TiandituLayer; z: number; x: number; y: number }
  | { ok: false; error: string } {
  const m = /^\/api\/tile\/([a-z]+)\/(\d+)\/(\d+)\/(\d+)$/.exec(pathname);
  if (!m) {
    return { ok: false, error: 'Invalid tile path (expected /api/tile/{layer}/{z}/{x}/{y}).' };
  }
  const layer = m[1];
  if (!TIANDITU_LAYERS.has(layer)) {
    return { ok: false, error: 'Unsupported Tianditu layer.' };
  }
  const z = Number(m[2]);
  const x = Number(m[3]);
  const y = Number(m[4]);
  if (!Number.isInteger(z) || z < 11 || z > 18) {
    return { ok: false, error: 'Tile zoom z must be between 11 and 18.' };
  }
  const maxCoord = 1 << z;
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= maxCoord || y >= maxCoord) {
    return { ok: false, error: 'Tile x/y out of bounds for zoom level.' };
  }
  return { ok: true, layer: layer as TiandituLayer, z, x, y };
}

export async function fetchTiandituTile(
  layer: TiandituLayer,
  z: number,
  x: number,
  y: number,
  env: WorkerEnv,
): Promise<
  | { ok: true; status: 200; contentType: string; body: ArrayBuffer }
  | { ok: false; status: number; error: string }
> {
  const tk = env.TIANDITU_TK?.trim();
  if (!tk) {
    return { ok: false, status: 503, error: 'TIANDITU_TK not configured on server.' };
  }

  const sub = (x + y) % 8;
  const url = `https://t${sub}.tianditu.gov.cn/${layer}_w/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=${layer}&STYLE=default&TILEMATRIXSET=w&FORMAT=tiles&TILEMATRIX=${z}&TILEROW=${y}&TILECOL=${x}&tk=${encodeURIComponent(tk)}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      },
      signal: controller.signal,
    });
    if (!res.ok) {
      return { ok: false, status: 502, error: `Upstream Tianditu HTTP ${res.status}` };
    }
    const contentType = res.headers.get('content-type') || 'image/png';
    if (!contentType.startsWith('image/')) {
      return { ok: false, status: 502, error: `Unexpected upstream content-type: ${contentType}` };
    }
    const body = await res.arrayBuffer();
    return { ok: true, status: 200, contentType, body };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Tile fetch failed';
    return { ok: false, status: 502, error: msg };
  } finally {
    clearTimeout(timer);
  }
}
