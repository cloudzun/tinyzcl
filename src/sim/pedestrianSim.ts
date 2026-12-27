import type {
  BusAgent,
  CorridorWorld,
  PedestrianAgent,
  RouteDirection,
  SignalIntersection,
  SignalPhase,
  WorldPoint,
} from '../types/bus';

const STUDENT_SHIRTS = ['#38bdf8', '#60a5fa', '#f8fafc', '#2dd4bf', '#a78bfa'];
const RESIDENT_SHIRTS = ['#f97316', '#e2e8f0', '#fb7185', '#facc15', '#cbd5e1'];
const BACKPACK_COLORS = ['#1d4ed8', '#ea580c', '#0f766e', '#dc2626', '#7c3aed'];

const MAX_ACTIVE_PEDESTRIANS = 28;
const MAX_WAITING_PER_STOP = 6;

interface CrosswalkGate {
  stopDist: number;
  signalId: string;
  crossAxis: 'ew' | 'ns';
}

interface InternalPedestrian extends PedestrianAgent {
  path: WorldPoint[];
  pathTotal: number;
  dist: number;
  speedMps: number;
  lateralOffset: number;
  targetBusId: string | null;
  targetX: number;
  targetY: number;
  crosswalkGate: CrosswalkGate | null;
}

function distAtVertex(pts: WorldPoint[], vertexIdx: number): number {
  let len = 0;
  const limit = Math.min(vertexIdx, pts.length - 1);
  for (let i = 1; i <= limit; i += 1) {
    len += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  }
  return len;
}

function polylineLength(pts: WorldPoint[]): number {
  let len = 0;
  for (let i = 1; i < pts.length; i += 1) {
    len += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  }
  return len;
}

function samplePolyline(
  pts: WorldPoint[],
  dist: number,
  lateralOffset: number,
): { x: number; y: number; headingRad: number } {
  if (pts.length === 0) return { x: 0, y: 0, headingRad: 0 };
  if (pts.length === 1) return { x: pts[0].x, y: pts[0].y, headingRad: 0 };

  let remaining = Math.max(0, dist);
  for (let i = 0; i < pts.length - 1; i += 1) {
    const a = pts[i];
    const b = pts[i + 1];
    const segLen = Math.hypot(b.x - a.x, b.y - a.y);
    if (remaining <= segLen || i === pts.length - 2) {
      const t = segLen > 1e-4 ? Math.min(1, remaining / segLen) : 0;
      const headingRad = Math.atan2(b.y - a.y, b.x - a.x);
      const nx = Math.sin(headingRad);
      const ny = -Math.cos(headingRad);
      return {
        x: a.x + (b.x - a.x) * t + nx * lateralOffset,
        y: a.y + (b.y - a.y) * t + ny * lateralOffset,
        headingRad,
      };
    }
    remaining -= segLen;
  }

  const last = pts[pts.length - 1];
  const prev = pts[pts.length - 2];
  return {
    x: last.x,
    y: last.y,
    headingRad: Math.atan2(last.y - prev.y, last.x - prev.x),
  };
}

type CommutePhase = 'MORNING' | 'EVENING' | 'OFF';

const MORNING_START_H = 6 + 40 / 60;  // 06:40
const MORNING_END_H = 7 + 40 / 60;    // 07:40
const EVENING_START_H = 16 + 30 / 60; // 16:30
const EVENING_END_H = 18 + 25 / 60;   // 18:25

export class PedestrianSim {
  private readonly homeToShenbeiSouth: WorldPoint[] = [];
  private readonly shenbeiNorthToHome: WorldPoint[] = [];
  private readonly liannongSouthToSchool: WorldPoint[] = [];
  private readonly zhuanxingSouthToSchool: WorldPoint[] = [];
  private readonly schoolToLiannongNorth: WorldPoint[] = [];
  private readonly intersectionsById: Map<string, SignalIntersection>;
  private readonly gateByPath = new WeakMap<WorldPoint[], CrosswalkGate>();

  private pedestrians: InternalPedestrian[] = [];
  private visitedStopKeys = new Set<string>();
  private nextId = 1;
  private spawnAccumSec = 0;

