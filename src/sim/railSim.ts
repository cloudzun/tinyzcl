import type {
  CorridorWorld,
  RailKind,
  RailRouteGeometry,
  RailScheduleConfig,
  RouteDirection,
  StopRouteTimetable,
  StopTimetableSummary,
  TrainAgent,
  TrainLivery,
} from '../types/bus';

const SAFE_RAIL_HEADWAY_M = 180;
const RAIL_ACCEL_MPS2 = 1.1;
const RAIL_DECEL_MPS2 = 1.3;

const NAT_SOUTH_SERIES: Array<{
  trainNo: string;
  livery: TrainLivery;
  carCount: number;
  speedMps: number;
  to: string;
  serviceLabel: string;
}> = [
  { trainNo: 'G7301', livery: 'hsr-fuxing', carCount: 8, speedMps: 34, to: '杭州东', serviceLabel: '复兴号过境高铁' },
  { trainNo: 'D3103', livery: 'hsr-hexie', carCount: 8, speedMps: 29, to: '温州南', serviceLabel: '和谐号过境动车' },
  { trainNo: 'Z257', livery: 'rail-green', carCount: 9, speedMps: 21, to: '重庆西', serviceLabel: '国铁普速过境' },
  { trainNo: 'G7505', livery: 'hsr-fuxing', carCount: 8, speedMps: 34, to: '宁波', serviceLabel: '复兴号过境高铁' },
  { trainNo: 'K181', livery: 'rail-green', carCount: 9, speedMps: 20, to: '昆明', serviceLabel: '国铁普速过境' },
  { trainNo: 'D3205', livery: 'hsr-hexie', carCount: 8, speedMps: 29, to: '厦门北', serviceLabel: '和谐号过境动车' },
];

const NAT_NORTH_SERIES: Array<{
  trainNo: string;
  livery: TrainLivery;
  carCount: number;
  speedMps: number;
  to: string;
  serviceLabel: string;
}> = [
  { trainNo: 'G7310', livery: 'hsr-fuxing', carCount: 8, speedMps: 34, to: '上海南', serviceLabel: '复兴号过境高铁' },
  { trainNo: 'C3602', livery: 'hsr-hexie', carCount: 8, speedMps: 29, to: '上海南', serviceLabel: '和谐号过境动车' },
  { trainNo: 'T112', livery: 'rail-green', carCount: 9, speedMps: 21, to: '上海南', serviceLabel: '国铁普速过境' },
  { trainNo: 'G7512', livery: 'hsr-fuxing', carCount: 8, speedMps: 34, to: '上海虹桥', serviceLabel: '复兴号过境高铁' },
  { trainNo: 'Z258', livery: 'rail-green', carCount: 9, speedMps: 21, to: '上海南', serviceLabel: '国铁普速过境' },
  { trainNo: 'D3104', livery: 'hsr-hexie', carCount: 8, speedMps: 29, to: '上海南', serviceLabel: '和谐号过境动车' },
];

interface ScheduledTrainTrip {
  tripId: string;
  routeId: string;
  kind: RailKind;
  lineName: string;
  trainNo: string;
  serviceLabel: string;
  direction: RouteDirection;
  originName?: string;
  destinationName: string;
  routeNote?: string;
  color: string;
  livery: TrainLivery;
  carCount: number;
  cruiseSpeedMps: number;
  dwellSec: number;
  stopsAtXinzhuang: boolean;
  terminateAtXinzhuang: boolean;
  xinzhuangSec: number;
  entryClockSec: number;
  startS: number;
  allStopIndices: number[];
}

interface InternalTrain extends TrainAgent {
  tripId: string;
  cruiseSpeedMps: number;
  dwellSec: number;
  terminateAtXinzhuang: boolean;
  nextStopIdx: number;
  completedStops: Set<number>;
}

function parseClockSec(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return 0;
  return h * 3600 + m * 60;
}

