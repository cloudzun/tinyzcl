import type {
  BusAgent,
  ComfortLevel,
  CommuteOption,
  CommuteSummary,
  LiveBusArrival,
  RouteGeometry,
  SignalIntersection,
  SignalPhase,
  StopRouteTimetable,
  StopTimetableSummary,
  WeatherCondition,
  CorridorWorld,
} from '../types/bus';

const SECONDS_PER_DAY = 86_400;
const MINUTES_PER_DAY = 1440;
const SAFE_HEADWAY_METERS = 24;
const FOLLOW_CAUTION_METERS = 44;
const BASE_CRUISE_SPEED_MPS = 9.2;
const EXPRESS_CRUISE_SPEED_MPS = 10.5;
const NOMINAL_COMMERCIAL_SPEED_MPS = 5.6;
const EXPRESS_COMMERCIAL_SPEED_MPS = 6.8;
const ACCEL_MPS2 = 1.9;
const DECEL_MPS2 = 2.8;

const COMMUTE_LINE_NAMES = ['闵行21路', '闵行21路B线', '747路'] as const;
const BOARDING_STOP_NAME = '中春路申北路';
const ALIGHTING_STOP_NAME = '中春路联农路';
const BIKE_TOTAL_MIN = 14;
const WALK_TOTAL_MIN = 44;

function normalizeClockSec(sec: number): number {
  return ((sec % SECONDS_PER_DAY) + SECONDS_PER_DAY) % SECONDS_PER_DAY;
}

function parseHhMmToSec(hhmm: string): number {
  const [hStr, mStr] = hhmm.split(':');
  const h = Number.parseInt(hStr ?? '0', 10);
  const m = Number.parseInt(mStr ?? '0', 10);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return 0;
  return Math.max(0, Math.min(SECONDS_PER_DAY - 1, h * 3600 + m * 60));
}

function formatSecClock(sec: number): string {
  const s = Math.floor(normalizeClockSec(sec));
  const hh = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
}

