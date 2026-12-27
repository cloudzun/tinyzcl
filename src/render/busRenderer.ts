import type { AmbientVehicle, BusAgent, OrientationMode, RouteScheduleConfig, WorldPalette } from '../types/bus';

interface BusLiverySpec {
  shell: string;
  shellNight: string;
  roof: string;
  roofNight: string;
  stripe: string;
  noseTrim: string;
  pinstripe?: string;
  podAccent: string;
  lengthFactor: number;
}

function resolveBusLivery(
  livery: RouteScheduleConfig['livery'],
  fallbackColor: string,
): BusLiverySpec {
  switch (livery) {
    case 'shanghai-orange': // 747路 · 久事白金刚新能源
      return {
        shell: '#f8fafc',
        shellNight: '#e2e8f0',
        roof: '#cbd5e1',
        roofNight: '#475569',
        stripe: '#f97316',
        noseTrim: '#ea580c',
        podAccent: '#fb923c',
        lengthFactor: 1.0,
      };
    case 'minhang-blue': // 闵行21路 · 闵行纯电青蓝白
      return {
        shell: '#f8fafc',
        shellNight: '#e2e8f0',
        roof: '#cbd5e1',
        roofNight: '#475569',
        stripe: '#0284c7',
        noseTrim: '#0369a1',
        podAccent: '#38bdf8',
        lengthFactor: 1.0,
      };
    case 'express-indigo': // 闵行21路B线 · 高峰大站快车靛蓝金线
      return {
        shell: '#f1f5f9',
        shellNight: '#cbd5e1',
        roof: '#cbd5e1',
        roofNight: '#334155',
        stripe: '#4f46e5',
        noseTrim: '#3730a3',
        pinstripe: '#fbbf24',
        podAccent: '#818cf8',
        lengthFactor: 1.02,
      };
    case 'corridor-teal': // 708/143等干线 · 上海经典青绿白新能源
      return {
        shell: '#f8fafc',
        shellNight: '#e2e8f0',
        roof: '#cbd5e1',
        roofNight: '#475569',
        stripe: '#0d9488',
        noseTrim: '#0f766e',
        podAccent: '#34d399',
        lengthFactor: 0.98,
      };
    case 'corridor-slate': // 社区支线 · 象牙白+钢蓝紧凑型中巴
      return {
        shell: '#f8fafc',
        shellNight: '#cbd5e1',
        roof: '#cbd5e1',
        roofNight: '#475569',
        stripe: '#475569',
        noseTrim: '#334155',
        podAccent: '#64748b',
        lengthFactor: 0.90,
      };
    default:
      return {
        shell: '#f8fafc',
        shellNight: '#e2e8f0',
        roof: '#cbd5e1',
        roofNight: '#475569',
        stripe: fallbackColor,
        noseTrim: fallbackColor,
        podAccent: fallbackColor,
        lengthFactor: 1.0,
      };
  }
}

/**
 * Trace an aerodynamic top-down bus shell with slightly tapered nose shoulders (+x)
 * and a crisper square rear bumper (-x).
 */
function traceBusBodyPath(
  ctx: CanvasRenderingContext2D,
  halfL: number,
  halfW: number,
  frontR: number,
  rearR: number,
): void {
  const noseW = halfW * 0.92;
  ctx.beginPath();
  ctx.moveTo(-halfL + rearR, -halfW);
  ctx.lineTo(halfL - frontR * 1.4, -halfW);
  ctx.quadraticCurveTo(halfL, -noseW, halfL, -noseW * 0.42);
  ctx.lineTo(halfL, noseW * 0.42);
  ctx.quadraticCurveTo(halfL, noseW, halfL - frontR * 1.4, halfW);
  ctx.lineTo(-halfL + rearR, halfW);
  ctx.quadraticCurveTo(-halfL, halfW, -halfL, halfW - rearR);
  ctx.lineTo(-halfL, -halfW + rearR);
  ctx.quadraticCurveTo(-halfL, -halfW, -halfL + rearR, -halfW);
  ctx.closePath();
}

function roundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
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

/**
 * Draw all active buses inside the Y-flipped world transform (`ctx.scale(zoom, -zoom)`).
 * Follows TinyAOH Iron Law 1: translate(bus.x, bus.y) -> scale(1, -1) -> rotate(-bus.headingRad).
 */
