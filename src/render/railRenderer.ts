import type {
  CorridorWorld,
  OrientationMode,
  TrainAgent,
  TrainLivery,
  WorldPalette,
  WorldPoint,
} from '../types/bus';

function roundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function tracePolyline(ctx: CanvasRenderingContext2D, points: WorldPoint[]): void {
  if (points.length === 0) return;
  ctx.beginPath();
  ctx.moveTo(points[0].x, points[0].y);
  for (let i = 1; i < points.length; i += 1) {
    ctx.lineTo(points[i].x, points[i].y);
  }
}

interface RollingStockSpec {
  body: string;
  roof: string;
  stripe: string;
  noseCap: string;
  widthFactor: number;
  noseStyle: 'metro-flat' | 'bullet' | 'bullet-long';
  pantographCars: number[];
}

function liveryPalette(livery: TrainLivery): RollingStockSpec {
  switch (livery) {
    case 'metro-1': // 上海地铁1号线 · 宽体A型车
      return {
        body: '#f1f5f9',
        roof: '#cbd5e1',
        stripe: '#e4002b',
        noseCap: '#b91c1c',
        widthFactor: 1.08,
        noseStyle: 'metro-flat',
        pantographCars: [1, 4, 6],
      };
    case 'metro-5': // 上海地铁5号线 · 薰衣草紫C型车
      return {
        body: '#faf5ff',
        roof: '#e9d5ff',
        stripe: '#944d9a',
        noseCap: '#7e22ce',
        widthFactor: 0.94,
        noseStyle: 'metro-flat',
        pantographCars: [1, 4],
      };
    case 'jinshan-crh6a': // 金山铁路 CRH6A 城际动车组
      return {
        body: '#f8fafc',
        roof: '#dbeafe',
        stripe: '#0284c7',
        noseCap: '#0369a1',
        widthFactor: 1.0,
        noseStyle: 'bullet',
        pantographCars: [1, 6],
      };
    case 'hsr-fuxing': // 复兴号 CR400AF 瑞龙高速动车
      return {
        body: '#f1f5f9',
        roof: '#cbd5e1',
        stripe: '#dc2626',
        noseCap: '#991b1b',
        widthFactor: 1.02,
        noseStyle: 'bullet-long',
        pantographCars: [2, 5],
      };
    case 'hsr-hexie': // 和谐号 CRH380B 高速动车
      return {
        body: '#ffffff',
        roof: '#dce5f0',
        stripe: '#2563eb',
        noseCap: '#1d4ed8',
        widthFactor: 1.0,
        noseStyle: 'bullet-long',
        pantographCars: [2, 5],
      };
    case 'rail-green': // 国铁 25T 高阻绿/金腰线 + HXD1D 机车
      return {
        body: '#14532d',
        roof: '#94a3b8',
        stripe: '#facc15',
        noseCap: '#b91c1c',
        widthFactor: 1.0,
        noseStyle: 'metro-flat',
        pantographCars: [0],
      };
  }
}

function traceTrainCarBody(
  ctx: CanvasRenderingContext2D,
  halfL: number,
  halfW: number,
  isFrontNose: boolean,
  isRearTail: boolean,
  noseStyle: RollingStockSpec['noseStyle'],
): void {
  const isBullet = noseStyle !== 'metro-flat';
  const overhang = noseStyle === 'bullet-long' ? halfL * 0.28 : isBullet ? halfL * 0.18 : 0;
  const frontFlat = isFrontNose && isBullet ? halfL * 0.45 : halfL;
  const rearFlat = isRearTail && isBullet ? -halfL * 0.45 : -halfL;
  const frontTip = halfL + overhang;
  const rearTip = -(halfL + overhang);

  ctx.beginPath();
  if (isRearTail && isBullet) {
    ctx.moveTo(rearFlat, -halfW);
  } else {
    ctx.moveTo(rearFlat + 0.5, -halfW);
  }

  ctx.lineTo(frontFlat, -halfW);
  if (isFrontNose && isBullet) {
    ctx.quadraticCurveTo(frontTip - 0.6, -halfW * 0.84, frontTip, -halfW * 0.24);
    ctx.lineTo(frontTip, halfW * 0.24);
    ctx.quadraticCurveTo(frontTip - 0.6, halfW * 0.84, frontFlat, halfW);
  } else if (isFrontNose) {
    ctx.quadraticCurveTo(frontFlat + 0.4, -halfW * 0.88, frontFlat + 0.4, 0);
    ctx.quadraticCurveTo(frontFlat + 0.4, halfW * 0.88, frontFlat, halfW);
  } else {
    ctx.lineTo(frontFlat, halfW);
  }

  ctx.lineTo(rearFlat, halfW);
  if (isRearTail && isBullet) {
    ctx.quadraticCurveTo(rearTip + 0.6, halfW * 0.84, rearTip, halfW * 0.24);
    ctx.lineTo(rearTip, -halfW * 0.24);
    ctx.quadraticCurveTo(rearTip + 0.6, -halfW * 0.84, rearFlat, -halfW);
  } else if (isRearTail) {
    ctx.quadraticCurveTo(rearFlat - 0.4, halfW * 0.88, rearFlat - 0.4, 0);
    ctx.quadraticCurveTo(rearFlat - 0.4, -halfW * 0.88, rearFlat, -halfW);
  } else {
    ctx.lineTo(rearFlat, -halfW);
  }
  ctx.closePath();
}