  constructor(world: CorridorWorld) {
    this.intersectionsById = new Map(world.intersections.map((ix) => [ix.id, ix]));

    const cHomeShenbei = world.walkConnectors.find((w) => w.id === 'walk-home-shenbei');
    const cShenbeiHome = world.walkConnectors.find((w) => w.id === 'walk-shenbei-home');
    const cLiannongSchool = world.walkConnectors.find((w) => w.id === 'walk-liannong-school');
    const cZhuanxingSchool = world.walkConnectors.find((w) => w.id === 'walk-zhuanxing-school');
    const cSchoolLiannongNorth = world.walkConnectors.find(
      (w) => w.id === 'walk-school-liannong-north',
    );

    if (cHomeShenbei) {
      this.homeToShenbeiSouth = cHomeShenbei.points;
      if (this.homeToShenbeiSouth.length > 4) {
        this.gateByPath.set(this.homeToShenbeiSouth, {
          stopDist: distAtVertex(this.homeToShenbeiSouth, 3),
          signalId: 'sig-shenbei',
          crossAxis: 'ew',
        });
      }
    }
    if (cShenbeiHome) {
      this.shenbeiNorthToHome = cShenbeiHome.points;
    }
    if (cLiannongSchool) {
      this.liannongSouthToSchool = cLiannongSchool.points;
      if (this.liannongSouthToSchool.length > 3) {
        this.gateByPath.set(this.liannongSouthToSchool, {
          stopDist: distAtVertex(this.liannongSouthToSchool, 2),
          signalId: 'sig-liannong',
          crossAxis: 'ew',
        });
      }
    }
    if (cZhuanxingSchool) {
      this.zhuanxingSouthToSchool = cZhuanxingSchool.points;
      if (this.zhuanxingSouthToSchool.length > 2) {
        this.gateByPath.set(this.zhuanxingSouthToSchool, {
          stopDist: distAtVertex(this.zhuanxingSouthToSchool, 1),
          signalId: 'sig-zhuanxing',
          crossAxis: 'ew',
        });
      }
    }
    if (cSchoolLiannongNorth) {
      this.schoolToLiannongNorth = cSchoolLiannongNorth.points;
      if (this.schoolToLiannongNorth.length > 4) {
        this.gateByPath.set(this.schoolToLiannongNorth, {
          stopDist: distAtVertex(this.schoolToLiannongNorth, 3),
          signalId: 'sig-liannong',
          crossAxis: 'ns',
        });
      }
    }
  }

  private createPedestrian(
    role: 'student' | 'resident',
    state: PedestrianAgent['state'],
    path: WorldPoint[],
    initialDist: number,
    stopName: string,
    direction: RouteDirection,
  ): InternalPedestrian | null {
    if (path.length < 2) return null;
    const idNum = this.nextId++;
    const pathTotal = polylineLength(path);
    const dist = Math.max(0, Math.min(pathTotal, initialDist));
    const lateralOffset = ((idNum % 5) - 2) * 0.85;
    const sampled = samplePolyline(path, dist, lateralOffset);

    const shirtColor =
      role === 'student'
        ? STUDENT_SHIRTS[idNum % STUDENT_SHIRTS.length]
        : RESIDENT_SHIRTS[idNum % RESIDENT_SHIRTS.length];
    const backpackColor =
      role === 'student' ? BACKPACK_COLORS[idNum % BACKPACK_COLORS.length] : null;

    return {
      id: `ped-${idNum}`,
      role,
      x: sampled.x,
      y: sampled.y,
      headingRad: sampled.headingRad,
      phase: (idNum * 1.37) % (Math.PI * 2),
      state,
      shirtColor,
      backpackColor,
      stopName,
      direction,
      isWalking: state !== 'WAITING',
      path,
      pathTotal,
      dist,
      speedMps: 1.5 + (idNum % 4) * 0.14,
      lateralOffset,
      targetBusId: null,
      targetX: sampled.x,
      targetY: sampled.y,
      crosswalkGate: this.gateByPath.get(path) ?? null,
    };
  }

