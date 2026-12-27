import type {
  AmbientVehicle,
  CorridorWorld,
  RouteGeometry,
  SignalIntersection,
  SignalPhase,
  WeatherCondition,
} from '../types/bus';

const TRAFFIC_ROUTE_IDS = [
  'mh21-south',
  'mh21-north',
  '747-south',
  '747-north',
  '708-south',
  '708-north',
  'mh9-south',
  'mh9-north',
  'mh2-south',
  'mh2-north',
  'mh17-south',
  'mh17-north',
] as const;

const SEDAN_COLORS = ['#e2e8f0', '#94a3b8', '#475569', '#1e293b', '#334155', '#cbd5e1', '#64748b'];
const TAXI_COLORS = ['#facc15', '#38bdf8', '#34d399']; // Classic Shanghai taxi liveries
const SUV_COLORS = ['#0f172a', '#64748b', '#94a3b8', '#475569'];

const POOL_SIZE = 62;

function pseudoRand(seed: number): number {
  const x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
}

function getWeatherFactor(weather: WeatherCondition): number {
  switch (weather) {
    case 'CLEAR':
    case 'CLOUDY':
      return 1.0;
    case 'MIST':
      return 0.9;
    case 'RAIN':
      return 0.82;
    case 'STORM':
      return 0.72;
  }
}

function getTargetVehicleCount(clockHour: number): number {
  if ((clockHour >= 6.75 && clockHour <= 9.25) || (clockHour >= 16.5 && clockHour <= 19.25)) {
    return POOL_SIZE; // Rush hour ~62 cars
  }
  if (clockHour >= 6 && clockHour <= 22) {
    return 38; // Daytime off-peak
  }
  return 14; // Late night
}

export class AmbientTrafficSim {
  private readonly world: CorridorWorld;
  private readonly intersectionById = new Map<string, SignalIntersection>();
  private readonly pool: AmbientVehicle[] = [];
  private activeCount = 38;

  constructor(world: CorridorWorld) {
    this.world = world;
    for (const inter of world.intersections) {
      this.intersectionById.set(inter.id, inter);
    }
    this.initPool();
  }

  private initPool(): void {
    const routes = TRAFFIC_ROUTE_IDS
      .map((id) => this.world.routeById.get(id))
      .filter((r): r is RouteGeometry => Boolean(r && r.totalLength > 300));

    if (routes.length === 0) return;

    for (let i = 0; i < POOL_SIZE; i += 1) {
      const route = routes[i % routes.length];
      const r1 = pseudoRand(i * 3 + 1);
      const r2 = pseudoRand(i * 3 + 2);
      const r3 = pseudoRand(i * 3 + 3);

      const kind: AmbientVehicle['kind'] =
        r1 < 0.2 ? 'taxi' : r1 < 0.45 ? 'suv' : 'sedan';
      const color =
        kind === 'taxi'
          ? TAXI_COLORS[i % TAXI_COLORS.length]
          : kind === 'suv'
            ? SUV_COLORS[i % SUV_COLORS.length]
            : SEDAN_COLORS[i % SEDAN_COLORS.length];

      const lengthM = kind === 'suv' ? 4.8 : 4.4;
      const widthM = kind === 'suv' ? 2.0 : 1.85;
      const laneOffsetM = 2.6 + r2 * 2.2; // 2.6-4.8m right-hand lane offset
      const maxSpeedMps = 10.5 + r3 * 3.5; // ~38-50 km/h
      const s = ((i * 0.6180339887 + r1 * 0.2) % 1) * route.totalLength;
      const sample = this.world.sampleRouteAt(route, s);
      const nx = Math.sin(sample.tangentRad);
      const ny = -Math.cos(sample.tangentRad);

      this.pool.push({
        id: `car-${i}`,
        routeId: route.id,
        s,
        x: sample.x + nx * laneOffsetM,
        y: sample.y + ny * laneOffsetM,
        headingRad: sample.tangentRad,
        speedMps: maxSpeedMps * 0.75,
        maxSpeedMps,
        lengthM,
        widthM,
        color,
        kind,
        braking: false,
        laneOffsetM,
      });
    }
  }

  getActiveVehicles(): AmbientVehicle[] {
    return this.pool.slice(0, this.activeCount);
  }

  step(
    dtSec: number,
    clockHour: number,
    weather: WeatherCondition,
    getSignalState: (ix: SignalIntersection) => SignalPhase,
  ): void {
    this.activeCount = Math.min(this.pool.length, getTargetVehicleCount(clockHour));
    if (dtSec <= 0) return;

    const clampedDt = Math.min(0.15, Math.max(0.001, dtSec));
    const wFactor = getWeatherFactor(weather);
    const active = this.pool.slice(0, this.activeCount);

    // Group active cars by routeId for safe 11m longitudinal gap
    const byRoute = new Map<string, AmbientVehicle[]>();
    for (const car of active) {
      let arr = byRoute.get(car.routeId);
      if (!arr) {
        arr = [];
        byRoute.set(car.routeId, arr);
      }
      arr.push(car);
    }

    for (const [routeId, cars] of byRoute) {
      const route = this.world.routeById.get(routeId);
      if (!route || route.totalLength <= 0) continue;

      cars.sort((a, b) => a.s - b.s);
      const count = cars.length;

      for (let i = 0; i < count; i += 1) {
        const car = cars[i];
        const nextCar = cars[(i + 1) % count];
        let gap = nextCar.s - car.s;
        if (i === count - 1) {
          gap += route.totalLength;
        }
        if (count === 1) gap = 9999;

        let targetSpeed = car.maxSpeedMps * wFactor;

        if (gap < 11) {
          targetSpeed = 0;
        } else if (gap < 24) {
          targetSpeed = Math.min(targetSpeed, nextCar.speedMps * 0.85);
        }

        // Check nearest upcoming Zhongchun Rd signal intersection
        for (const si of route.signalIntersections) {
          const distToSignal = si.s - car.s;
          if (distToSignal > 2 && distToSignal < 28) {
            const ix = this.intersectionById.get(si.intersectionId);
            if (ix) {
              const phase = getSignalState(ix);
              if (phase === 'RED' || (phase === 'AMBER' && distToSignal > 10)) {
                targetSpeed = Math.min(targetSpeed, distToSignal < 10 ? 0 : 3.5);
              }
            }
            break;
          }
        }

        const prevSpeed = car.speedMps;
        if (car.speedMps < targetSpeed) {
          car.speedMps = Math.min(targetSpeed, car.speedMps + 2.8 * clampedDt);
        } else if (car.speedMps > targetSpeed) {
          car.speedMps = Math.max(targetSpeed, car.speedMps - 4.5 * clampedDt);
        }

        car.braking = car.speedMps < 0.8 || car.speedMps < prevSpeed - 0.12;
        car.s = (car.s + car.speedMps * clampedDt) % route.totalLength;

        const sample = this.world.sampleRouteAt(route, car.s);
        // Right-hand normal vector in world (+x east, +y north)
        const nx = Math.sin(sample.tangentRad);
        const ny = -Math.cos(sample.tangentRad);
        car.x = sample.x + nx * car.laneOffsetM;
        car.y = sample.y + ny * car.laneOffsetM;
        car.headingRad = sample.tangentRad;
      }
    }
  }
}
