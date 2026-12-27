import type { WorldPoint } from '../types/bus';

export const ZCL_ORIGIN = { lat: 31.0745, lon: 121.3790 } as const;

const METERS_PER_DEG_LAT = 111_320;
const METERS_PER_DEG_LON = 111_320 * Math.cos((ZCL_ORIGIN.lat * Math.PI) / 180);

/**
 * Project WGS84 latitude/longitude into local Zhongchun Road corridor meters
 * (+x east, +y north) centered at ZCL_ORIGIN.
 */
export function latLonToWorld(lat: number, lon: number): WorldPoint {
  return {
    x: (lon - ZCL_ORIGIN.lon) * METERS_PER_DEG_LON,
    y: (lat - ZCL_ORIGIN.lat) * METERS_PER_DEG_LAT,
  };
}

/**
 * Inverse projection from local corridor meters back to WGS84 coordinates.
 */
export function worldToLatLon(x: number, y: number): { lat: number; lon: number } {
  return {
    lat: ZCL_ORIGIN.lat + y / METERS_PER_DEG_LAT,
    lon: ZCL_ORIGIN.lon + x / METERS_PER_DEG_LON,
  };
}
