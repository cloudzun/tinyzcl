#!/usr/bin/env node
/**
 * Live 12306 Timetable Fetcher for Xinzhuang Station & Corridor (莘庄枢纽 + 沪昆/沪苏湖/金山线过境列车)
 * Uses official zero-key kyfw.12306.cn endpoints:
 *   1. https://kyfw.12306.cn/otn/resources/js/framework/station_name.js
 *   2. https://kyfw.12306.cn/otn/leftTicket/init (session cookie & active CLeftTicketUrl)
 *   3. https://kyfw.12306.cn/otn/{CLeftTicketUrl}
 *   4. https://kyfw.12306.cn/otn/queryTrainInfo/query (route check for NKH-only candidates)
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const SCHEDULE_PATH = path.join(ROOT_DIR, 'data', 'corridor-rail-schedule.json');

const STATION_NAME_URL = 'https://kyfw.12306.cn/otn/resources/js/framework/station_name.js';
const LEFT_TICKET_INIT_URL = 'https://kyfw.12306.cn/otn/leftTicket/init';
const QUERY_INFO_URL = 'https://kyfw.12306.cn/otn/queryTrainInfo/query';

const BASE_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'application/json, text/javascript, */*; q=0.01',
  'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
  Referer: 'https://kyfw.12306.cn/otn/leftTicket/init',
};

const NORTH_EXCLUDED_STATIONS = new Set([
  '上海',
  '上海西',
  '南翔北',
  '安亭北',
  '安亭西',
  '太仓',
  '太仓南',
  '张家港',
  '常熟',
  '南通',
  '南通西',
  '昆山',
  '昆山南',
  '阳澄湖',
  '花桥',
  '苏州',
  '苏州北',
  '苏州园区',
  '苏州新区',
  '无锡',
  '无锡东',
  '无锡新区',
  '惠山',
  '常州',
  '常州北',
  '丹阳',
  '丹阳北',
  '镇江',
  '镇江南',
  '南京',
  '南京南',
]);

// Guaranteed SW corridor hubs served from 上海南 via 莘庄
const SW_DEST_CODES = [
  'HGH', // 杭州东 / 杭州西 / 杭州南 / 杭州
  'VZH', // 湖州 / 湖州东 / 湖州南浔
  'SMU', // 苏州南
  'IMH', // 上海松江
  'JXH', // 嘉兴 / 嘉兴南
  'EAH', // 嘉善南 / 嘉善
  'JBH', // 金华 / 金华南
  'YWH', // 义乌
  'NGH', // 宁波
  'VRH', // 温州南
  'WHH', // 芜湖
  'ENH', // 合肥南
  'NYH', // 黄山北
  'WHN', // 武汉
  'CSQ', // 长沙
  'NCG', // 南昌
];

function getTomorrowShanghai() {
  const now = new Date();
  const tomorrow = new Date(now.getTime() + 24 * 60 * 60 * 1000);
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(tomorrow);
}

function parseArgs(argv) {
  let date = getTomorrowShanghai();
  for (const arg of argv) {
    if (arg.startsWith('--date=')) {
      const val = arg.slice('--date='.length).trim();
      if (/^\d{4}-\d{2}-\d{2}$/.test(val)) date = val;
    }
  }
  return { date };
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function parseHHMM(raw) {
  const m = /^(\d{2}):(\d{2})$/.exec(String(raw ?? '').trim());
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

function formatHHMM(totalMin) {
  const norm = ((Math.round(totalMin) % 1440) + 1440) % 1440;
  const h = Math.floor(norm / 60);
  const m = norm % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

async function fetchTextWithRetry(url, headers, timeoutMs = 15000, retries = 3) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, { headers, signal: controller.signal });
      clearTimeout(timer);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.text();
    } catch (err) {
      clearTimeout(timer);
      lastErr = err;
      if (attempt < retries) await sleep(500 * (attempt + 1));
    }
  }
  throw lastErr;
}