  private getCommutePhase(clockHour: number): CommutePhase {
    if (clockHour >= MORNING_START_H && clockHour <= MORNING_END_H) {
      return 'MORNING';
    }
    if (clockHour >= EVENING_START_H && clockHour <= EVENING_END_H) {
      return 'EVENING';
    }
    return 'OFF';
  }

  resetForClock(clockHour: number): void {
    this.pedestrians = [];
    this.visitedStopKeys.clear();
    this.spawnAccumSec = 0;

    const phase = this.getCommutePhase(clockHour);
    if (phase === 'OFF') {
      // Strictly 0 students outside 06:40–07:40 & 16:30–18:25
      return;
    }

    if (phase === 'MORNING') {
      // Morning school commute (06:40–07:40: 南门 → 申北路 → 中春路申北路南行站，以及南行联农路站 → 校门)
      const homePath = this.homeToShenbeiSouth;
      const homeLen = polylineLength(homePath);
      if (homeLen > 20) {
        for (const ratio of [0.18, 0.45, 0.72]) {
          const p = this.createPedestrian(
            'student',
            'WALKING_TO_STOP',
            homePath,
            homeLen * ratio,
            '中春路申北路',
            'south',
          );
          if (p) this.pedestrians.push(p);
        }
        // Waiting queue at 中春路申北路 (south)
        for (let i = 0; i < 4; i += 1) {
          const p = this.createPedestrian(
            'student',
            'WAITING',
            homePath,
            Math.max(0, homeLen - 4 - i * 3.5),
            '中春路申北路',
            'south',
          );
          if (p) {
            p.x += ((i % 2) - 0.5) * 2.4;
            this.pedestrians.push(p);
          }
        }
      }

      const schoolInPath = this.liannongSouthToSchool;
      const schoolInLen = polylineLength(schoolInPath);
      if (schoolInLen > 20) {
        for (const ratio of [0.16, 0.42, 0.72, 0.88]) {
          const p = this.createPedestrian(
            'student',
            'ALIGHTING_WALK',
            schoolInPath,
            schoolInLen * ratio,
            '中春路联农路',
            'south',
          );
          if (p) this.pedestrians.push(p);
        }
      }
      return;
    }

    // EVENING dismissal commute (16:30–18:25: 校门 → 联农路 → 北行站，以及北行申北路站 → 西门进小区)
    const schoolOutPath = this.schoolToLiannongNorth;
    const schoolOutLen = polylineLength(schoolOutPath);
    if (schoolOutLen > 20) {
      for (const ratio of [0.15, 0.42, 0.72]) {
        const p = this.createPedestrian(
          'student',
          'WALKING_TO_STOP',
          schoolOutPath,
          schoolOutLen * ratio,
          '中春路联农路',
          'north',
        );
        if (p) this.pedestrians.push(p);
      }

      for (let i = 0; i < 4; i += 1) {
        const p = this.createPedestrian(
          'student',
          'WAITING',
          schoolOutPath,
          Math.max(0, schoolOutLen - 4 - i * 3.2),
          '中春路联农路',
          'north',
        );
        if (p) this.pedestrians.push(p);
      }
    }

    const homeReturnPath = this.shenbeiNorthToHome;
    const homeReturnLen = polylineLength(homeReturnPath);
    if (homeReturnLen > 20) {
      for (const ratio of [0.22, 0.55, 0.82]) {
        const p = this.createPedestrian(
          'student',
          'ALIGHTING_WALK',
          homeReturnPath,
          homeReturnLen * ratio,
          '中春路申北路',
          'north',
        );
        if (p) this.pedestrians.push(p);
      }
    }
  }

  private countWaitingAt(stopName: string, direction: RouteDirection): number {
    let count = 0;
    for (const p of this.pedestrians) {
      if (p.state === 'WAITING' && p.stopName === stopName && p.direction === direction) {
        count += 1;
      }
    }
    return count;
  }