export function drawBuses(
  ctx: CanvasRenderingContext2D,
  buses: BusAgent[],
  palette: WorldPalette,
  zoom: number,
  selectedBusId: string | null,
  orientation: OrientationMode
): void {
  const nowSec = performance.now() * 0.001;
  // Keep buses cleanly readable even when zoomed out to full corridor overview
  const baseLength = 12;
  const baseWidth = 4.2;
  const worldScale = Math.max(1, 22 / (Math.max(zoom, 0.06) * baseLength));

  // Draw background routes first, primary routes on top, selected bus last
  const ordered = [...buses].sort((a, b) => {
    if (a.id === selectedBusId) return 1;
    if (b.id === selectedBusId) return -1;
    if (a.role !== b.role) return a.role === 'background' ? -1 : 1;
    return 0;
  });

  for (const bus of ordered) {
    const isSelected = bus.id === selectedBusId;
    const isPrimary = bus.role === 'primary';
    const livery = resolveBusLivery(bus.livery, bus.color);
    const scale = (isPrimary ? worldScale : worldScale * 0.86) * livery.lengthFactor;
    const len = baseLength * scale;
    const wid = baseWidth * (isPrimary ? worldScale : worldScale * 0.86);
    const halfL = len / 2;
    const halfW = wid / 2;
    const isDwelling = bus.state === 'DWELLING';
    const isBraking = bus.state === 'SIGNAL_HOLD' || bus.state === 'QUEUED' || isDwelling;

    ctx.save();
    ctx.translate(bus.x, bus.y);
    ctx.scale(1, -1);
    ctx.rotate(-bus.headingRad);

    // Subtle ground shadow
    ctx.save();
    ctx.translate(0.75 * scale, 0.85 * scale);
    ctx.globalAlpha = isPrimary ? 0.34 : 0.22;
    ctx.fillStyle = '#020617';
    traceBusBodyPath(ctx, halfL, halfW, 1.45 * scale, 0.75 * scale);
    ctx.fill();
    ctx.restore();

    // Selection ring
    if (isSelected) {
      const pulse = 1 + 0.08 * Math.sin(nowSec * 5.2);
      ctx.save();
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 2 / Math.max(zoom, 0.06);
      ctx.beginPath();
      ctx.arc(0, 0, Math.max(halfL * 1.35, 16 / Math.max(zoom, 0.06)) * pulse, 0, Math.PI * 2);
      ctx.stroke();

      ctx.fillStyle = 'rgba(56, 189, 248, 0.14)';
      ctx.fill();
      ctx.restore();
    }

    // Dwelling boarding progress arc
    if (isDwelling && bus.dwellTotalSec > 0) {
      const ratio = Math.max(0, Math.min(1, 1 - bus.dwellRemainingSec / bus.dwellTotalSec));
      const arcR = Math.max(halfL * 1.25, 13 / Math.max(zoom, 0.06));
      ctx.save();
      ctx.strokeStyle = 'rgba(16, 185, 129, 0.28)';
      ctx.lineWidth = 2.2 / Math.max(zoom, 0.06);
      ctx.beginPath();
      ctx.arc(0, 0, arcR, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = '#10b981';
      ctx.beginPath();
      ctx.arc(0, 0, arcR, -Math.PI / 2, -Math.PI / 2 + ratio * Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // Main Shanghai e-bus shell & micro-engineering details
    ctx.save();
    ctx.globalAlpha = isPrimary ? 1 : 0.9;

    // 1. Extended wing mirrors ("rabbit ears" at front A-pillars)
    const mirrorX = halfL * 0.76;
    const mirrorY = halfW + 0.42 * scale;
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 0.45 * scale;
    ctx.beginPath();
    ctx.moveTo(halfL * 0.66, -halfW * 0.85);
    ctx.lineTo(mirrorX, -mirrorY);
    ctx.moveTo(halfL * 0.66, halfW * 0.85);
    ctx.lineTo(mirrorX, mirrorY);
    ctx.stroke();
    ctx.fillStyle = livery.noseTrim;
    ctx.fillRect(mirrorX - 0.35 * scale, -mirrorY - 0.25 * scale, 0.75 * scale, 0.55 * scale);
    ctx.fillRect(mirrorX - 0.35 * scale, mirrorY - 0.30 * scale, 0.75 * scale, 0.55 * scale);

    // 2. Curbside dwelling door warm-emerald boarding glow (+y starboard flank)
    if (isDwelling) {
      ctx.fillStyle = 'rgba(52, 211, 153, 0.45)';
      roundedRectPath(ctx, halfL * 0.15, halfW - 0.2 * scale, len * 0.22, 0.85 * scale, 0.3 * scale);
      ctx.fill();
      roundedRectPath(ctx, -halfL * 0.32, halfW - 0.2 * scale, len * 0.20, 0.85 * scale, 0.3 * scale);
      ctx.fill();
    }

    // 3. Pearl-white tapered coach shell
    ctx.fillStyle = palette.isDark ? livery.shellNight : livery.shell;
    traceBusBodyPath(ctx, halfL, halfW, 1.45 * scale, 0.75 * scale);
    ctx.fill();

    // Clip flank livery ribbons & bumper trim inside shell silhouette
    ctx.save();
    traceBusBodyPath(ctx, halfL, halfW, 1.45 * scale, 0.75 * scale);
    ctx.clip();

    // Twin bold flank livery ribbons along both sides + express gold pinstripe if configured
    const ribbonW = halfW * 0.34;
    ctx.fillStyle = livery.stripe;
    ctx.fillRect(-halfL, -halfW, len * 0.92, ribbonW);
    ctx.fillRect(-halfL, halfW - ribbonW, len * 0.92, ribbonW);

    if (livery.pinstripe) {
      ctx.fillStyle = livery.pinstripe;
      ctx.fillRect(-halfL, -halfW + ribbonW, len * 0.85, 0.18 * scale);
      ctx.fillRect(-halfL, halfW - ribbonW - 0.18 * scale, len * 0.85, 0.18 * scale);
    }

    // Painted front lower chin & rear louver apron
    ctx.fillStyle = livery.noseTrim;
    ctx.fillRect(halfL * 0.78, -halfW, halfL * 0.24, wid);
    ctx.fillStyle = palette.isDark ? '#334155' : '#475569';
    ctx.fillRect(-halfL, -halfW * 0.82, halfL * 0.16, wid * 0.82);

    // Recessed center roof tray
    ctx.fillStyle = palette.isDark ? livery.roofNight : livery.roof;
    roundedRectPath(ctx, -halfL * 0.80, -halfW * 0.62, len * 0.68, wid * 0.62, 0.55 * scale);
    ctx.fill();
    ctx.restore();

    // Crisp coach outline
    ctx.strokeStyle = isSelected ? '#ffffff' : palette.isDark ? 'rgba(248, 250, 252, 0.68)' : 'rgba(15, 23, 42, 0.55)';
    ctx.lineWidth = (isSelected ? 1.8 : 0.95) / Math.max(zoom, 0.06);
    traceBusBodyPath(ctx, halfL, halfW, 1.45 * scale, 0.75 * scale);
    ctx.stroke();

    // 4. Panoramic curved dark front windshield + diagonal cyan glass reflection + amber LED header
    ctx.fillStyle = '#0f172a';
    roundedRectPath(ctx, halfL * 0.52, -halfW * 0.76, len * 0.19, wid * 0.76, 0.65 * scale);
    ctx.fill();

    // Amber destination LED header strip above front glass
    ctx.fillStyle = '#fbbf24';
    ctx.fillRect(halfL * 0.55, -halfW * 0.44, len * 0.038, wid * 0.44);

    // Windshield specular glint
    ctx.fillStyle = 'rgba(186, 230, 253, 0.52)';
    roundedRectPath(ctx, halfL * 0.63, -halfW * 0.58, len * 0.055, wid * 0.52, 0.25 * scale);
    ctx.fill();

    // Rear window
    ctx.fillStyle = 'rgba(15, 23, 42, 0.76)';
    roundedRectPath(ctx, -halfL * 0.91, -halfW * 0.64, len * 0.075, wid * 0.64, 0.3 * scale);
    ctx.fill();

    // 5. Front battery fairing + rear louvered roof AC pod + glass escape hatch
    const acW = len * 0.17;
    const acH = wid * 0.48;
    // Front battery fairing (tinted with route livery pod accent)
    ctx.fillStyle = livery.podAccent;
    roundedRectPath(ctx, len * 0.04, -acH / 2, acW * 0.92, acH, 0.4 * scale);
    ctx.fill();
    ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
    roundedRectPath(ctx, len * 0.065, -acH * 0.34, acW * 0.65, acH * 0.68, 0.25 * scale);
    ctx.fill();

    // Rear louvered HVAC pod
    ctx.fillStyle = palette.isDark ? '#e2e8f0' : '#ffffff';
    roundedRectPath(ctx, -len * 0.27, -acH / 2, acW, acH, 0.4 * scale);
    ctx.fill();
    ctx.strokeStyle = palette.isDark ? '#475569' : '#94a3b8';
    ctx.lineWidth = 0.28 * scale;
    ctx.beginPath();
    ctx.moveTo(-len * 0.23, -acH * 0.26);
    ctx.lineTo(-len * 0.13, -acH * 0.26);
    ctx.moveTo(-len * 0.23, acH * 0.26);
    ctx.lineTo(-len * 0.13, acH * 0.26);
    ctx.stroke();

    // Roof escape hatch
    ctx.fillStyle = 'rgba(15, 23, 42, 0.45)';
    roundedRectPath(ctx, -len * 0.06, -acH * 0.26, len * 0.065, acH * 0.52, 0.2 * scale);
    ctx.fill();

    // 6. Headlight beams & dual LED headlamps (+X nose)
    const beamAlpha = palette.isDark ? 0.36 : 0.13;
    ctx.fillStyle = `rgba(254, 249, 195, ${beamAlpha})`;
    ctx.beginPath();
    ctx.moveTo(halfL, -halfW * 0.50);
    ctx.lineTo(halfL + len * 0.95, -halfW * 1.15);
    ctx.lineTo(halfL + len * 0.95, halfW * 1.15);
    ctx.lineTo(halfL, halfW * 0.50);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = '#fef08a';
    ctx.beginPath();
    ctx.arc(halfL - 0.35 * scale, -halfW * 0.54, 0.40 * scale, 0, Math.PI * 2);
    ctx.arc(halfL - 0.35 * scale, halfW * 0.54, 0.40 * scale, 0, Math.PI * 2);
    ctx.fill();

    // Blinking hazard / turn indicator when dwelling at stop
    if (isDwelling && Math.sin(nowSec * 9.5) > 0) {
      ctx.fillStyle = '#fbbf24';
      ctx.beginPath();
      ctx.arc(halfL - 0.55 * scale, halfW * 0.78, 0.34 * scale, 0, Math.PI * 2);
      ctx.arc(-halfL + 0.55 * scale, halfW * 0.78, 0.34 * scale, 0, Math.PI * 2);
      ctx.fill();
    }

    // Tail & glowing brake bar on -X rear
    ctx.fillStyle = isBraking ? '#ff2d55' : '#ef4444';
    const tailR = (isBraking ? 0.50 : 0.34) * scale;
    ctx.beginPath();
    ctx.arc(-halfL + 0.35 * scale, -halfW * 0.58, tailR, 0, Math.PI * 2);
    ctx.arc(-halfL + 0.35 * scale, halfW * 0.58, tailR, 0, Math.PI * 2);
    ctx.fill();
    if (isBraking) {
      ctx.fillRect(-halfL + 0.15 * scale, -halfW * 0.36, 0.35 * scale, wid * 0.36);
    }
    ctx.restore();

    // Upright sleeker route pill with colored line block badge
    if (isPrimary || isSelected || zoom >= 0.42) {
      ctx.save();
      ctx.rotate(bus.headingRad);
      if (orientation === 'horizontal') {
        ctx.rotate(Math.PI / 2);
      }
      ctx.scale(1 / Math.max(zoom, 0.06), 1 / Math.max(zoom, 0.06));

      const label = bus.shortLabel;
      ctx.font = '700 9.5px Inter, -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
      const textWidth = ctx.measureText(label).width;
      const hasBadge = bus.liveSource === 'live' || bus.liveSource === 'manual';
      const dotSpace = hasBadge ? 8 : 0;
      const pillW = Math.ceil(textWidth + 14 + dotSpace);
      const pillH = 15;
      const pillX = -pillW / 2;
      const pillY = -19;

      ctx.fillStyle = isSelected ? 'rgba(14, 165, 233, 0.95)' : palette.pillBg;
      ctx.strokeStyle = isSelected ? '#e0f2fe' : bus.color;
      ctx.lineWidth = isSelected ? 1.5 : 1.1;
      roundedRectPath(ctx, pillX, pillY, pillW, pillH, 7.5);
      ctx.fill();
      ctx.stroke();

      // Solid colored accent chip on left end of pill
      ctx.fillStyle = bus.color;
      roundedRectPath(ctx, pillX + 2.5, pillY + 2.5, 4, pillH - 5, 2);
      ctx.fill();

      if (hasBadge) {
        const dotX = pillX + 10.5;
        const dotY = pillY + pillH / 2;
        if (bus.liveSource === 'live') {
          const pulseR = 2.9 + 1.2 * Math.sin(nowSec * 4.5);
          ctx.fillStyle = 'rgba(16, 185, 129, 0.35)';
          ctx.beginPath();
          ctx.arc(dotX, dotY, pulseR, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = '#10b981';
        } else {
          ctx.fillStyle = '#f59e0b';
        }
        ctx.beginPath();
        ctx.arc(dotX, dotY, 2.3, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.fillStyle = isSelected ? '#ffffff' : palette.labelText;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, pillX + 9 + dotSpace, pillY + pillH / 2 + 0.5);
      ctx.restore();
    }

    ctx.restore();
  }
}

/**
 * Draw ambient street traffic (private sedans, SUVs, and Shanghai taxis) inside the Y-flipped transform.
 */
export function drawAmbientTraffic(
  ctx: CanvasRenderingContext2D,
  vehicles: AmbientVehicle[],
  palette: WorldPalette,
  zoom: number,
): void {
  const scale = Math.max(1, 10.5 / (Math.max(zoom, 0.06) * 4.5));

  for (const v of vehicles) {
    const len = v.lengthM * scale;
    const wid = v.widthM * scale;
    const halfL = len / 2;
    const halfW = wid / 2;

    ctx.save();
    ctx.translate(v.x, v.y);
    ctx.scale(1, -1);
    ctx.rotate(-v.headingRad);

    // Shadow
    ctx.fillStyle = 'rgba(2, 6, 23, 0.25)';
    roundedRectPath(ctx, -halfL + 0.4 * scale, -halfW + 0.45 * scale, len, wid, 0.9 * scale);
    ctx.fill();

    // Car body
    ctx.fillStyle = v.color;
    roundedRectPath(ctx, -halfL, -halfW, len, wid, 1.0 * scale);
    ctx.fill();

    ctx.strokeStyle = palette.isDark ? 'rgba(248, 250, 252, 0.35)' : 'rgba(15, 23, 42, 0.35)';
    ctx.lineWidth = 0.7 / Math.max(zoom, 0.06);
    ctx.stroke();

    // Windshield & rear glass cabin split
    ctx.fillStyle = '#0f172a';
    roundedRectPath(ctx, halfL * 0.06, -halfW * 0.68, len * 0.30, wid * 0.68, 0.45 * scale);
    ctx.fill();
    roundedRectPath(ctx, -halfL * 0.48, -halfW * 0.64, len * 0.16, wid * 0.64, 0.35 * scale);
    ctx.fill();

    // Shanghai classic illuminated yellow-navy taxi roof light bar
    if (v.kind === 'taxi') {
      ctx.fillStyle = '#0f172a';
      roundedRectPath(ctx, -0.45 * scale, -0.7 * scale, 0.9 * scale, 1.4 * scale, 0.25 * scale);
      ctx.fill();
      ctx.fillStyle = '#fef08a';
      ctx.fillRect(-0.3 * scale, -0.55 * scale, 0.6 * scale, 1.1 * scale);
    }

    // Headlights at dusk/night
    if (palette.isDark || palette.modeName === 'sunset') {
      ctx.fillStyle = 'rgba(254, 249, 195, 0.28)';
      ctx.beginPath();
      ctx.moveTo(halfL, -halfW * 0.5);
      ctx.lineTo(halfL + len * 0.8, -halfW * 1.1);
      ctx.lineTo(halfL + len * 0.8, halfW * 1.1);
      ctx.lineTo(halfL, halfW * 0.5);
      ctx.closePath();
      ctx.fill();
    }

    // Brake / tail lights
    ctx.fillStyle = v.braking ? '#ff2d55' : '#dc2626';
    const tailR = (v.braking ? 0.38 : 0.25) * scale;
    ctx.beginPath();
    ctx.arc(-halfL + 0.2 * scale, -halfW * 0.55, tailR, 0, Math.PI * 2);
    ctx.arc(-halfL + 0.2 * scale, halfW * 0.55, tailR, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
  }
}