function estimateStationAngle(world: CorridorWorld, stX: number, stY: number): number {
  let bestAngle = -0.42;
  let bestDist = Infinity;
  for (const r of world.railRoutes) {
    for (let i = 0; i < r.points.length - 1; i += 1) {
      const a = r.points[i];
      const b = r.points[i + 1];
      const mx = (a.x + b.x) * 0.5;
      const my = (a.y + b.y) * 0.5;
      const d = Math.hypot(mx - stX, my - stY);
      if (d < bestDist) {
        bestDist = d;
        bestAngle = Math.atan2(b.y - a.y, b.x - a.x);
      }
    }
  }
  return bestAngle;
}

const HUB_MICRO_PASSENGERS: ReadonlyArray<{ x: number; y: number; phase: number; speed: number }> =
  Array.from({ length: 36 }, (_, i) => ({
    x: ((i * 53) % 200) - 100,
    y: ((i * 37) % 108) - 54,
    phase: i * 0.85,
    speed: 0.7 + (i % 4) * 0.25,
  }));

export function drawRailTracks(
  ctx: CanvasRenderingContext2D,
  world: CorridorWorld,
  palette: WorldPalette,
  zoom: number,
): void {
  if (world.railRoutes.length === 0) return;

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // 1. Xinzhuang integrated concourse deck (上盖换乘平台) with tinyaoh-style SE shadow & 3 island platforms
  const xinzhuang = world.railStations.find((s) => s.isHub);
  if (xinzhuang) {
    const hubAngle = estimateStationAngle(world, xinzhuang.x, xinzhuang.y);
    ctx.save();
    ctx.translate(xinzhuang.x, xinzhuang.y);
    ctx.rotate(hubAngle);

    // Directional SE drop shadow (+7, -7)
    ctx.fillStyle = palette.isDark ? 'rgba(2, 6, 23, 0.48)' : 'rgba(15, 23, 42, 0.18)';
    roundedRectPath(ctx, -125 + 7, -78 - 7, 250, 156, 15);
    ctx.fill();

    // Concrete concourse apron slab
    ctx.fillStyle = palette.isDark ? 'rgba(30, 41, 59, 0.86)' : 'rgba(226, 232, 240, 0.88)';
    ctx.strokeStyle = palette.isDark ? 'rgba(148, 163, 184, 0.50)' : 'rgba(100, 116, 139, 0.56)';
    ctx.lineWidth = Math.max(1.4, 1.4 / Math.max(zoom, 0.08));
    roundedRectPath(ctx, -125, -78, 250, 156, 14);
    ctx.fill();
    ctx.stroke();

    // 3 parallel passenger island platforms (1/5号线, 金山铁路) with crisp yellow safety lines
    const platformRows = [
      { cy: -36, tag: '1/5号线' },
      { cy: 0, tag: '换乘厅' },
      { cy: 36, tag: '金山铁路' },
    ];
    for (const row of platformRows) {
      const py = row.cy - 9;
      ctx.fillStyle = palette.isDark ? '#334155' : '#f1f5f9';
      ctx.strokeStyle = palette.isDark ? '#475569' : '#94a3b8';
      ctx.lineWidth = 0.9;
      roundedRectPath(ctx, -104, py, 208, 18, 3.5);
      ctx.fill();
      ctx.stroke();

      // Tactile yellow safety lines on both track-facing edges
      ctx.strokeStyle = palette.isDark ? '#ca8a04' : '#facc15';
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.moveTo(-101, py + 1.6);
      ctx.lineTo(101, py + 1.6);
      ctx.moveTo(-101, py + 16.4);
      ctx.lineTo(101, py + 16.4);
      ctx.stroke();
    }
    ctx.restore();
  }

  // 1b. Miniature twin side-platform concrete decks for Metro Line 1 & 5 stations (春申路, 银都路)
  if (zoom >= 0.32) {
    for (const st of world.railStations) {
      if (st.isHub) continue;
      if (st.name !== '春申路' && st.name !== '银都路' && zoom < 0.55) continue;
      const ang = estimateStationAngle(world, st.x, st.y);
      ctx.save();
      ctx.translate(st.x, st.y);
      ctx.rotate(ang);

      ctx.fillStyle = palette.isDark ? 'rgba(2, 6, 23, 0.42)' : 'rgba(15, 23, 42, 0.16)';
      roundedRectPath(ctx, -24 + 3, -11 - 3, 48, 22, 4);
      ctx.fill();

      ctx.fillStyle = palette.isDark ? '#273549' : '#e2e8f0';
      ctx.strokeStyle = palette.isDark ? '#475569' : '#94a3b8';
      ctx.lineWidth = 0.9;
      roundedRectPath(ctx, -24, -11, 48, 22, 4);
      ctx.fill();
      ctx.stroke();

      ctx.strokeStyle = palette.isDark ? '#ca8a04' : '#facc15';
      ctx.lineWidth = 0.95;
      ctx.beginPath();
      ctx.moveTo(-22, -8.5);
      ctx.lineTo(22, -8.5);
      ctx.moveTo(-22, 8.5);
      ctx.lineTo(22, 8.5);
      ctx.stroke();
      ctx.restore();
    }
  }

  // 2. National rail & Jinshan Railway ballast bed + sleeper dashes + steel specular rail
  const heavyRail = world.railRoutes.filter(
    (r) => r.kind === 'suburban-jinshan' || r.kind === 'national-rail',
  );
  for (const r of heavyRail) {
    if (r.points.length < 2) continue;
    const isNat = r.kind === 'national-rail';

    // Ballast bed
    tracePolyline(ctx, r.points);
    ctx.strokeStyle = palette.isDark
      ? 'rgba(51, 65, 85, 0.68)'
      : 'rgba(148, 163, 184, 0.62)';
    ctx.lineWidth = Math.max(5.5, 5 / Math.max(zoom, 0.08));
    ctx.stroke();

    // Crosstie sleepers
    tracePolyline(ctx, r.points);
    ctx.strokeStyle = palette.isDark
      ? 'rgba(100, 116, 139, 0.58)'
      : 'rgba(71, 85, 105, 0.50)';
    ctx.lineWidth = Math.max(4.0, 3.8 / Math.max(zoom, 0.08));
    const sleeperStep = Math.max(3, 5 / Math.max(zoom, 0.15));
    ctx.setLineDash([1.6, sleeperStep]);
    ctx.stroke();
    ctx.setLineDash([]);

    // Colored operational line spine
    tracePolyline(ctx, r.points);
    ctx.strokeStyle = isNat ? 'rgba(220, 38, 38, 0.58)' : 'rgba(2, 132, 199, 0.84)';
    ctx.lineWidth = Math.max(1.8, 1.6 / Math.max(zoom, 0.08));
    ctx.stroke();

    // Steel rail specular highlight
    if (zoom >= 0.48) {
      tracePolyline(ctx, r.points);
      ctx.strokeStyle = palette.isDark ? 'rgba(148, 163, 184, 0.38)' : 'rgba(255, 255, 255, 0.45)';
      ctx.lineWidth = 0.7;
      ctx.stroke();
    }
  }

  // 3. Metro Line 1 & Metro Line 5 viaducts
  const metros = world.railRoutes.filter(
    (r) => r.kind === 'metro-1' || r.kind === 'metro-5',
  );
  for (const r of metros) {
    if (r.points.length < 2) continue;

    // Viaduct concrete deck casing
    tracePolyline(ctx, r.points);
    ctx.strokeStyle = palette.isDark
      ? 'rgba(15, 23, 42, 0.88)'
      : 'rgba(203, 213, 225, 0.94)';
    ctx.lineWidth = Math.max(6.4, 5.6 / Math.max(zoom, 0.08));
    ctx.stroke();

    // Line color stripe
    tracePolyline(ctx, r.points);
    ctx.strokeStyle = r.color;
    ctx.globalAlpha = r.direction === 'south' ? 0.92 : 0.68;
    ctx.lineWidth = Math.max(2.6, 2.4 / Math.max(zoom, 0.08));
    ctx.stroke();
    ctx.globalAlpha = 1;

    if (zoom >= 0.48) {
      tracePolyline(ctx, r.points);
      ctx.strokeStyle = palette.isDark ? 'rgba(148, 163, 184, 0.38)' : 'rgba(255, 255, 255, 0.45)';
      ctx.lineWidth = 0.7;
      ctx.stroke();
    }
  }

  ctx.restore();
}