  private handleBusInteractions(buses: BusAgent[], phase: CommutePhase): void {
    const activeDwellingKeys = new Set<string>();
    const busById = new Map<string, BusAgent>();

    for (const bus of buses) {
      busById.set(bus.id, bus);
      if (phase === 'OFF') continue;
      if (bus.state !== 'DWELLING' || !bus.currentStopName) continue;

      const key = `${bus.id}@${bus.currentStopName}`;
      activeDwellingKeys.add(key);

      if (this.visitedStopKeys.has(key)) continue;
      this.visitedStopKeys.add(key);

      const stop = bus.currentStopName;

      // 1. Boarding aligned with 21B commute direction:
      //    MORNING -> southbound at 中春路申北路; EVENING -> northbound at 中春路联农路
      const canBoardMorning =
        phase === 'MORNING' && stop === '中春路申北路' && bus.direction === 'south';
      const canBoardEvening =
        phase === 'EVENING' && stop === '中春路联农路' && bus.direction === 'north';

      if (canBoardMorning || canBoardEvening) {
        let pulled = 0;
        for (const p of this.pedestrians) {
          if (
            p.state === 'WAITING' &&
            p.stopName === stop &&
            p.direction === bus.direction
          ) {
            p.state = 'BOARDING';
            p.isWalking = true;
            p.targetBusId = bus.id;
            p.targetX = bus.x;
            p.targetY = bus.y;
            pulled += 1;
            if (pulled >= 3) break;
          }
        }
      }

      // 2. Alighting near school (MORNING only: southbound at 中春路联农路 or 中春路颛兴路)
      if (
        phase === 'MORNING' &&
        bus.direction === 'south' &&
        (stop === '中春路联农路' || stop === '中春路颛兴路') &&
        this.pedestrians.length < MAX_ACTIVE_PEDESTRIANS
      ) {
        const path =
          stop === '中春路颛兴路' && this.zhuanxingSouthToSchool.length >= 2
            ? this.zhuanxingSouthToSchool
            : this.liannongSouthToSchool;
        const count = bus.role === 'primary' ? 2 : 1;
        for (let i = 0; i < count; i += 1) {
          const p = this.createPedestrian(
            'student',
            'ALIGHTING_WALK',
            path,
            i * 4,
            stop,
            'south',
          );
          if (p) {
            this.pedestrians.push(p);
          }
        }
      }

      // 3. Alighting near home (EVENING only: northbound at 中春路申北路)
      if (
        phase === 'EVENING' &&
        bus.direction === 'north' &&
        stop === '中春路申北路' &&
        this.pedestrians.length < MAX_ACTIVE_PEDESTRIANS
      ) {
        const count = bus.role === 'primary' ? 2 : 1;
        for (let i = 0; i < count; i += 1) {
          const p = this.createPedestrian(
            'student',
            'ALIGHTING_WALK',
            this.shenbeiNorthToHome,
            i * 4,
            stop,
            'north',
          );
          if (p) {
            this.pedestrians.push(p);
          }
        }
      }
    }

    // Prune departed bus visits so subsequent trips can trigger cleanly
    for (const k of this.visitedStopKeys) {
      if (!activeDwellingKeys.has(k)) {
        this.visitedStopKeys.delete(k);
      }
    }

    // Update boarding targets to track bus position
    for (const p of this.pedestrians) {
      if (p.state === 'BOARDING' && p.targetBusId) {
        const bus = busById.get(p.targetBusId);
        if (bus) {
          p.targetX = bus.x;
          p.targetY = bus.y;
        }
      }
    }
  }