async function fetchJsonWithRetry(url, headers, timeoutMs = 15000, retries = 3) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const text = await fetchTextWithRetry(url, headers, timeoutMs, 1);
      if (text.trimStart().startsWith('<')) {
        throw new Error('Non-JSON HTML response');
      }
      return JSON.parse(text);
    } catch (err) {
      lastErr = err;
      if (attempt < retries) await sleep(700 * (attempt + 1));
    }
  }
  throw lastErr;
}

async function loadStationMap() {
  const raw = await fetchTextWithRetry(STATION_NAME_URL, BASE_HEADERS, 20000);
  const codeToName = new Map();
  for (const entry of raw.split('@').slice(1)) {
    const parts = entry.split('|');
    if (parts[1] && parts[2]) {
      codeToName.set(parts[2].trim(), parts[1].trim());
    }
  }
  return codeToName;
}

async function initKyfwSession() {
  const res = await fetch(LEFT_TICKET_INIT_URL, { headers: BASE_HEADERS });
  if (!res.ok) throw new Error(`leftTicket/init HTTP ${res.status}`);
  const cookies = (res.headers.getSetCookie?.() ?? []).map((c) => c.split(';')[0]).join('; ');
  const html = await res.text();
  const qMatch = html.match(/var CLeftTicketUrl\s*=\s*'([^']+)'/);
  const leftTicketPath = qMatch ? qMatch[1] : 'leftTicket/queryG';
  return {
    leftTicketPath,
    headers: {
      ...BASE_HEADERS,
      ...(cookies ? { Cookie: cookies } : {}),
    },
  };
}

function classifyNationalTrain(trainCode, date, viaHint) {
  const hint = viaHint ? `经停${viaHint}` : '沪昆/沪苏湖过境';
  if (trainCode.startsWith('G')) {
    return {
      livery: 'hsr-fuxing',
      carCount: 8,
      speedMps: 34,
      serviceLabel: '复兴号高铁',
      routeNote: `12306 图定(${date}) · ${hint}`,
    };
  }
  if (trainCode.startsWith('C')) {
    return {
      livery: 'hsr-hexie',
      carCount: 8,
      speedMps: 30,
      serviceLabel: '城际动车',
      routeNote: `12306 图定(${date}) · ${hint}`,
    };
  }
  if (/^D\d{4}$/.test(trainCode)) {
    return {
      livery: 'hsr-hexie',
      carCount: 8,
      speedMps: 30,
      serviceLabel: '和谐号动车',
      routeNote: `12306 图定(${date}) · ${hint}`,
    };
  }
  if (/^D\d{1,3}$/.test(trainCode)) {
    return {
      livery: 'rail-green',
      carCount: 9,
      speedMps: 25,
      serviceLabel: 'CR200J 动集',
      routeNote: `12306 图定(${date}) · 动力集中型动车(${hint})`,
    };
  }
  return {
    livery: 'rail-green',
    carCount: 9,
    speedMps: 22,
    serviceLabel: '国铁普速',
    routeNote: `12306 图定(${date}) · ${hint}`,
  };
}