function formatMinClock(minOfDay: number): string {
  const m = ((Math.round(minOfDay) % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  const hh = Math.floor(m / 60);
  const mm = m % 60;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

function hashString(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function getShanghaiClockSecNow(): number {
  const str = new Date().toLocaleTimeString('en-GB', {
    timeZone: 'Asia/Shanghai',
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const [h, m, s] = str.split(':').map((n) => Number.parseInt(n, 10));
  return normalizeClockSec((h || 0) * 3600 + (m || 0) * 60 + (s || 0));
}

function getWeatherSpeedFactor(weather: WeatherCondition): number {
  switch (weather) {
    case 'CLEAR':
    case 'CLOUDY':
      return 1.0;
    case 'MIST':
      return 0.9;
    case 'RAIN':
      return 0.82;
    case 'STORM':
      return 0.7;
  }
}

function isPeakClockSec(sec: number): boolean {
  const min = sec / 60;
  return (min >= 7 * 60 && min <= 9 * 60) || (min >= 16 * 60 + 30 && min <= 19 * 60);
}

function getCommercialSpeedMps(route: RouteGeometry): number {
  return route.id.startsWith('mh21b')
    ? EXPRESS_COMMERCIAL_SPEED_MPS
    : NOMINAL_COMMERCIAL_SPEED_MPS;
}

function getCruiseSpeedMps(route: RouteGeometry): number {
  return route.id.startsWith('mh21b') ? EXPRESS_CRUISE_SPEED_MPS : BASE_CRUISE_SPEED_MPS;
}

interface TelemetryOverride {
  lineName: string;
  direction: 'south' | 'north';
  targetStopName: string;
  arriveTimeMin: number | null;
  stopsAway: number | null;
  distanceMeters: number | null;
  licensePlate: string | null;
  comfort: ComfortLevel;
  barrierFree: boolean | null;
  scheduleMsg: string | null;
  source: 'live' | 'manual';
  updatedAt: string;
}

export class BusSimulation {
  readonly world: CorridorWorld;

  isLiveClock = true;
  speedMultiplier = 1;
  paused = false;
  simClockSec: number;
  targetBellMin = 7 * 60 + 35;

  private buses: BusAgent[] = [];
  private intersectionById = new Map<string, SignalIntersection>();
  private spawnedKeys = new Set<string>();
  private telemetryByLine = new Map<string, TelemetryOverride>();

  constructor(world: CorridorWorld) {
    this.world = world;
    for (const inter of world.intersections) {
      this.intersectionById.set(inter.id, inter);
    }
    this.simClockSec = getShanghaiClockSecNow();
    this.materializeAtClock();
  }

  setPaused(p: boolean): void {
    this.paused = Boolean(p);
  }

  setSpeedMultiplier(m: number): void {
    const next = Number.isFinite(m) ? Math.max(0.25, Math.min(60, m)) : 1;
    this.speedMultiplier = next;
    if (next !== 1) {
      this.isLiveClock = false;
    }
  }

  setLiveMode(): void {
    this.isLiveClock = true;
    this.speedMultiplier = 1;
    this.paused = false;
    this.simClockSec = getShanghaiClockSecNow();
    this.materializeAtClock();
  }

  jumpToClockMin(minOfDay: number): void {
    this.isLiveClock = false;
    this.simClockSec = normalizeClockSec(minOfDay * 60);
    this.telemetryByLine.clear();
    this.materializeAtClock();
  }

  setTargetBellMin(minOfDay: number): void {
    if (!Number.isFinite(minOfDay)) return;
    this.targetBellMin = ((Math.round(minOfDay) % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  }

  getSignalState(
    intersection: SignalIntersection,
    simSec: number = this.simClockSec,
  ): SignalPhase {
    const cycle = intersection.cycleSec > 0 ? intersection.cycleSec : 90;
    const phase = (((simSec - intersection.offsetSec) % cycle) + cycle) % cycle;
    if (phase < intersection.greenSec) return 'GREEN';
    if (phase < intersection.greenSec + intersection.amberSec) return 'AMBER';
    return 'RED';
  }

  getActiveBuses(): BusAgent[] {
    return this.buses;
  }

  getBusById(id: string): BusAgent | null {
    return this.buses.find((b) => b.id === id) ?? null;
  }

  getClockLabel(): string {
    return formatSecClock(this.simClockSec);
  }

  getClockHour(): number {
    return this.simClockSec / 3600;
  }

  getLiveTrackedCount(): number {
    let count = 0;
    for (const bus of this.buses) {
      if (bus.liveSource === 'live' || bus.liveSource === 'manual') {
        count += 1;
      }
    }
    return count;
  }

  private getDepartureSlots(
    route: RouteGeometry,
  ): Array<{ entrySec: number; terminusLabel: string }> {
    if (route.fixedDepartures.length > 0) {
      const offsetSec = route.corridorEntryOffsetMin * 60;
      const slots = route.fixedDepartures.map((hhmm) => ({
        entrySec: parseHhMmToSec(hhmm) + offsetSec,
        terminusLabel: hhmm,
      }));
      slots.sort((a, b) => a.entrySec - b.entrySec);
      return slots;
    }

    const firstSec = parseHhMmToSec(route.firstBus);
    const lastSec = parseHhMmToSec(route.lastBus);
    if (lastSec < firstSec) return [];

    const peakHeadwaySec = Math.max(120, route.peakHeadwayMin * 60);
    const offPeakHeadwaySec = Math.max(180, route.offPeakHeadwayMin * 60);
    const phaseSec = hashString(route.id) % Math.max(60, Math.floor(peakHeadwaySec * 0.65));

    const slots: Array<{ entrySec: number; terminusLabel: string }> = [];
    let t = firstSec + phaseSec;
    while (t <= lastSec) {
      slots.push({ entrySec: t, terminusLabel: formatMinClock(t / 60) });
      const stepSec = isPeakClockSec(t) ? peakHeadwaySec : offPeakHeadwaySec;
      t += stepSec;
    }
    return slots;
  }

  private findNextStopIndex(route: RouteGeometry, s: number): number {
    for (let i = 0; i < route.stops.length; i++) {
      if (route.stops[i].s > s + 2) {
        return i;
      }
    }
    return route.stops.length;
  }

  private computeBusEtaSchoolMin(route: RouteGeometry, s: number): number | null {
    if (route.direction !== 'south') return null;
    const alighting =
      route.stops.find((st) => st.name === ALIGHTING_STOP_NAME) ??
      route.stops.find((st) => st.name === '中春路颛兴路');
    if (!alighting || s > alighting.s + 15) return null;
    const dist = Math.max(0, alighting.s - s);
    const speed = getCommercialSpeedMps(route);
    return Math.max(0, Math.round((dist / speed / 60) * 10) / 10);
  }

  private createBusAgent(
    id: string,
    route: RouteGeometry,
    s: number,
    speedMps: number,
    liveSource: 'sim' | 'live' | 'manual' = 'sim',
  ): BusAgent {
    const clampedS = Math.max(0, Math.min(route.totalLength, s));
    const sample = this.world.sampleRouteAt(route, clampedS);
    const nextStopIndex = this.findNextStopIndex(route, clampedS);
    const nextStopName =
      nextStopIndex < route.stops.length ? route.stops[nextStopIndex].name : null;

    return {
      id,
      routeId: route.id,
      lineName: route.lineName,
      shortLabel: route.shortLabel,
      direction: route.direction,
      destinationName: route.destinationName,
      role: route.role,
      color: route.color,
      livery: route.livery,
      s: clampedS,
      x: sample.x,
      y: sample.y,
      headingRad: sample.tangentRad,
      speedMps,
      state: 'CRUISING',
      dwellRemainingSec: 0,
      dwellTotalSec: 0,
      currentStopName: null,
      nextStopName,
      nextStopIndex,
      etaSchoolMin: this.computeBusEtaSchoolMin(route, clampedS),
      liveSource,
      licensePlate: null,
      comfort: 0,
      barrierFree: null,
      liveUpdatedAt: null,
    };
  }

  private materializeAtClock(): void {
    const nextBuses: BusAgent[] = [];
    this.spawnedKeys.clear();

    for (const route of this.world.routes) {
      if (route.totalLength <= 0) continue;
      const commSpeed = getCommercialSpeedMps(route);
      const cruiseSpeed = getCruiseSpeedMps(route);
      const tripDurationSec = route.totalLength / commSpeed;
      const slots = this.getDepartureSlots(route);

      const routeBuses: BusAgent[] = [];
      for (let i = 0; i < slots.length; i++) {
        const slot = slots[i];
        const depSec = slot.entrySec;
        const elapsed = this.simClockSec - depSec;
        if (elapsed >= 0 && elapsed < tripDurationSec) {
          const s = elapsed * commSpeed;
          const slotKey = `${route.id}#${depSec}`;
          this.spawnedKeys.add(slotKey);
          const agent = this.createBusAgent(slotKey, route, s, cruiseSpeed * 0.85, 'sim');
          agent.terminusDeparture =
            route.scheduleSource === 'timetable' ? slot.terminusLabel : null;
          routeBuses.push(agent);
        }
      }

      // Enforce safe headway >= 24m across materialized buses
      routeBuses.sort((a, b) => b.s - a.s);
      for (let i = 1; i < routeBuses.length; i++) {
        const leader = routeBuses[i - 1];
        const follower = routeBuses[i];
        if (leader.s - follower.s < SAFE_HEADWAY_METERS) {
          follower.s = Math.max(0, leader.s - SAFE_HEADWAY_METERS);
          const sample = this.world.sampleRouteAt(route, follower.s);
          follower.x = sample.x;
          follower.y = sample.y;
          follower.headingRad = sample.tangentRad;
          follower.speedMps = 0;
          follower.state = 'QUEUED';
        }
      }

      nextBuses.push(...routeBuses);
    }

    this.buses = nextBuses;
  }

  private spawnDeparturesInWindow(prevSec: number, currSec: number): void {
    const wrapped = currSec < prevSec;
    for (const route of this.world.routes) {
      if (route.totalLength <= 0) continue;
      const slots = this.getDepartureSlots(route);
      const cruiseSpeed = getCruiseSpeedMps(route);
      const commSpeed = getCommercialSpeedMps(route);

      for (const slot of slots) {
        const depSec = slot.entrySec;
        const inWindow = wrapped
          ? depSec > prevSec || depSec <= currSec
          : depSec > prevSec && depSec <= currSec;
        if (!inWindow) continue;

        const slotKey = `${route.id}#${depSec}`;
        if (this.spawnedKeys.has(slotKey)) continue;

        const alreadyNearStart = this.buses.some(
          (b) => b.routeId === route.id && b.s < SAFE_HEADWAY_METERS,
        );
        if (alreadyNearStart) continue;

        this.spawnedKeys.add(slotKey);
        const elapsed = wrapped && currSec < depSec ? 0 : Math.max(0, currSec - depSec);
        const initialS = Math.min(route.totalLength * 0.1, elapsed * commSpeed);
        const agent = this.createBusAgent(slotKey, route, initialS, cruiseSpeed * 0.7, 'sim');
        agent.terminusDeparture =
          route.scheduleSource === 'timetable' ? slot.terminusLabel : null;
        this.buses.push(agent);
      }
    }
  }

  step(realDtSec: number, weatherCondition: WeatherCondition): void {
    if (this.paused) return;

    const clampedRealDt = Number.isFinite(realDtSec) ? Math.max(0, Math.min(0.25, realDtSec)) : 0;
    let simDt: number;

    if (this.isLiveClock) {
      const targetSec = getShanghaiClockSecNow();
      let drift = targetSec - this.simClockSec;
      if (drift < -SECONDS_PER_DAY / 2) drift += SECONDS_PER_DAY;
      if (drift > SECONDS_PER_DAY / 2) drift -= SECONDS_PER_DAY;

      if (Math.abs(drift) > 4) {
        this.simClockSec = targetSec;
        this.materializeAtClock();
        return;
      }
      simDt = Math.max(0, clampedRealDt + drift * 0.15);
    } else {
      simDt = clampedRealDt * this.speedMultiplier;
    }

    if (simDt <= 0) return;

    const maxSubStep = 0.25;
    const steps = Math.max(1, Math.ceil(simDt / maxSubStep));
    const subDt = simDt / steps;
    const weatherFactor = getWeatherSpeedFactor(weatherCondition);

    for (let k = 0; k < steps; k++) {
      const prevSec = this.simClockSec;
      this.simClockSec = normalizeClockSec(this.simClockSec + subDt);
      if (this.simClockSec < prevSec) {
        this.spawnedKeys.clear();
      }
      this.spawnDeparturesInWindow(prevSec, this.simClockSec);
      this.stepPhysics(subDt, weatherFactor);
    }
  }

  private stepPhysics(dt: number, weatherFactor: number): void {
    const byRoute = new Map<string, BusAgent[]>();
    for (const bus of this.buses) {
      let arr = byRoute.get(bus.routeId);
      if (!arr) {
        arr = [];
        byRoute.set(bus.routeId, arr);
      }
      arr.push(bus);
    }

    const surviving: BusAgent[] = [];

    for (const [routeId, routeBuses] of byRoute) {
      const route = this.world.routeById.get(routeId);
      if (!route) continue;

      routeBuses.sort((a, b) => b.s - a.s);
      const maxCruise = getCruiseSpeedMps(route) * weatherFactor;

      for (let i = 0; i < routeBuses.length; i++) {
        const bus = routeBuses[i];
        const leader = i > 0 ? routeBuses[i - 1] : null;
        const gapToLeader = leader ? leader.s - bus.s : Number.POSITIVE_INFINITY;

        // 1. Dwelling at stop
        if (bus.state === 'DWELLING') {
          bus.speedMps = 0;
          bus.dwellRemainingSec -= dt;
          if (bus.dwellRemainingSec <= 0) {
            bus.dwellRemainingSec = 0;
            bus.currentStopName = null;
            bus.nextStopIndex = this.findNextStopIndex(route, bus.s + 2);
            bus.nextStopName =
              bus.nextStopIndex < route.stops.length
                ? route.stops[bus.nextStopIndex].name
                : null;
            bus.state = 'CRUISING';
          } else {
            surviving.push(bus);
            continue;
          }
        }

        // 2. Enforce safe headway >= 24m behind leader
        if (gapToLeader < SAFE_HEADWAY_METERS) {
          bus.s = Math.max(0, (leader?.s ?? bus.s) - SAFE_HEADWAY_METERS);
          bus.speedMps = 0;
          bus.state = 'QUEUED';
          const sample = this.world.sampleRouteAt(route, bus.s);
          bus.x = sample.x;
          bus.y = sample.y;
          bus.headingRad = sample.tangentRad;
          bus.etaSchoolMin = this.computeBusEtaSchoolMin(route, bus.s);
          surviving.push(bus);
          continue;
        }

        // 3. Check traffic signal hold at approaching intersections
        let heldBySignal = false;
        for (const sigRef of route.signalIntersections) {
          const distToSig = sigRef.s - bus.s;
          if (distToSig >= -1 && distToSig <= 16) {
            const inter = this.intersectionById.get(sigRef.intersectionId);
            if (inter) {
              const phase = this.getSignalState(inter, this.simClockSec);
              if (phase === 'RED' || (phase === 'AMBER' && distToSig > 6)) {
                heldBySignal = true;
                break;
              }
            }
          }
        }

        if (heldBySignal) {
          bus.speedMps = Math.max(0, bus.speedMps - DECEL_MPS2 * 2 * dt);
          if (bus.speedMps < 0.25) bus.speedMps = 0;
          bus.state = 'SIGNAL_HOLD';
        } else {
          // Determine target speed considering following distance & approaching stop
          let targetSpeed = maxCruise;
          if (gapToLeader < FOLLOW_CAUTION_METERS && leader) {
            const ratio = Math.max(
              0,
              (gapToLeader - SAFE_HEADWAY_METERS) / (FOLLOW_CAUTION_METERS - SAFE_HEADWAY_METERS),
            );
            targetSpeed = Math.min(targetSpeed, leader.speedMps + ratio * maxCruise * 0.5);
          }

          if (bus.nextStopIndex < route.stops.length) {
            const nextStop = route.stops[bus.nextStopIndex];
            const distToStop = nextStop.s - bus.s;
            if (distToStop >= 0 && distToStop < 26) {
              targetSpeed = Math.min(targetSpeed, Math.max(2.6, distToStop * 0.35));
            }
          }

          if (bus.speedMps < targetSpeed) {
            bus.speedMps = Math.min(targetSpeed, bus.speedMps + ACCEL_MPS2 * dt);
          } else {
            bus.speedMps = Math.max(targetSpeed, bus.speedMps - DECEL_MPS2 * dt);
          }
          bus.state = gapToLeader < SAFE_HEADWAY_METERS + 4 && bus.speedMps < 0.5 ? 'QUEUED' : 'CRUISING';
        }

        const prevS = bus.s;
        let nextS = prevS + bus.speedMps * dt;
        if (leader && nextS > leader.s - SAFE_HEADWAY_METERS) {
          nextS = Math.max(prevS, leader.s - SAFE_HEADWAY_METERS);
          bus.speedMps = Math.min(bus.speedMps, leader.speedMps);
        }

        // 4. Check stop arrival for dwelling (14-20s)
        if (bus.state === 'CRUISING' && bus.nextStopIndex < route.stops.length) {
          const nextStop = route.stops[bus.nextStopIndex];
          if (prevS <= nextStop.s && nextS >= nextStop.s) {
            nextS = nextStop.s;
            bus.speedMps = 0;
            bus.state = 'DWELLING';
            bus.dwellTotalSec = 14 + (bus.nextStopIndex % 4) * 2;
            bus.dwellRemainingSec = bus.dwellTotalSec;
            bus.currentStopName = nextStop.name;
          }
        }

        bus.s = nextS;
        if (bus.s >= route.totalLength) {
          continue;
        }

        const sample = this.world.sampleRouteAt(route, bus.s);
        bus.x = sample.x;
        bus.y = sample.y;
        bus.headingRad = sample.tangentRad;
        bus.etaSchoolMin = this.computeBusEtaSchoolMin(route, bus.s);
        surviving.push(bus);
      }
    }

    this.buses = surviving;
  }

  applyLiveArrivals(arrivals: LiveBusArrival[]): void {
    if (!arrivals.length) return;

    for (const arrival of arrivals) {
      const route = this.world.routes.find(
        (r) => r.lineName === arrival.lineName && r.direction === arrival.direction,
      );
      if (!route) continue;

      const targetStopIdx = route.stops.findIndex((st) => st.name === arrival.targetStopName);
      const fallbackStopIdx = route.stops.findIndex((st) => st.name === BOARDING_STOP_NAME);
      const stopIdx = targetStopIdx >= 0 ? targetStopIdx : Math.max(0, fallbackStopIdx);
      const targetStop = route.stops[stopIdx];
      if (!targetStop) continue;

      let targetS: number | null = null;
      if (arrival.distanceMeters !== null && arrival.distanceMeters >= 0) {
        targetS = Math.max(0, targetStop.s - arrival.distanceMeters);
      } else if (arrival.stopsAway !== null && arrival.stopsAway >= 0) {
        const prevIdx = Math.max(0, stopIdx - arrival.stopsAway);
        targetS = route.stops[prevIdx]?.s ?? 0;
      } else if (arrival.arriveTimeMin !== null && arrival.arriveTimeMin >= 0) {
        targetS = Math.max(
          0,
          targetStop.s - arrival.arriveTimeMin * 60 * getCommercialSpeedMps(route),
        );
      }

      if (arrival.slot === 'current') {
        this.telemetryByLine.set(`${arrival.lineName}::${arrival.direction}`, {
          lineName: arrival.lineName,
          direction: arrival.direction,
          targetStopName: targetStop.name,
          arriveTimeMin: arrival.arriveTimeMin,
          stopsAway: arrival.stopsAway,
          distanceMeters: arrival.distanceMeters,
          licensePlate: arrival.licensePlate,
          comfort: arrival.comfort,
          barrierFree: arrival.barrierFree,
          scheduleMsg: arrival.scheduleMsg,
          source: arrival.source,
          updatedAt: arrival.updatedAt,
        });
      }

      if (targetS === null) continue;

      // Bind to an existing southbound/northbound bus on this route or spawn a live-calibrated one
      const candidates = this.buses
        .filter((b) => b.routeId === route.id && b.s <= targetStop.s + 20)
        .sort((a, b) => Math.abs(a.s - targetS) - Math.abs(b.s - targetS));

      const slotTag = `${route.id}:${arrival.slot}`;
      let bus =
        candidates.find((b) => b.id === slotTag) ??
        candidates.find((b) => b.liveSource === 'sim') ??
        candidates[0];

      if (!bus) {
        bus = this.createBusAgent(
          slotTag,
          route,
          targetS,
          getCruiseSpeedMps(route) * 0.85,
          arrival.source,
        );
        this.buses.push(bus);
      }

      bus.s = Math.max(0, Math.min(route.totalLength, targetS));
      const sample = this.world.sampleRouteAt(route, bus.s);
      bus.x = sample.x;
      bus.y = sample.y;
      bus.headingRad = sample.tangentRad;
      bus.state = 'CRUISING';
      bus.dwellRemainingSec = 0;
      bus.currentStopName = null;
      bus.nextStopIndex = this.findNextStopIndex(route, bus.s);
      bus.nextStopName =
        bus.nextStopIndex < route.stops.length ? route.stops[bus.nextStopIndex].name : null;
      bus.etaSchoolMin = this.computeBusEtaSchoolMin(route, bus.s);
      bus.liveSource = arrival.source;
      bus.licensePlate = arrival.licensePlate;
      bus.comfort = arrival.comfort;
      bus.barrierFree = arrival.barrierFree;
      bus.liveUpdatedAt = arrival.updatedAt;
    }

    // Re-enforce safe headway after live repositioning
    for (const route of this.world.routes) {
      const routeBuses = this.buses
        .filter((b) => b.routeId === route.id)
        .sort((a, b) => b.s - a.s);
      for (let i = 1; i < routeBuses.length; i++) {
        const leader = routeBuses[i - 1];
        const follower = routeBuses[i];
        if (leader.s - follower.s < SAFE_HEADWAY_METERS) {
          follower.s = Math.max(0, leader.s - SAFE_HEADWAY_METERS);
          const sample = this.world.sampleRouteAt(route, follower.s);
          follower.x = sample.x;
          follower.y = sample.y;
          follower.headingRad = sample.tangentRad;
          follower.speedMps = 0;
          follower.state = 'QUEUED';
        }
      }
    }
  }

  injectManualCalibration(
    lineName: string,
    stopsAway: number | null,
    etaMin: number | null,
  ): boolean {
    const cleanLine = lineName.trim();
    const route = this.world.routes.find(
      (r) => r.lineName === cleanLine && r.direction === 'south',
    );
    if (!route || route.stops.length === 0) return false;

    const validStops =
      stopsAway !== null && Number.isFinite(stopsAway) && stopsAway >= 0
        ? Math.round(stopsAway)
        : null;
    const validEta =
      etaMin !== null && Number.isFinite(etaMin) && etaMin >= 0 ? Math.round(etaMin) : null;

    if (validStops === null && validEta === null) return false;

    const targetStop =
      route.stops.find((st) => st.name === BOARDING_STOP_NAME) ??
      route.stops.find((st) => st.name === ALIGHTING_STOP_NAME) ??
      route.stops[Math.min(1, route.stops.length - 1)];

    const targetIdx = route.stops.indexOf(targetStop);
    let distanceMeters: number | null = null;
    if (validStops !== null) {
      const fromIdx = Math.max(0, targetIdx - validStops);
      const fromStop = route.stops[fromIdx];
      distanceMeters = fromStop
        ? Math.max(0, Math.round(targetStop.s - fromStop.s))
        : validStops * 550;
    } else if (validEta !== null) {
      distanceMeters = Math.round(validEta * 60 * getCommercialSpeedMps(route));
    }

    const arrival: LiveBusArrival = {
      lineName: route.lineName,
      direction: 'south',
      targetStopName: targetStop.name,
      slot: 'current',
      distanceMeters,
      arriveTimeMin:
        validEta ??
        (distanceMeters !== null
          ? Math.max(0, Math.round(distanceMeters / (getCommercialSpeedMps(route) * 60)))
          : null),
      stopsAway: validStops,
      comfort: 1,
      licensePlate: null,
      barrierFree: null,
      scheduleCode: null,
      scheduleMsg: '手动实况校准',
      countdown: null,
      source: 'manual',
      updatedAt: new Date().toISOString(),
    };

    this.applyLiveArrivals([arrival]);
    return true;
  }

  getCommuteSummary(): CommuteSummary {
    const walkStart = this.world.walkConnectors.find((w) => w.id === 'walk-home-shenbei');
    const walkEnd = this.world.walkConnectors.find((w) => w.id === 'walk-liannong-school');
    const walkStartMin = walkStart?.walkMinutes ?? 2;
    const walkEndMin = walkEnd?.walkMinutes ?? 7;

    const options: CommuteOption[] = [];

    for (const lineName of COMMUTE_LINE_NAMES) {
      const route = this.world.routes.find(
        (r) => r.lineName === lineName && r.direction === 'south',
      );
      if (!route) continue;

      const boardStop = route.stops.find((s) => s.name === BOARDING_STOP_NAME);
      const alightStop = route.stops.find((s) => s.name === ALIGHTING_STOP_NAME);
      const boardS = boardStop?.s ?? 1540;
      const alightS = alightStop?.s ?? 5470;
      const commSpeed = getCommercialSpeedMps(route);
      const rideMin = Math.max(1, Math.round((alightS - boardS) / (commSpeed * 60)));

      const telemetry = this.telemetryByLine.get(`${lineName}::south`);

      let source: 'sim' | 'live' | 'manual' = 'sim';
      let waitMin: number | null = null;
      let stopsAway: number | null = null;
      let distanceMeters: number | null = null;
      let licensePlate: string | null = null;
      let comfort: ComfortLevel = 0;
      let barrierFree: boolean | null = null;
      let scheduleMsg: string | null = null;

      if (telemetry && telemetry.arriveTimeMin !== null) {
        source = telemetry.source;
        waitMin = telemetry.arriveTimeMin;
        stopsAway = telemetry.stopsAway;
        distanceMeters = telemetry.distanceMeters;
        licensePlate = telemetry.licensePlate;
        comfort = telemetry.comfort;
        barrierFree = telemetry.barrierFree;
        scheduleMsg = telemetry.scheduleMsg;
      } else {
        // Estimate from closest approaching southbound bus on this route
        const approaching = this.buses
          .filter((b) => b.routeId === route.id && b.s <= boardS + 15)
          .sort((a, b) => b.s - a.s)[0];

        if (approaching) {
          const dist = Math.max(0, boardS - approaching.s);
          distanceMeters = Math.round(dist);
          waitMin = Math.max(0, Math.round(dist / (commSpeed * 60)));
          const boardIdx = route.stops.findIndex((s) => s.name === BOARDING_STOP_NAME);
          const nextIdx = Math.min(boardIdx, approaching.nextStopIndex);
          stopsAway = boardIdx >= 0 ? Math.max(0, boardIdx - nextIdx) : null;
          source = approaching.liveSource;
          licensePlate = approaching.licensePlate;
          comfort = approaching.comfort;
          barrierFree = approaching.barrierFree;
          if (approaching.terminusDeparture) {
            scheduleMsg = `始发 ${approaching.terminusDeparture} 班`;
          }
        } else {
          const slots = this.getDepartureSlots(route);
          const nextSlot = slots.find((sl) => sl.entrySec > this.simClockSec);

          if (nextSlot) {
            const gapSec = nextSlot.entrySec - this.simClockSec;
            if (gapSec <= 60 * 60) {
              const waitSec = gapSec + boardS / commSpeed;
              waitMin = Math.max(1, Math.round(waitSec / 60));
              distanceMeters = Math.round(boardS);
              scheduleMsg = `始发 ${nextSlot.terminusLabel} 班（待进走廊）`;
            } else {
              waitMin = null;
              scheduleMsg = `平峰停运 · 下班 ${nextSlot.terminusLabel} 始发`;
            }
          } else {
            waitMin = null;
            scheduleMsg = '今日已停运';
          }
        }
      }

      const totalMin = waitMin !== null ? walkStartMin + waitMin + rideMin + walkEndMin : null;
      const etaSchoolClock =
        totalMin !== null ? formatMinClock(this.simClockSec / 60 + totalMin) : null;
      const beatsBell =
        totalMin !== null ? this.simClockSec / 60 + totalMin <= this.targetBellMin : null;

      options.push({
        lineName: route.lineName,
        shortLabel: route.shortLabel,
        color: route.color,
        l2Supported: route.l2Supported,
        scheduleSource: route.scheduleSource,
        source,
        boardingStopName: BOARDING_STOP_NAME,
        alightingStopName: ALIGHTING_STOP_NAME,
        walkStartMin,
        waitMin,
        rideMin,
        walkEndMin,
        totalMin,
        etaSchoolClock,
        beatsBell,
        stopsAway,
        distanceMeters,
        licensePlate,
        comfort,
        barrierFree,
        scheduleMsg,
        note: route.note,
        isRecommended: false,
      });
    }

    // Mark the fastest available bus option as recommended
    let bestOption: CommuteOption | null = null;
    for (const opt of options) {
      if (opt.totalMin === null) continue;
      if (!bestOption || opt.totalMin < (bestOption.totalMin ?? Number.POSITIVE_INFINITY)) {
        bestOption = opt;
      }
    }
    if (bestOption) {
      bestOption.isRecommended = true;
    }

    return {
      clockSec: Math.floor(this.simClockSec),
      clockLabel: this.getClockLabel(),
      targetBellClock: formatMinClock(this.targetBellMin),
      options,
      bikeTotalMin: BIKE_TOTAL_MIN,
      walkTotalMin: WALK_TOTAL_MIN,
    };
  }

  getStopTimetable(stopName: string): StopTimetableSummary | null {
    const entries: StopRouteTimetable[] = [];

    for (const route of this.world.routes) {
      const stop = route.stops.find((s) => s.name === stopName);
      if (!stop) continue;

      const commSpeed = getCommercialSpeedMps(route);
      const travelFromEntrySec = stop.s / commSpeed;
      const slots = this.getDepartureSlots(route);

      const arrivalRecords = slots.map((sl) => ({
        arrSec: sl.entrySec + travelFromEntrySec,
        hhmm: formatMinClock((sl.entrySec + travelFromEntrySec) / 60),
        terminusLabel: sl.terminusLabel,
      }));

      const allDayTimes: string[] = [];
      for (const rec of arrivalRecords) {
        if (allDayTimes[allDayTimes.length - 1] !== rec.hhmm) {
          allDayTimes.push(rec.hhmm);
        }
      }

      const upcomingArrivals = arrivalRecords
        .filter((rec) => rec.arrSec >= this.simClockSec - 30)
        .slice(0, 6)
        .map((rec) => rec.hhmm);

      const approaching = this.buses
        .filter((b) => b.routeId === route.id && b.s <= stop.s + 15)
        .sort((a, b) => b.s - a.s)[0];

      let nextArrivalMin: number | null = null;
      let nextBusLabel: string | null = null;

      if (approaching) {
        const dist = Math.max(0, stop.s - approaching.s);
        nextArrivalMin = Math.max(0, Math.round(dist / (commSpeed * 60)));
        const stopIdx = route.stops.findIndex((s) => s.name === stopName);
        const nextIdx = Math.min(stopIdx, approaching.nextStopIndex);
        const stopsAway = stopIdx >= 0 ? Math.max(0, stopIdx - nextIdx) : 0;
        const termStr = approaching.terminusDeparture
          ? `始发 ${approaching.terminusDeparture} 班`
          : '在途运行';
        nextBusLabel = `${stopsAway}站 · ${termStr}`;
      } else {
        const nextSched = arrivalRecords.find((rec) => rec.arrSec > this.simClockSec);
        if (nextSched) {
          const gapSec = nextSched.arrSec - this.simClockSec;
          if (gapSec <= 60 * 60) {
            nextArrivalMin = Math.max(1, Math.round(gapSec / 60));
            nextBusLabel = `预计 ${nextSched.hhmm} 到站（始发 ${nextSched.terminusLabel}）`;
          } else {
            nextArrivalMin = null;
            nextBusLabel = `平峰停运 · 下班 ${nextSched.hhmm} 到站`;
          }
        } else {
          nextArrivalMin = null;
          nextBusLabel = '今日已停运';
        }
      }

      entries.push({
        routeId: route.id,
        lineName: route.lineName,
        shortLabel: route.shortLabel,
        color: route.color,
        direction: route.direction,
        destinationName: route.destinationName,
        role: route.role,
        scheduleSource: route.scheduleSource,
        firstBus: route.firstBus,
        lastBus: route.lastBus,
        nextArrivalMin,
        nextBusLabel,
        upcomingArrivals,
        allDayTimes,
      });
    }

    if (entries.length === 0) return null;

    entries.sort((a, b) => {
      if (a.role !== b.role) return a.role === 'primary' ? -1 : 1;
      if (a.nextArrivalMin !== null && b.nextArrivalMin === null) return -1;
      if (a.nextArrivalMin === null && b.nextArrivalMin !== null) return 1;
      if (a.lineName === b.lineName) return a.direction === 'south' ? -1 : 1;
      return (a.nextArrivalMin ?? 999) - (b.nextArrivalMin ?? 999);
    });

    return {
      stopName,
      clockLabel: this.getClockLabel(),
      routes: entries,
    };
  }
}