function formatClockHM(sec: number): string {
  const norm = ((Math.floor(sec) % 86400) + 86400) % 86400;
  const hh = Math.floor(norm / 3600);
  const mm = Math.floor((norm % 3600) / 60);
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

export class RailSimulation {
  private readonly world: CorridorWorld;
  private readonly schedulesByKind = new Map<RailKind, RailScheduleConfig>();
  private readonly tripsByRoute = new Map<string, ScheduledTrainTrip[]>();
  private readonly spawnedTripIds = new Set<string>();
  private trains: InternalTrain[] = [];
  private lastClockSec = 0;

  constructor(world: CorridorWorld, railSchedules: RailScheduleConfig[]) {
    this.world = world;
    for (const cfg of railSchedules) {
      this.schedulesByKind.set(cfg.kind, cfg);
    }
    this.buildDailyTrips();
  }

  private buildMetroDepartures(cfg: RailScheduleConfig): number[] {
    const startSec = parseClockSec(cfg.firstTrain);
    const endSec = parseClockSec(cfg.lastTrain);
    const out: number[] = [];
    let t = startSec;
    while (t <= endSec) {
      out.push(t);
      const hr = t / 3600;
      const isPeak = (hr >= 7 && hr < 9.5) || (hr >= 17 && hr < 19.5);
      const isLate = hr >= 21 || hr < 6.5;
      const hwMin = isPeak
        ? cfg.peakHeadwayMin
        : isLate
          ? (cfg.eveningHeadwayMin ?? cfg.offPeakHeadwayMin)
          : cfg.offPeakHeadwayMin;
      t += Math.max(2, hwMin) * 60;
    }
    return out;
  }

  private buildDailyTrips(): void {
    this.tripsByRoute.clear();

    for (const route of this.world.railRoutes) {
      const cfg = this.schedulesByKind.get(route.kind);
      if (!cfg) continue;
      const trips: ScheduledTrainTrip[] = [];
      const xinzhuangIdx = route.stops.findIndex((s) => s.name === '莘庄');
      const xinzhuangS = xinzhuangIdx >= 0 ? route.stops[xinzhuangIdx].s : route.totalLength * 0.5;

      if (route.kind === 'metro-1' || route.kind === 'metro-5') {
        const times = this.buildMetroDepartures(cfg);
        times.forEach((baseSec, idx) => {
          // Stagger opposite direction by half headway so both directions appear steadily
          const depSec = baseSec + (route.direction === 'north' ? 95 : 0);
          const isTerminatingOriginSouth =
            (route.kind === 'metro-5' && route.direction === 'south') ||
            (route.kind === 'metro-1' && route.direction === 'north');
          const startS =
            isTerminatingOriginSouth && xinzhuangIdx >= 0
              ? Math.max(0, xinzhuangS - 18)
              : 0;
          const dest =
            route.kind === 'metro-5' && route.direction === 'south' && cfg.alternatingDestinations?.length
              ? cfg.alternatingDestinations[idx % cfg.alternatingDestinations.length]
              : route.destinationName;
          const preTravelSec = startS === 0 && xinzhuangIdx >= 0 ? xinzhuangS / (cfg.cruiseSpeedMps * 0.8) : 0;

          trips.push({
            tripId: `${route.id}-${idx}`,
            routeId: route.id,
            kind: route.kind,
            lineName: cfg.lineName,
            trainNo: `${cfg.shortLabel}#${String(idx + 1).padStart(2, '0')}`,
            serviceLabel: route.kind === 'metro-1' ? '1号线地铁' : '5号线地铁',
            direction: route.direction,
            destinationName: dest,
            color: cfg.color,
            livery: cfg.livery,
            carCount: cfg.carCount,
            cruiseSpeedMps: cfg.cruiseSpeedMps,
            dwellSec: cfg.dwellSec,
            stopsAtXinzhuang: true,
            terminateAtXinzhuang:
              (route.kind === 'metro-1' && route.direction === 'south') ||
              (route.kind === 'metro-5' && route.direction === 'north'),
            xinzhuangSec: depSec,
            entryClockSec: depSec - preTravelSec,
            startS,
            allStopIndices: route.stops.map((_, si) => si),
          });
        });
      } else if (route.kind === 'suburban-jinshan') {
        const entries = cfg.departuresByDirection?.[route.direction] ?? [];
        entries.forEach((entry, idx) => {
          const xinzhuangSec = parseClockSec(entry.time);
          const isExpress = entry.service === 'express';
          const speed = entry.speedMps ?? (isExpress ? (cfg.expressSpeedMps ?? 30) : cfg.cruiseSpeedMps);
          const originatesAtXinzhuang =
            entry.originatesAtXinzhuang ?? (route.direction === 'south' && entry.trainNo.startsWith('S16'));
          const terminatesAtXinzhuang =
            entry.terminatesAtXinzhuang ?? (route.direction === 'north' && entry.to === '莘庄');
          const stopsAtXinzhuang = entry.stopsAtXinzhuang ?? !isExpress;
          const startS =
            originatesAtXinzhuang && xinzhuangIdx >= 0 ? Math.max(0, xinzhuangS - 20) : 0;
          const preTravelSec =
            startS === 0 ? xinzhuangS / (speed * 0.9) : 0;

          trips.push({
            tripId: `${route.id}-${entry.trainNo}-${idx}`,
            routeId: route.id,
            kind: route.kind,
            lineName: cfg.lineName,
            trainNo: entry.trainNo,
            serviceLabel: entry.serviceLabel ?? (isExpress ? '金山铁路直达快车' : '金山铁路站站停'),
            direction: route.direction,
            originName: entry.from,
            destinationName: entry.to,
            routeNote: entry.routeNote ?? cfg.note,
            color: cfg.color,
            livery: entry.livery ?? cfg.livery,
            carCount: entry.carCount ?? cfg.carCount,
            cruiseSpeedMps: speed,
            dwellSec: stopsAtXinzhuang ? cfg.dwellSec : 0,
            stopsAtXinzhuang,
            terminateAtXinzhuang: terminatesAtXinzhuang,
            xinzhuangSec,
            entryClockSec: xinzhuangSec - preTravelSec,
            startS,
            allStopIndices: stopsAtXinzhuang ? route.stops.map((_, si) => si) : [],
          });
        });
      } else if (route.kind === 'national-rail') {
        const entries = cfg.departuresByDirection?.[route.direction] ?? [];
        if (entries.length > 0) {
          entries.forEach((entry, idx) => {
            const livery: TrainLivery = entry.livery ?? 'hsr-fuxing';
            const speed = entry.speedMps ?? cfg.cruiseSpeedMps;
            const xinzhuangSec = parseClockSec(entry.time);
            const preTravelSec = (route.totalLength * 0.5) / speed;
            trips.push({
              tripId: `${route.id}-${entry.trainNo}-${idx}`,
              routeId: route.id,
              kind: route.kind,
              lineName: cfg.lineName,
              trainNo: entry.trainNo,
              serviceLabel: entry.serviceLabel ?? '国铁过境列车',
              direction: route.direction,
              originName: entry.from,
              destinationName: entry.to,
              routeNote: entry.routeNote ?? cfg.note,
              color:
                livery === 'hsr-fuxing'
                  ? '#dc2626'
                  : livery === 'hsr-hexie'
                    ? '#2563eb'
                    : '#15803d',
              livery,
              carCount: entry.carCount ?? cfg.carCount,
              cruiseSpeedMps: speed,
              dwellSec: 0,
              stopsAtXinzhuang: entry.stopsAtXinzhuang ?? false,
              terminateAtXinzhuang: false,
              xinzhuangSec,
              entryClockSec: xinzhuangSec - preTravelSec,
              startS: 0,
              allStopIndices: [],
            });
          });
        } else {
          const series = route.direction === 'south' ? NAT_SOUTH_SERIES : NAT_NORTH_SERIES;
          const times = this.buildMetroDepartures(cfg);
          times.forEach((baseSec, idx) => {
            const spec = series[idx % series.length];
            const xinzhuangSec = baseSec + (route.direction === 'north' ? 320 : 120);
            const preTravelSec = (route.totalLength * 0.5) / spec.speedMps;
            trips.push({
              tripId: `${route.id}-${spec.trainNo}-${idx}`,
              routeId: route.id,
              kind: route.kind,
              lineName: cfg.lineName,
              trainNo: spec.trainNo,
              serviceLabel: spec.serviceLabel,
              direction: route.direction,
              destinationName: spec.to,
              color:
                spec.livery === 'hsr-fuxing'
                  ? '#dc2626'
                  : spec.livery === 'hsr-hexie'
                    ? '#2563eb'
                    : '#15803d',
              livery: spec.livery,
              carCount: spec.carCount,
              cruiseSpeedMps: spec.speedMps,
              dwellSec: 0,
              stopsAtXinzhuang: false,
              terminateAtXinzhuang: false,
              xinzhuangSec,
              entryClockSec: xinzhuangSec - preTravelSec,
              startS: 0,
              allStopIndices: [],
            });
          });
        }
      }

      trips.sort((a, b) => a.entryClockSec - b.entryClockSec);
      this.tripsByRoute.set(route.id, trips);
    }
  }

  private spawnTrain(route: RailRouteGeometry, trip: ScheduledTrainTrip, initialS: number): InternalTrain {
    const sample = this.world.sampleRouteAt(route, initialS);
    const nextStopIdx = trip.allStopIndices.find((si) => route.stops[si].s >= initialS - 1) ?? route.stops.length;
    const isDwellingOrigin =
      trip.startS > 0 &&
      Math.abs(initialS - trip.startS) < 25 &&
      trip.dwellSec > 0 &&
      nextStopIdx < route.stops.length;

    return {
      id: trip.tripId,
      tripId: trip.tripId,
      routeId: route.id,
      kind: trip.kind,
      lineName: trip.lineName,
      trainNo: trip.trainNo,
      serviceLabel: trip.serviceLabel,
      direction: trip.direction,
      originName: trip.originName,
      destinationName: trip.destinationName,
      routeNote: trip.routeNote,
      color: trip.color,
      livery: trip.livery,
      carCount: trip.carCount,
      s: initialS,
      x: sample.x,
      y: sample.y,
      headingRad: sample.tangentRad,
      speedMps: isDwellingOrigin ? 0 : trip.cruiseSpeedMps * 0.85,
      state: isDwellingOrigin
        ? 'DWELLING'
        : trip.stopsAtXinzhuang
          ? 'CRUISING'
          : 'PASS_THROUGH',
      dwellRemainingSec: isDwellingOrigin ? Math.min(20, trip.dwellSec * 0.5) : 0,
      currentStationName: isDwellingOrigin ? (route.stops[nextStopIdx]?.name ?? null) : null,
      nextStationName:
        nextStopIdx < route.stops.length ? route.stops[nextStopIdx].name : null,
      stopsAtXinzhuang: trip.stopsAtXinzhuang,
      cruiseSpeedMps: trip.cruiseSpeedMps,
      dwellSec: trip.dwellSec,
      terminateAtXinzhuang: trip.terminateAtXinzhuang,
      nextStopIdx,
      completedStops: new Set(isDwellingOrigin ? [nextStopIdx] : []),
    };
  }

  rebuildForClock(simClockSec: number): void {
    this.trains = [];
    this.spawnedTripIds.clear();
    this.lastClockSec = simClockSec;

    for (const route of this.world.railRoutes) {
      const trips = this.tripsByRoute.get(route.id) ?? [];
      for (const trip of trips) {
        const elapsed = simClockSec - trip.entryClockSec;
        if (elapsed < 0 || elapsed > 540) continue;

        const avgSpeed = trip.cruiseSpeedMps * (trip.stopsAtXinzhuang ? 0.82 : 1.0);
        const estS = trip.startS + elapsed * avgSpeed;
        const xinzhuangStop = route.stops.find((st) => st.name === '莘庄');
        const maxS =
          trip.terminateAtXinzhuang && xinzhuangStop
            ? xinzhuangStop.s + 20
            : route.totalLength;
        if (estS >= maxS - 20) continue;

        this.spawnedTripIds.add(trip.tripId);
        this.trains.push(this.spawnTrain(route, trip, Math.max(trip.startS, estS)));
      }
    }
  }

  step(dtSec: number, simClockSec: number): void {
    if (Math.abs(simClockSec - this.lastClockSec) > 120) {
      this.rebuildForClock(simClockSec);
      return;
    }
    this.lastClockSec = simClockSec;

    // 1. Spawn newly departing trains in current clock window
    for (const route of this.world.railRoutes) {
      const trips = this.tripsByRoute.get(route.id) ?? [];
      for (const trip of trips) {
        if (this.spawnedTripIds.has(trip.tripId)) continue;
        if (simClockSec >= trip.entryClockSec && simClockSec <= trip.entryClockSec + 25) {
          this.spawnedTripIds.add(trip.tripId);
          this.trains.push(this.spawnTrain(route, trip, trip.startS));
        }
      }
    }

    if (dtSec <= 0) return;

    // 2. Step trains per track while keeping safe headway
    const trainsByRoute = new Map<string, InternalTrain[]>();
    for (const tr of this.trains) {
      const list = trainsByRoute.get(tr.routeId) ?? [];
      list.push(tr);
      trainsByRoute.set(tr.routeId, list);
    }

    const surviving: InternalTrain[] = [];
    for (const [routeId, list] of trainsByRoute.entries()) {
      const route = this.world.railRouteById.get(routeId);
      if (!route) continue;
      list.sort((a, b) => b.s - a.s);

      for (let i = 0; i < list.length; i += 1) {
        const tr = list[i];
        const leader = i > 0 ? list[i - 1] : null;
        const gapToLeader = leader ? leader.s - tr.s : Number.POSITIVE_INFINITY;

        if (tr.state === 'DWELLING') {
          tr.speedMps = 0;
          tr.dwellRemainingSec -= dtSec;
          if (tr.dwellRemainingSec <= 0) {
            if (tr.terminateAtXinzhuang && tr.currentStationName === '莘庄') {
              continue;
            }
            tr.dwellRemainingSec = 0;
            tr.currentStationName = null;
            tr.state = tr.stopsAtXinzhuang ? 'CRUISING' : 'PASS_THROUGH';
          } else {
            surviving.push(tr);
            continue;
          }
        }

        let targetSpeed = tr.cruiseSpeedMps;
        if (gapToLeader < SAFE_RAIL_HEADWAY_M) {
          targetSpeed = 0;
        } else if (gapToLeader < SAFE_RAIL_HEADWAY_M * 2 && leader) {
          targetSpeed = Math.min(targetSpeed, leader.speedMps);
        }

        // Approach scheduled station stop smoothly
        const upcomingIdx = route.stops.findIndex(
          (st, idx) =>
            tr.stopsAtXinzhuang &&
            !tr.completedStops.has(idx) &&
            st.s >= tr.s - 2,
        );
        if (upcomingIdx >= 0) {
          tr.nextStopIdx = upcomingIdx;
          const nextStop = route.stops[upcomingIdx];
          tr.nextStationName = nextStop.name;
          const distToStop = nextStop.s - tr.s;
          if (distToStop >= 0 && distToStop < 110) {
            targetSpeed = Math.min(targetSpeed, Math.max(2.8, distToStop * 0.22));
          }
        } else {
          tr.nextStationName = null;
        }

        if (tr.speedMps < targetSpeed) {
          tr.speedMps = Math.min(targetSpeed, tr.speedMps + RAIL_ACCEL_MPS2 * dtSec);
        } else {
          tr.speedMps = Math.max(targetSpeed, tr.speedMps - RAIL_DECEL_MPS2 * dtSec);
        }

        const prevS = tr.s;
        let nextS = prevS + tr.speedMps * dtSec;
        if (leader && nextS > leader.s - SAFE_RAIL_HEADWAY_M) {
          nextS = Math.max(prevS, leader.s - SAFE_RAIL_HEADWAY_M);
        }

        if (tr.stopsAtXinzhuang && upcomingIdx >= 0) {
          const nextStop = route.stops[upcomingIdx];
          if (prevS <= nextStop.s && nextS >= nextStop.s && tr.dwellSec > 0) {
            nextS = nextStop.s;
            tr.s = nextS;
            tr.speedMps = 0;
            tr.state = 'DWELLING';
            tr.dwellRemainingSec = tr.dwellSec;
            tr.currentStationName = nextStop.name;
            tr.completedStops.add(upcomingIdx);
            const sample = this.world.sampleRouteAt(route, tr.s);
            tr.x = sample.x;
            tr.y = sample.y;
            tr.headingRad = sample.tangentRad;
            surviving.push(tr);
            continue;
          }
        }

        tr.s = nextS;
        if (tr.s >= route.totalLength + Math.max(180, tr.carCount * 19)) {
          continue;
        }

        const sample = this.world.sampleRouteAt(route, tr.s);
        tr.x = sample.x;
        tr.y = sample.y;
        tr.headingRad = sample.tangentRad;
        surviving.push(tr);
      }
    }

    this.trains = surviving;
  }

  getActiveTrains(): TrainAgent[] {
    return this.trains;
  }

  getTrainById(id: string): TrainAgent | null {
    return this.trains.find((t) => t.id === id) ?? null;
  }

  getStationTimetable(stationName: string): StopTimetableSummary | null {
    const matchingRoutes: StopRouteTimetable[] = [];

    for (const route of this.world.railRoutes) {
      const isNat = route.kind === 'national-rail';
      if (isNat && stationName !== '莘庄') continue;

      const cfg = this.schedulesByKind.get(route.kind);
      if (!cfg) continue;

      const stop = route.stops.find((st) => st.name === stationName);
      if (!stop && !isNat) continue;

      const trips = (this.tripsByRoute.get(route.id) ?? []).filter(
        (t) => route.kind !== 'suburban-jinshan' || t.stopsAtXinzhuang,
      );
      if (trips.length === 0) continue;

      const xinzhuangStop = route.stops.find((st) => st.name === '莘庄');
      const offsetSec =
        !isNat && xinzhuangStop && stop && stop.name !== '莘庄'
          ? (stop.s - xinzhuangStop.s) / (cfg.cruiseSpeedMps * 0.85)
          : 0;

      const stopTimes = trips
        .map((t) => ({
          sec: Math.round(t.xinzhuangSec + offsetSec),
          trainNo: t.trainNo,
          from: t.originName,
          dest: t.destinationName,
        }))
        .sort((a, b) => a.sec - b.sec);

      const future = stopTimes.filter((item) => item.sec >= this.lastClockSec - 20);
      const next = future[0] ?? null;
      const nextArrivalMin = next
        ? Math.max(0, Math.round((next.sec - this.lastClockSec) / 60))
        : null;

      matchingRoutes.push({
        routeId: route.id,
        lineName: isNat ? '沪昆/沪苏湖国铁' : route.lineName,
        shortLabel: route.shortLabel,
        color: route.color,
        direction: route.direction,
        destinationName: isNat
          ? route.direction === 'south'
            ? '杭州/松江/沪昆方向(通过)'
            : '上海南站方向(通过)'
          : route.kind === 'suburban-jinshan'
            ? route.direction === 'south'
              ? '金山卫'
              : '莘庄 / 上海南'
            : route.destinationName,
        role: 'primary',
        scheduleSource: route.kind === 'suburban-jinshan' || isNat ? 'timetable' : 'headway',
        firstBus: cfg.firstTrain,
        lastBus: cfg.lastTrain,
        nextArrivalMin,
        nextBusLabel: next
          ? isNat && next.from
            ? `${next.trainNo} · ${next.from}→${next.dest}`
            : `${next.trainNo} · 往${next.dest}`
          : null,
        upcomingArrivals: future.slice(0, 5).map((item) => {
          const waitMin = Math.max(0, Math.round((item.sec - this.lastClockSec) / 60));
          return isNat
            ? `${formatClockHM(item.sec)} ${item.trainNo} (${waitMin}分)`
            : `${formatClockHM(item.sec)} (${waitMin}分)`;
        }),
        allDayTimes: stopTimes.map((item) => formatClockHM(item.sec)),
      });
    }

    if (matchingRoutes.length === 0) return null;

    return {
      stopName: stationName === '莘庄' ? '莘庄枢纽 (1/5号线 · 金山铁路)' : `${stationName}站`,
      clockLabel: formatClockHM(this.lastClockSec),
      routes: matchingRoutes,
    };
  }
}