function enrichJinshanEntries(cfg, date) {
  const enrichDir = (list = [], direction) =>
    list.map((entry) => {
      const stopsAtXinzhuang = entry.service !== 'express';
      const originatesAtXinzhuang = direction === 'south' && entry.trainNo.startsWith('S16');
      const terminatesAtXinzhuang = direction === 'north' && entry.to === '莘庄';
      const from =
        entry.from ??
        (direction === 'south'
          ? originatesAtXinzhuang
            ? '莘庄'
            : '上海南'
          : '金山卫');
      const serviceLabel =
        entry.serviceLabel ??
        (entry.service === 'express'
          ? '金山铁路直达快车'
          : entry.trainNo.startsWith('S12')
            ? '金山铁路大站车'
            : '金山铁路站站停');
      return {
        ...entry,
        from,
        livery: 'jinshan-crh6a',
        carCount: 8,
        speedMps: entry.service === 'express' ? 30 : 24,
        serviceLabel,
        stopsAtXinzhuang,
        originatesAtXinzhuang,
        terminatesAtXinzhuang,
        routeNote: `12306 图定 · 金山铁路(${from}→${entry.to})`,
      };
    });

  const south = enrichDir(cfg.departuresByDirection?.south ?? [], 'south');
  const north = enrichDir(cfg.departuresByDirection?.north ?? [], 'north');
  const all = [...south, ...north].sort((a, b) => a.time.localeCompare(b.time));
  if (all.length > 0) {
    cfg.firstTrain = all[0].time;
    cfg.lastTrain = all[all.length - 1].time;
    cfg.departuresByDirection = { south, north };
    cfg.note = `12306 实况图定(${date}) · 金山铁路 下行${south.length}班 / 上行${north.length}班（共${all.length}班）`;
  }
  return { southCount: south.length, northCount: north.length };
}