/**
 * Draw translucent glass-steel platform canopies AFTER drawTrains so 1/5号线 & 金山铁路 trains gleam underneath.
 */
export function drawRailCanopies(
  ctx: CanvasRenderingContext2D,
  world: CorridorWorld,
  palette: WorldPalette,
  zoom: number,
  timeSec: number,
): void {
  if (world.railStations.length === 0) return;

  const xinzhuang = world.railStations.find((s) => s.isHub);
  if (xinzhuang) {
    const hubAngle = estimateStationAngle(world, xinzhuang.x, xinzhuang.y);
    ctx.save();
    ctx.translate(xinzhuang.x, xinzhuang.y);
    ctx.rotate(hubAngle);

    // Translucent arched glass hall roof
    ctx.fillStyle = palette.isDark ? 'rgba(56, 189, 248, 0.14)' : 'rgba(226, 232, 240, 0.36)';
    roundedRectPath(ctx, -118, -72, 236, 144, 12);
    ctx.fill();

    // Clipped transverse steel skylight truss ribs & longitudinal spine beams
    ctx.save();
    roundedRectPath(ctx, -118, -72, 236, 144, 12);
    ctx.clip();

    ctx.strokeStyle = palette.isDark ? 'rgba(148, 163, 184, 0.32)' : 'rgba(71, 85, 105, 0.32)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    for (let x = -100; x <= 100; x += 20) {
      ctx.moveTo(x, -72);
      ctx.lineTo(x, 72);
    }
    ctx.stroke();

    // Twin longitudinal skylight spine beams
    ctx.strokeStyle = palette.isDark ? 'rgba(125, 211, 252, 0.38)' : 'rgba(100, 116, 139, 0.42)';
    ctx.lineWidth = 2.0;
    ctx.beginPath();
    ctx.moveTo(-118, -22);
    ctx.lineTo(118, -22);
    ctx.moveTo(-118, 22);
    ctx.lineTo(118, 22);
    ctx.stroke();

    // Animated micro-passengers inside concourse hall when zoomed in
    if (zoom >= 0.38) {
      ctx.fillStyle = palette.isDark ? '#7dd3fc' : '#0284c7';
      for (const pax of HUB_MICRO_PASSENGERS) {
        const px = pax.x + Math.sin(timeSec * pax.speed + pax.phase) * 3.8;
        const py = pax.y + Math.cos(timeSec * pax.speed * 0.8 + pax.phase) * 2.8;
        ctx.fillRect(px - 0.9, py - 0.9, 1.8, 1.8);
      }
    }
    ctx.restore();

    // Outer glass canopy rim
    ctx.strokeStyle = palette.isDark ? 'rgba(125, 211, 252, 0.40)' : 'rgba(71, 85, 105, 0.42)';
    ctx.lineWidth = 1.2;
    roundedRectPath(ctx, -118, -72, 236, 144, 12);
    ctx.stroke();
    ctx.restore();
  }

  // Smaller skylight canopies for 春申路 & 银都路 stations
  if (zoom >= 0.35) {
    for (const st of world.railStations) {
      if (st.isHub) continue;
      if (st.name !== '春申路' && st.name !== '银都路' && zoom < 0.55) continue;
      const ang = estimateStationAngle(world, st.x, st.y);
      ctx.save();
      ctx.translate(st.x, st.y);
      ctx.rotate(ang);

      ctx.fillStyle = palette.isDark ? 'rgba(56, 189, 248, 0.14)' : 'rgba(226, 232, 240, 0.38)';
      roundedRectPath(ctx, -22, -9, 44, 18, 3);
      ctx.fill();

      ctx.save();
      roundedRectPath(ctx, -22, -9, 44, 18, 3);
      ctx.clip();
      ctx.strokeStyle = palette.isDark ? 'rgba(148, 163, 184, 0.30)' : 'rgba(71, 85, 105, 0.30)';
      ctx.lineWidth = 1.0;
      ctx.beginPath();
      for (let x = -16; x <= 16; x += 8) {
        ctx.moveTo(x, -9);
        ctx.lineTo(x, 9);
      }
      ctx.stroke();
      ctx.restore();

      ctx.strokeStyle = palette.isDark ? 'rgba(125, 211, 252, 0.35)' : 'rgba(71, 85, 105, 0.36)';
      ctx.lineWidth = 0.9;
      roundedRectPath(ctx, -22, -9, 44, 18, 3);
      ctx.stroke();
      ctx.restore();
    }
  }
}