  step(
    dtSec: number,
    clockHour: number,
    buses: BusAgent[],
    getSignalState?: (ix: SignalIntersection) => SignalPhase,
  ): void {
    const clampedDt = Math.min(0.15, Math.max(0.001, dtSec));
    const phase = this.getCommutePhase(clockHour);

    if (phase === 'OFF') {
      this.pedestrians = [];
      this.visitedStopKeys.clear();
      this.spawnAccumSec = 0;
      return;
    }

    this.handleBusInteractions(buses, phase);

    // Periodic student spawning only during 06:40–07:40 & 16:30–18:25
    this.spawnAccumSec += clampedDt;
    if (this.spawnAccumSec >= 4.2 && this.pedestrians.length < MAX_ACTIVE_PEDESTRIANS) {
      this.spawnAccumSec = 0;

      if (
        phase === 'MORNING' &&
        this.homeToShenbeiSouth.length >= 2 &&
        this.countWaitingAt('中春路申北路', 'south') < MAX_WAITING_PER_STOP
      ) {
        const p = this.createPedestrian(
          'student',
          'WALKING_TO_STOP',
          this.homeToShenbeiSouth,
          0,
          '中春路申北路',
          'south',
        );
        if (p) this.pedestrians.push(p);
      }

      if (
        phase === 'EVENING' &&
        this.schoolToLiannongNorth.length >= 2 &&
        this.countWaitingAt('中春路联农路', 'north') < MAX_WAITING_PER_STOP
      ) {
        const p = this.createPedestrian(
          'student',
          'WALKING_TO_STOP',
          this.schoolToLiannongNorth,
          0,
          '中春路联农路',
          'north',
        );
        if (p) this.pedestrians.push(p);
      }
    }

    const surviving: InternalPedestrian[] = [];

    for (const p of this.pedestrians) {
      if (p.state === 'WAITING') {
        p.isWalking = false;
        surviving.push(p);
        continue;
      }

      if (p.state === 'BOARDING') {
        const dx = p.targetX - p.x;
        const dy = p.targetY - p.y;
        const dist = Math.hypot(dx, dy);
        if (dist <= 3.5) {
          // Boarded!
          continue;
        }
        const stepDist = Math.min(dist, p.speedMps * 1.45 * clampedDt);
        p.headingRad = Math.atan2(dy, dx);
        p.x += (dx / dist) * stepDist;
        p.y += (dy / dist) * stepDist;
        p.phase = (p.phase + clampedDt * 12) % (Math.PI * 2);
        p.isWalking = true;
        surviving.push(p);
        continue;
      }

      // WALKING_TO_STOP or ALIGHTING_WALK along polyline
      if (p.crosswalkGate && getSignalState) {
        const gate = p.crosswalkGate;
        if (p.dist >= gate.stopDist - 4.5 && p.dist <= gate.stopDist + 0.5) {
          const ix = this.intersectionsById.get(gate.signalId);
          if (ix) {
            const sigPhase = getSignalState(ix);
            const mustWait =
              gate.crossAxis === 'ew'
                ? sigPhase === 'GREEN' || sigPhase === 'AMBER'
                : sigPhase === 'RED' || sigPhase === 'AMBER';
            if (mustWait) {
              p.dist = Math.min(p.dist, gate.stopDist - 0.5);
              p.isWalking = false;
              const waitingSample = samplePolyline(p.path, p.dist, p.lateralOffset);
              p.x = waitingSample.x;
              p.y = waitingSample.y;
              p.headingRad = waitingSample.headingRad;
              surviving.push(p);
              continue;
            }
          }
        }
      }

      p.dist += p.speedMps * clampedDt;
      p.phase = (p.phase + clampedDt * 9.5) % (Math.PI * 2);
      p.isWalking = true;

      if (p.dist >= p.pathTotal - 2) {
        if (p.state === 'WALKING_TO_STOP') {
          if (this.countWaitingAt(p.stopName, p.direction) >= MAX_WAITING_PER_STOP) {
            // Stop queue already full -> despawn gracefully
            continue;
          }
          p.dist = p.pathTotal - 2;
          p.state = 'WAITING';
          p.isWalking = false;
          const sampled = samplePolyline(p.path, p.dist, p.lateralOffset);
          p.x = sampled.x;
          p.y = sampled.y;
          p.headingRad = sampled.headingRad;
          surviving.push(p);
          continue;
        } else {
          // Reached school gate or home compound entrance
          continue;
        }
      }

      const sampled = samplePolyline(p.path, p.dist, p.lateralOffset);
      p.x = sampled.x;
      p.y = sampled.y;
      p.headingRad = sampled.headingRad;
      surviving.push(p);
    }

    this.pedestrians = surviving;
  }

  getActivePedestrians(): PedestrianAgent[] {
    return this.pedestrians;
  }
}
