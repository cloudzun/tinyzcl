import type { PedestrianAgent, WeatherApiResponse, WorldPalette } from '../types/bus';

/**
 * Draw miniature commuters & students inside the Y-flipped world transform (`ctx.scale(zoom, -zoom)`).
 * Follows TinyAOH Iron Law 1: translate(p.x, p.y) -> scale(1, -1).
 */
export function drawPedestrians(
  ctx: CanvasRenderingContext2D,
  pedestrians: PedestrianAgent[],
  palette: WorldPalette,
  weather: WeatherApiResponse,
  zoom: number,
): void {
  if (pedestrians.length === 0) return;

  const isRaining = weather.condition === 'RAIN' || weather.condition === 'STORM';
  // Readable miniature scale at overview zoom while staying proportional when zoomed in
  const s = Math.min(7.5, Math.max(0.95, 5.2 / Math.max(zoom, 0.08)));

  for (const p of pedestrians) {
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.scale(1, -1);

    const stride = p.isWalking ? Math.sin(p.phase) * 1.45 * s : 0;

    // Ground shadow
    ctx.fillStyle = 'rgba(2, 6, 23, 0.28)';
    ctx.beginPath();
    ctx.ellipse(0.35 * s, 1.3 * s, 1.8 * s, 0.8 * s, 0, 0, Math.PI * 2);
    ctx.fill();

    // Subtle emerald boarding cue
    if (p.state === 'BOARDING') {
      ctx.strokeStyle = 'rgba(16, 185, 129, 0.85)';
      ctx.lineWidth = 1.1 / Math.max(zoom, 0.08);
      ctx.beginPath();
      ctx.arc(0, -0.6 * s, 3.2 * s, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Animated stepping feet
    ctx.fillStyle = '#0f172a';
    ctx.beginPath();
    ctx.arc(-0.75 * s + stride * 0.6, 0.9 * s, 0.65 * s, 0, Math.PI * 2);
    ctx.arc(0.75 * s - stride * 0.6, 0.9 * s, 0.65 * s, 0, Math.PI * 2);
    ctx.fill();

    // Student backpack (behind torso)
    if (p.backpackColor) {
      ctx.fillStyle = p.backpackColor;
      ctx.fillRect(-1.45 * s, -1.55 * s, 2.9 * s, 1.8 * s);
    }

    // Torso / school uniform
    ctx.fillStyle = p.shirtColor;
    ctx.strokeStyle = palette.isDark ? 'rgba(248, 250, 252, 0.55)' : 'rgba(15, 23, 42, 0.55)';
    ctx.lineWidth = 0.65 / Math.max(zoom, 0.08);
    ctx.beginPath();
    ctx.roundRect(-1.3 * s, -1.7 * s, 2.6 * s, 2.25 * s, 0.65 * s);
    ctx.fill();
    ctx.stroke();

    // Head
    ctx.fillStyle = '#fde68a';
    ctx.beginPath();
    ctx.arc(0, -2.55 * s, 1.05 * s, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Hair cap
    ctx.fillStyle = '#1e293b';
    ctx.beginPath();
    ctx.arc(0, -2.85 * s, 1.02 * s, Math.PI, Math.PI * 2);
    ctx.fill();

    // Tiny umbrella during rain/storm
    if (isRaining) {
      ctx.fillStyle = p.role === 'student' ? '#38bdf8' : '#f59e0b';
      ctx.beginPath();
      ctx.arc(0, -3.4 * s, 2.2 * s, Math.PI, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();
  }
}