export function drawRailStations(
  ctx: CanvasRenderingContext2D,
  world: CorridorWorld,
  palette: WorldPalette,
  zoom: number,
  showLabels: boolean,
  selectedStopName: string | null,
  orientation: OrientationMode,
): void {
  if (world.railStations.length === 0) return;

  for (const st of world.railStations) {
    const isCoreStation =
      st.isHub || st.name === '春申路' || st.name === '银都路';
    if (!isCoreStation && zoom < 0.35) continue;

    const isSelected =
      selectedStopName !== null && selectedStopName.startsWith(st.name);

    // Draw station node marker in world space
    ctx.save();
    ctx.translate(st.x, st.y);
    const inv = 1 / Math.max(zoom, 0.06);
    ctx.scale(inv, -inv);
    if (orientation === 'horizontal') {
      ctx.rotate(Math.PI / 2);
    }

    const r = st.isHub ? 7.5 : 5.5;
    ctx.fillStyle = palette.isDark ? '#0f172a' : '#ffffff';
    ctx.strokeStyle = isSelected
      ? '#38bdf8'
      : st.isHub
        ? '#f59e0b'
        : st.lines.includes('1号线')
          ? '#e4002b'
          : '#944d9a';
    ctx.lineWidth = isSelected ? 3 : 2.4;
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Multi-line dots inside hub ring
    if (st.isHub) {
      const dots = ['#e4002b', '#944d9a', '#0284c7'];
      dots.forEach((c, idx) => {
        ctx.fillStyle = c;
        ctx.beginPath();
        ctx.arc((idx - 1) * 4.2, 0, 1.8, 0, Math.PI * 2);
        ctx.fill();
      });
    } else {
      ctx.fillStyle = st.lines.includes('1号线') ? '#e4002b' : '#944d9a';
      ctx.beginPath();
      ctx.arc(0, 0, 2.3, 0, Math.PI * 2);
      ctx.fill();
    }

    if (showLabels && (st.isHub || zoom >= 0.18)) {
      const labelText = st.isHub
        ? '🚉 莘庄枢纽 · 1/5号线 · 金山铁路'
        : `🚇 ${st.name} (${st.lines.join('/')})`;
      ctx.font = st.isHub
        ? '700 10.5px Inter, -apple-system, "PingFang SC", sans-serif'
        : '600 9.5px Inter, -apple-system, "PingFang SC", sans-serif';
      const tw = ctx.measureText(labelText).width;
      const boxW = tw + 14;
      const boxH = st.isHub ? 20 : 17;
      const boxY = st.isHub ? -29 : -25;

      ctx.fillStyle = isSelected
        ? 'rgba(14, 165, 233, 0.94)'
        : st.isHub
          ? palette.isDark
            ? 'rgba(15, 23, 42, 0.94)'
            : 'rgba(255, 255, 255, 0.96)'
          : palette.pillBg;
      ctx.strokeStyle = isSelected
        ? '#e0f2fe'
        : st.isHub
          ? '#f59e0b'
          : st.lines.includes('1号线')
            ? '#e4002b'
            : '#944d9a';
      ctx.lineWidth = st.isHub ? 1.5 : 1.1;
      roundedRectPath(ctx, -boxW / 2, boxY, boxW, boxH, 8);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = isSelected ? '#ffffff' : palette.labelText;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(labelText, 0, boxY + boxH / 2 + 0.5);
    }

    ctx.restore();
  }
}