async function main() {
  const { date } = parseArgs(process.argv.slice(2));
  console.log(`[12306] Loading station map and initializing kyfw.12306.cn session for ${date}...`);

  const codeToName = await loadStationMap();
  const { leftTicketPath, headers } = await initKyfwSession();
  console.log(`[12306] Loaded ${codeToName.size} stations | API=${leftTicketPath}`);

  const queryOD = async (fromCode, toCode) => {
    const url = `https://kyfw.12306.cn/otn/${leftTicketPath}?leftTicketDTO.train_date=${date}&leftTicketDTO.from_station=${fromCode}&leftTicketDTO.to_station=${toCode}&purpose_codes=ADULT`;
    const json = await fetchJsonWithRetry(url, headers);
    return {
      result: Array.isArray(json?.data?.result) ? json.data.result : [],
      map: json?.data?.map ?? {},
    };
  };

  const southByTrainNo = new Map();
  const northByTrainNo = new Map();

  // 1. Query guaranteed SW corridor OD pairs touching 上海南
  for (const dest of SW_DEST_CODES) {
    for (const [f, t, isSouth] of [
      ['SNH', dest, true],
      [dest, 'SNH', false],
    ]) {
      try {
        const { result, map } = await queryOD(f, t);
        for (const row of result) {
          const p = row.split('|');
          const trainNo = p[2];
          const code = p[3];
          const startC = p[4];
          const endC = p[5];
          const fromC = p[6];
          const toC = p[7];
          const startTime = p[8];
          const arriveTime = p[9];
          if (!/^[GDCZTK]\d+$/.test(code) || !trainNo) continue;

          const startName = codeToName.get(startC) ?? map[startC] ?? startC;
          const endName = codeToName.get(endC) ?? map[endC] ?? endC;
          const viaName = isSouth
            ? (codeToName.get(toC) ?? map[toC] ?? '')
            : (codeToName.get(fromC) ?? map[fromC] ?? '');

          // Exclude trains routed northward via Huning/Husutong (e.g. 太仓/苏州/张家港) without passing 莘庄
          if (NORTH_EXCLUDED_STATIONS.has(viaName)) continue;

          if (isSouth && fromC === 'SNH') {
            const dep = parseHHMM(startTime);
            if (dep === null) continue;
            const xzhTime = formatHHMM(dep + (/^[ZTK]/.test(code) ? 6 : 5));
            if (!southByTrainNo.has(trainNo)) {
              southByTrainNo.set(trainNo, {
                trainNo: code,
                rawTrainNo: trainNo,
                from: startName,
                to: endName,
                via: viaName,
                time: xzhTime,
              });
            }
          } else if (!isSouth && toC === 'SNH') {
            const arr = parseHHMM(arriveTime);
            if (arr === null) continue;
            const xzhTime = formatHHMM(arr - (/^[ZTK]/.test(code) ? 6 : 5));
            if (!northByTrainNo.has(trainNo)) {
              northByTrainNo.set(trainNo, {
                trainNo: code,
                rawTrainNo: trainNo,
                from: startName,
                to: endName,
                via: viaName,
                time: xzhTime,
              });
            }
          }
        }
      } catch (err) {
        console.warn(`[12306] OD ${f}->${t} failed: ${err.message}`);
      }
      await sleep(160);
    }
  }

  // 2. Also query 上海南 <-> 南京南 (NKH): keep Husuhu trains (via 盛泽/上海松江), exclude northern Huning trains
  let nkhChecked = 0;
  let nkhExcluded = 0;
  for (const [f, t, isSouth] of [
    ['SNH', 'NKH', true],
    ['NKH', 'SNH', false],
  ]) {
    try {
      const { result, map } = await queryOD(f, t);
      for (const row of result) {
        const p = row.split('|');
        const trainNo = p[2];
        const code = p[3];
        const startC = p[4];
        const endC = p[5];
        const fromC = p[6];
        const toC = p[7];
        const startTime = p[8];
        const arriveTime = p[9];
        if (!/^[GDCZTK]\d+$/.test(code) || !trainNo) continue;
        if (isSouth && (fromC !== 'SNH' || southByTrainNo.has(trainNo))) continue;
        if (!isSouth && (toC !== 'SNH' || northByTrainNo.has(trainNo))) continue;

        nkhChecked += 1;
        const infoUrl = `${QUERY_INFO_URL}?leftTicketDTO.train_no=${encodeURIComponent(trainNo)}&leftTicketDTO.train_date=${date}&rand_code=`;
        const info = await fetchJsonWithRetry(infoUrl, headers);
        const stops = Array.isArray(info?.data?.data) ? info.data.data : [];
        const snhIdx = stops.findIndex((s) => s.station_name === '上海南');
        if (snhIdx < 0) continue;
        const adj = isSouth ? stops[snhIdx + 1]?.station_name : stops[snhIdx - 1]?.station_name;
        if (!adj || NORTH_EXCLUDED_STATIONS.has(adj)) {
          nkhExcluded += 1;
          continue;
        }
        const startName = codeToName.get(startC) ?? map[startC] ?? startC;
        const endName = codeToName.get(endC) ?? map[endC] ?? endC;
        if (isSouth) {
          const dep = parseHHMM(startTime);
          if (dep !== null) {
            southByTrainNo.set(trainNo, {
              trainNo: code,
              rawTrainNo: trainNo,
              from: startName,
              to: endName,
              via: adj,
              time: formatHHMM(dep + 5),
            });
          }
        } else {
          const arr = parseHHMM(arriveTime);
          if (arr !== null) {
            northByTrainNo.set(trainNo, {
              trainNo: code,
              rawTrainNo: trainNo,
              from: startName,
              to: endName,
              via: adj,
              time: formatHHMM(arr - 5),
            });
          }
        }
        await sleep(140);
      }
    } catch (err) {
      console.warn(`[12306] OD ${f}->${t} failed: ${err.message}`);
    }
    await sleep(160);
  }

  // 3. Also query conventional Z/T/K Hukun trains from 上海站 (SHH <-> JXH / XHH) passing 七宝—莘庄—春申—松江
  for (const dest of ['JXH', 'XHH']) {
    for (const [f, t, isSouth] of [
      ['SHH', dest, true],
      [dest, 'SHH', false],
    ]) {
      try {
        const { result, map } = await queryOD(f, t);
        for (const row of result) {
          const p = row.split('|');
          const trainNo = p[2];
          const code = p[3];
          const startC = p[4];
          const endC = p[5];
          const fromC = p[6];
          const toC = p[7];
          const startTime = p[8];
          const arriveTime = p[9];
          if (!/^[ZTK]\d+$/.test(code) || !trainNo) continue;
          const startName = codeToName.get(startC) ?? map[startC] ?? startC;
          const endName = codeToName.get(endC) ?? map[endC] ?? endC;

          if (isSouth && fromC === 'SHH' && !southByTrainNo.has(trainNo)) {
            const dep = parseHHMM(startTime);
            if (dep !== null) {
              southByTrainNo.set(trainNo, {
                trainNo: code,
                rawTrainNo: trainNo,
                from: startName,
                to: endName,
                via: '上海→松江(经莘庄)',
                time: formatHHMM(dep + 22),
              });
            }
          } else if (!isSouth && toC === 'SHH' && !northByTrainNo.has(trainNo)) {
            const arr = parseHHMM(arriveTime);
            if (arr !== null) {
              northByTrainNo.set(trainNo, {
                trainNo: code,
                rawTrainNo: trainNo,
                from: startName,
                to: endName,
                via: '松江→上海(经莘庄)',
                time: formatHHMM(arr - 22),
              });
            }
          }
        }
      } catch (err) {
        console.warn(`[12306] SHH Z/T/K OD ${f}->${t} failed: ${err.message}`);
      }
      await sleep(160);
    }
  }

  const buildEntries = (map) => {
    const out = [];
    const seen = new Set();
    for (const item of map.values()) {
      const k = `${item.trainNo}@${item.time}`;
      if (seen.has(k)) continue;
      seen.add(k);
      const meta = classifyNationalTrain(item.trainNo, date, item.via);
      out.push({
        trainNo: item.trainNo,
        time: item.time,
        service: 'express',
        from: item.from,
        to: item.to,
        livery: meta.livery,
        carCount: meta.carCount,
        speedMps: meta.speedMps,
        serviceLabel: meta.serviceLabel,
        stopsAtXinzhuang: false,
        routeNote: meta.routeNote,
      });
    }
    return out.sort((a, b) => a.time.localeCompare(b.time) || a.trainNo.localeCompare(b.trainNo));
  };

  const natSouth = buildEntries(southByTrainNo);
  const natNorth = buildEntries(northByTrainNo);
  const allNat = [...natSouth, ...natNorth].sort((a, b) => a.time.localeCompare(b.time));

  const schedule = JSON.parse(await fs.readFile(SCHEDULE_PATH, 'utf8'));
  let jsStats = { southCount: 0, northCount: 0 };

  for (const cfg of schedule) {
    if (cfg.kind === 'suburban-jinshan') {
      jsStats = enrichJinshanEntries(cfg, date);
    } else if (cfg.kind === 'national-rail' && allNat.length > 0) {
      cfg.firstTrain = allNat[0].time;
      cfg.lastTrain = allNat[allNat.length - 1].time;
      cfg.departuresByDirection = { south: natSouth, north: natNorth };
      cfg.note = `12306 实况图定(${date}) · 沪昆/沪苏湖过境 下行${natSouth.length}班 / 上行${natNorth.length}班（共${allNat.length}班）`;
    }
  }

  await fs.writeFile(SCHEDULE_PATH, JSON.stringify(schedule, null, 2) + '\n', 'utf8');

  const countPrefix = (arr) => {
    const counts = {};
    for (const x of arr) counts[x.trainNo[0]] = (counts[x.trainNo[0]] ?? 0) + 1;
    return counts;
  };

  console.log(`\n[12306] Successfully updated ${SCHEDULE_PATH}`);
  console.log(`  Jinshan Railway: south=${jsStats.southCount}, north=${jsStats.northCount} (total=${jsStats.southCount + jsStats.northCount})`);
  console.log(`  National Rail:   south=${natSouth.length} ${JSON.stringify(countPrefix(natSouth))}, north=${natNorth.length} ${JSON.stringify(countPrefix(natNorth))} (total=${allNat.length})`);
  console.log(`  NKH extra filter: checked=${nkhChecked}, excluded_northern=${nkhExcluded}`);
}

main().catch((err) => {
  console.error('[12306] Fatal error:', err);
  process.exit(1);
});
