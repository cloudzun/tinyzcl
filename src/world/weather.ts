import type { TimeOfDayMode, WeatherCondition, WorldPalette } from '../types/bus';

const PALETTES: Record<'day' | 'dawn' | 'sunset' | 'night', WorldPalette> = {
  day: {
    modeName: 'day',
    isDark: false,
    landBg: '#E6ECE4',
    parkBg: '#C8DDBF',
    waterBg: '#B7D5EA',
    waterStroke: '#7FA9C8',
    buildingBg: '#DCE4EC',
    buildingStroke: '#94A3B8',
    homeHighlightBg: '#DBEAFE',
    homeHighlightStroke: '#3B82F6',
    schoolHighlightBg: '#FEF3C7',
    schoolHighlightStroke: '#D97706',
    roadPrimaryBg: '#8E9BAE',
    roadSecondaryBg: '#A6B3C2',
    roadMinorBg: '#C8D1DC',
    roadLine: 'rgba(255, 255, 255, 0.72)',
    walkPath: '#10B981',
    stopFill: '#FFFFFF',
    stopStroke: '#334155',
    labelText: '#0F172A',
    mutedText: '#475569',
    pillBg: 'rgba(255, 255, 255, 0.90)',
    pillBorder: 'rgba(15, 23, 42, 0.16)',
    ambientTint: 'rgba(255, 255, 255, 0)',
  },
  dawn: {
    modeName: 'dawn',
    isDark: false,
    landBg: '#CFD8E3',
    parkBg: '#BED1C9',
    waterBg: '#A6C0D6',
    waterStroke: '#7A9CB8',
    buildingBg: '#C0CCD8',
    buildingStroke: '#9BA9B8',
    homeHighlightBg: '#DBEAFE',
    homeHighlightStroke: '#2563EB',
    schoolHighlightBg: '#FDE68A',
    schoolHighlightStroke: '#D97706',
    roadPrimaryBg: '#AEB9C7',
    roadSecondaryBg: '#BCC7D4',
    roadMinorBg: '#C6D0DC',
    roadLine: '#64748B',
    walkPath: '#059669',
    stopFill: '#F8FAFC',
    stopStroke: '#1E293B',
    labelText: '#0F172A',
    mutedText: '#334155',
    pillBg: 'rgba(248, 250, 252, 0.88)',
    pillBorder: 'rgba(15, 23, 42, 0.20)',
    ambientTint: 'rgba(251, 191, 146, 0.14)',
  },
  sunset: {
    modeName: 'sunset',
    isDark: false,
    landBg: '#CFC0BE',
    parkBg: '#B8C0B0',
    waterBg: '#9BAEC2',
    waterStroke: '#77889E',
    buildingBg: '#C0B0AF',
    buildingStroke: '#9E8D8D',
    homeHighlightBg: '#DCE4F4',
    homeHighlightStroke: '#4F46E5',
    schoolHighlightBg: '#FDE2B8',
    schoolHighlightStroke: '#EA580C',
    roadPrimaryBg: '#A99B9D',
    roadSecondaryBg: '#B6A8A9',
    roadMinorBg: '#C2B4B4',
    roadLine: '#6E6166',
    walkPath: '#0D9488',
    stopFill: '#FFF7ED',
    stopStroke: '#431407',
    labelText: '#1E1B24',
    mutedText: '#4A3F47',
    pillBg: 'rgba(255, 247, 237, 0.88)',
    pillBorder: 'rgba(120, 53, 15, 0.22)',
    ambientTint: 'rgba(249, 115, 22, 0.15)',
  },
  night: {
    modeName: 'night',
    isDark: true,
    landBg: '#0B1220',
    parkBg: '#10221E',
    waterBg: '#0F2236',
    waterStroke: '#1D3C5C',
    buildingBg: '#182436',
    buildingStroke: '#2E3F5B',
    homeHighlightBg: 'rgba(37, 99, 235, 0.28)',
    homeHighlightStroke: '#60A5FA',
    schoolHighlightBg: 'rgba(217, 119, 6, 0.28)',
    schoolHighlightStroke: '#FBBF24',
    roadPrimaryBg: '#1D293B',
    roadSecondaryBg: '#162030',
    roadMinorBg: '#111927',
    roadLine: 'rgba(226, 232, 240, 0.36)',
    walkPath: '#34D399',
    stopFill: '#0F172A',
    stopStroke: '#94A3B8',
    labelText: '#E2E8F0',
    mutedText: '#94A3B8',
    pillBg: 'rgba(15, 23, 42, 0.88)',
    pillBorder: 'rgba(148, 163, 184, 0.28)',
    ambientTint: 'rgba(8, 14, 30, 0.18)',
  },
};

/**
 * Resolve the architectural slate/amber/indigo world palette for a time-of-day mode
 * and Shanghai local hour (0..24).
 */
export function resolveWorldPalette(timeMode: TimeOfDayMode, shanghaiHour: number): WorldPalette {
  if (timeMode === 'day') return PALETTES.day;
  if (timeMode === 'sunset') return PALETTES.sunset;
  if (timeMode === 'night') return PALETTES.night;

  const h = Number.isFinite(shanghaiHour) ? ((shanghaiHour % 24) + 24) % 24 : 12;
  if (h >= 5.5 && h < 7.5) return PALETTES.dawn;
  if (h >= 7.5 && h < 17.0) return PALETTES.day;
  if (h >= 17.0 && h < 19.0) return PALETTES.sunset;
  return PALETTES.night;
}

/**
 * Map an Open-Meteo WMO weather interpretation code into TinyZCL's weather condition and Chinese label.
 */
export function mapWmoToCondition(code: number): { condition: WeatherCondition; label: string } {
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