export function drawTrains(
  ctx: CanvasRenderingContext2D,
  world: CorridorWorld,
  trains: TrainAgent[],
  palette: WorldPalette,
  zoom: number,
  selectedTrainId: string | null,
  orientation: OrientationMode,
): void {
  if (trains.length === 0) return;

  const isNight = palette.modeName === 'night' || palette.modeName === 'sunset';
  const nowSec = performance.now() * 0.001;
  const carLen = 17;
  const carGap = 1.6;
  const carWid = 3.6;
  const scale = Math.max(1, 20 / (Math.max(zoom, 0.06) * carLen));
  const stepS = (carLen + carGap) * Math.min(scale, 1.35);

  const ordered = [...trains].sort((a, b) => {
    if (a.id === selectedTrainId) return 1;
    if (b.id === selectedTrainId) return -1;
    return 0;
  });

  for (const train of ordered) {
    const route = world.railRouteById.get(train.routeId);
    if (!route) continue;
    const isSelected = train.id === selectedTrainId;
    const style = liveryPalette(train.livery);

    const clampedScale = Math.min(scale, 1.35);
    const len = carLen * clampedScale;
    const wid = carWid * clampedScale * style.widthFactor;
    const halfL = len / 2;
    const halfW = wid / 2;

    // 1. Pre-sample visible cars & bridge inter-car flexible rubber gangway bellows (贯通道风挡)
    const samples: Array<{ carIdx: number; s: number; x: number; y: number; tangentRad: number }> = [];
    for (let c = train.carCount - 1; c >= 0; c -= 1) {
      const carS = train.s - c * stepS;
      if (carS < -15 || carS > route.totalLength + 25) continue;
      const sample = world.sampleRouteAt(route, carS);
      samples.push({ carIdx: c, s: carS, x: sample.x, y: sample.y, tangentRad: sample.tangentRad });
    }

    if (samples.length >= 2) {
      ctx.save();
      ctx.lineCap = 'butt';
      for (let i = 0; i < samples.length - 1; i += 1) {
        const a = samples[i];
        const b = samples[i + 1];
        if (Math.abs(a.carIdx - b.carIdx) !== 1) continue;
        ctx.strokeStyle = '#0f172a';
        ctx.lineWidth = wid * 0.66;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();

        ctx.strokeStyle = '#334155';
        ctx.lineWidth = wid * 0.44;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
      ctx.restore();
    }

    // 2. Draw articulated cars from tail to nose
    for (const sample of samples) {
      const c = sample.carIdx;
      const isLead = c === 0;
      const isTail = c === train.carCount - 1;
      const isLocomotive = train.livery === 'rail-green' && isLead;
      const hasPantograph = style.pantographCars.includes(c);

      ctx.save();
      ctx.translate(sample.x, sample.y);
      ctx.scale(1, -1);
      ctx.rotate(-sample.tangentRad);

      // Ground shadow
      ctx.save();
      ctx.translate(0.8, 0.9);
      ctx.fillStyle = 'rgba(2, 6, 23, 0.36)';
      traceTrainCarBody(ctx, halfL, halfW, isLead, isTail, style.noseStyle);
      ctx.fill();
      ctx.restore();

      // Selection ring around lead car
      if (isSelected && isLead) {
        const pulse = 1 + 0.08 * Math.sin(nowSec * 5);
        ctx.save();
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 2 / Math.max(zoom, 0.06);
        ctx.beginPath();
        ctx.arc(0, 0, Math.max(halfL * 1.4, 18 / Math.max(zoom, 0.06)) * pulse, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      // Headlight beam fan from lead nose (+x)
      if (isLead && train.state !== 'DWELLING') {
        const coneLen = isNight ? 36 * clampedScale : 16 * clampedScale;
        const grad = ctx.createLinearGradient(halfL, 0, halfL + coneLen, 0);
        grad.addColorStop(0, isNight ? 'rgba(254, 249, 195, 0.52)' : 'rgba(254, 249, 195, 0.24)');
        grad.addColorStop(1, 'rgba(254, 249, 195, 0)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.moveTo(halfL, -halfW * 0.42);
        ctx.lineTo(halfL + coneLen, -halfW * 2.1);
        ctx.lineTo(halfL + coneLen, halfW * 2.1);
        ctx.lineTo(halfL, halfW * 0.42);
        ctx.closePath();
        ctx.fill();
      }

      // Main car body silhouette
      traceTrainCarBody(ctx, halfL, halfW, isLead, isTail, style.noseStyle);
      ctx.fillStyle = isLocomotive ? '#b91c1c' : style.body;
      ctx.fill();

      // Clipped livery stripes, roof crown, windows & nose/loco artwork
      ctx.save();
      traceTrainCarBody(ctx, halfL, halfW, isLead, isTail, style.noseStyle);
      ctx.clip();

      if (isLocomotive) {
        // HXD1D electric locomotive: crimson shell, navy central transformer hood, gold waist chevrons
        ctx.fillStyle = '#1e3a8a';
        ctx.fillRect(-halfL * 0.62, -halfW * 0.78, len * 0.62, wid * 0.78);
        ctx.fillStyle = '#facc15';
        ctx.fillRect(-halfL, -halfW, len, wid * 0.16);
        ctx.fillRect(-halfL, halfW - wid * 0.16, len, wid * 0.16);

        // Twin end cab windshields (+x front & -x rear)
        ctx.fillStyle = '#0f172a';
        ctx.fillRect(halfL * 0.66, -halfW * 0.72, len * 0.12, wid * 0.72);
        ctx.fillRect(-halfL * 0.90, -halfW * 0.72, len * 0.12, wid * 0.72);

        // Roof cooling resistor louver grilles
        ctx.fillStyle = '#475569';
        ctx.fillRect(-halfL * 0.42, -halfW * 0.45, len * 0.16, wid * 0.45);
        ctx.fillRect(halfL * 0.08, -halfW * 0.45, len * 0.16, wid * 0.45);
      } else {
        // Raised metallic roof deck
        ctx.fillStyle = style.roof;
        ctx.fillRect(-halfL * 0.88, -halfW * 0.56, len * 0.88, wid * 0.56);

        // Twin outer waist livery ribbons along BOTH sides
        const ribbonW = halfW * 0.30;
        ctx.fillStyle = style.stripe;
        ctx.fillRect(-halfL * 1.3, -halfW, len * 1.3, ribbonW);
        ctx.fillRect(-halfL * 1.3, halfW - ribbonW, len * 1.3, ribbonW);

        // Illuminated window strip (glows warm amber at dusk/night!)
        ctx.fillStyle = isNight ? 'rgba(254, 240, 138, 0.88)' : 'rgba(15, 23, 42, 0.62)';
        ctx.fillRect(-halfL * 0.82, -halfW * 0.70, len * 0.76, wid * 0.13);
        ctx.fillRect(-halfL * 0.82, halfW * 0.57, len * 0.76, wid * 0.13);

        // Sculpted HVAC roof pods (metro/EMU) or round ventilators (25T green coach)
        if (train.livery === 'rail-green') {
          ctx.fillStyle = '#cbd5e1';
          for (const vx of [-0.55, -0.18, 0.18, 0.55]) {
            ctx.beginPath();
            ctx.arc(halfL * vx, 0, halfW * 0.22, 0, Math.PI * 2);
            ctx.fill();
          }
        } else {
          ctx.fillStyle = palette.isDark ? '#475569' : '#ffffff';
          roundedRectPath(ctx, -halfL * 0.56, -halfW * 0.34, len * 0.22, wid * 0.34, 0.35 * clampedScale);
          ctx.fill();
          roundedRectPath(ctx, halfL * 0.12, -halfW * 0.34, len * 0.22, wid * 0.34, 0.35 * clampedScale);
          ctx.fill();

          // Subtle sliding-door seam ticks on metro cars
          if (style.noseStyle === 'metro-flat' && zoom >= 0.45) {
            ctx.strokeStyle = 'rgba(15, 23, 42, 0.25)';
            ctx.lineWidth = 0.5;
            ctx.beginPath();
            for (const dx of [-0.62, -0.22, 0.22, 0.62]) {
              ctx.moveTo(halfL * dx, -halfW);
              ctx.lineTo(halfL * dx, -halfW * 0.62);
              ctx.moveTo(halfL * dx, halfW);
              ctx.lineTo(halfL * dx, halfW * 0.62);
            }
            ctx.stroke();
          }
        }

        // Front / Rear streamlined nose cap fairing & dark cockpit windshield visor
        if (isLead) {
          if (style.noseStyle !== 'metro-flat') {
            ctx.fillStyle = style.noseCap;
            ctx.beginPath();
            ctx.moveTo(halfL * 0.78, -halfW * 0.58);
            ctx.lineTo(halfL * 1.45, -halfW * 0.24);
            ctx.lineTo(halfL * 1.45, halfW * 0.24);
            ctx.lineTo(halfL * 0.78, halfW * 0.58);
            ctx.closePath();
            ctx.fill();

            ctx.fillStyle = '#0f172a';
            roundedRectPath(ctx, halfL * 0.56, -halfW * 0.64, halfL * 0.34, wid * 0.64, 0.4 * clampedScale);
            ctx.fill();
          } else {
            ctx.fillStyle = '#0f172a';
            ctx.fillRect(halfL * 0.80, -halfW * 0.86, halfL * 0.24, wid * 0.86);
            ctx.fillStyle = style.noseCap;
            ctx.fillRect(halfL * 0.74, -halfW * 0.70, halfL * 0.08, wid * 0.70);
          }
        }
        if (isTail && style.noseStyle !== 'metro-flat') {
          ctx.fillStyle = style.noseCap;
          ctx.beginPath();
          ctx.moveTo(-halfL * 0.78, -halfW * 0.58);
          ctx.lineTo(-halfL * 1.45, -halfW * 0.24);
          ctx.lineTo(-halfL * 1.45, halfW * 0.24);
          ctx.lineTo(-halfL * 0.78, halfW * 0.58);
          ctx.closePath();
          ctx.fill();

          ctx.fillStyle = '#0f172a';
          roundedRectPath(ctx, -halfL * 0.90, -halfW * 0.64, halfL * 0.34, wid * 0.64, 0.4 * clampedScale);
          ctx.fill();
        }
      }
      ctx.restore();

      // Crisp outer border
      traceTrainCarBody(ctx, halfL, halfW, isLead, isTail, style.noseStyle);
      ctx.strokeStyle = isSelected
        ? '#ffffff'
        : palette.isDark
          ? 'rgba(248, 250, 252, 0.60)'
          : 'rgba(15, 23, 42, 0.48)';
      ctx.lineWidth = (isSelected ? 1.6 : 0.8) / Math.max(zoom, 0.06);
      ctx.stroke();

      // Miniature roof pantograph (受电弓) on designated motor cars
      if (hasPantograph && zoom >= 0.35) {
        ctx.strokeStyle = palette.isDark ? '#e2e8f0' : '#475569';
        ctx.lineWidth = 0.55 * clampedScale;
        ctx.beginPath();
        ctx.moveTo(-halfL * 0.14, -halfW * 0.46);
        ctx.lineTo(0, 0);
        ctx.lineTo(-halfL * 0.14, halfW * 0.46);
        ctx.moveTo(halfL * 0.08, -halfW * 0.52);
        ctx.lineTo(halfL * 0.08, halfW * 0.52);
        ctx.stroke();
      }

      // Bright dual LED headlamps on lead car nose
      if (isLead) {
        const lightX = style.noseStyle === 'bullet-long' ? halfL * 1.12 : style.noseStyle === 'bullet' ? halfL * 1.04 : halfL * 0.94;
        ctx.fillStyle = '#fef9c3';
        ctx.beginPath();
        ctx.arc(lightX, -halfW * 0.42, 0.44 * clampedScale, 0, Math.PI * 2);
        ctx.arc(lightX, halfW * 0.42, 0.44 * clampedScale, 0, Math.PI * 2);
        ctx.fill();
      }

      // Ruby tail lamps on rear car
      if (isTail) {
        const tailX = style.noseStyle === 'bullet-long' ? -halfL * 1.12 : style.noseStyle === 'bullet' ? -halfL * 1.04 : -halfL * 0.94;
        ctx.fillStyle = '#ef4444';
        ctx.beginPath();
        ctx.arc(tailX, -halfW * 0.42, 0.38 * clampedScale, 0, Math.PI * 2);
        ctx.arc(tailX, halfW * 0.42, 0.38 * clampedScale, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.restore();
    }

    // Floating upright callsign badge with left color accent chip
    if (
      isSelected ||
      zoom >= 0.22 ||
      train.kind === 'suburban-jinshan' ||
      train.kind === 'national-rail'
    ) {
      const lead = world.sampleRouteAt(route, train.s);
      ctx.save();
      ctx.translate(lead.x, lead.y);
      ctx.scale(1 / Math.max(zoom, 0.06), -1 / Math.max(zoom, 0.06));
      if (orientation === 'horizontal') {
        ctx.rotate(Math.PI / 2);
      }

      const shortTag =
        train.kind === 'metro-1'
          ? '1号线'
          : train.kind === 'metro-5'
            ? `5号线·${train.destinationName.slice(0, 2)}`
            : train.kind === 'suburban-jinshan'
              ? `${train.trainNo} 金山`
              : train.livery === 'hsr-fuxing'
                ? `${train.trainNo} 复兴号`
                : train.livery === 'hsr-hexie'
                  ? `${train.trainNo} 和谐号`
                  : `${train.trainNo} 普速`;

      ctx.font = '700 9.5px Inter, -apple-system, "PingFang SC", sans-serif';
      const tw = ctx.measureText(shortTag).width;
      const pw = tw + 15;
      const ph = 15;
      const chipColor =
        train.livery === 'rail-green'
          ? '#15803d'
          : train.livery === 'hsr-hexie'
            ? '#2563eb'
            : train.color;

      ctx.fillStyle = isSelected ? 'rgba(14, 165, 233, 0.95)' : palette.pillBg;
      ctx.strokeStyle = isSelected ? '#e0f2fe' : chipColor;
      ctx.lineWidth = isSelected ? 1.5 : 1.1;
      roundedRectPath(ctx, -pw / 2, -20, pw, ph, 7.5);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = chipColor;
      roundedRectPath(ctx, -pw / 2 + 2.5, -20 + 2.5, 4, ph - 5, 2);
      ctx.fill();

      ctx.fillStyle = isSelected ? '#ffffff' : palette.labelText;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(shortTag, -pw / 2 + 9.5, -20 + ph / 2 + 0.5);
      ctx.restore();
    }
  }
}
