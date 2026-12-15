import type { GeoPoint } from "../types";

export interface LocalPoint {
  x: number;
  z: number;
}

export function toLocalMeters(
  center: GeoPoint,
  point: GeoPoint,
): LocalPoint {
  const cosLat = Math.max(0.2, Math.cos((center.lat * Math.PI) / 180));
  return {
    x: (point.lon - center.lon) * 111_320 * cosLat,
    z: (point.lat - center.lat) * 111_320,
  };
}

export function polygonArea(points: LocalPoint[]): number {
  let area = 0;
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index];
    const next = points[(index + 1) % points.length];
    area += current.x * next.z - next.x * current.z;
  }
  return Math.abs(area) / 2;
}

export function pointInPolygon(
  x: number,
  z: number,
  polygon: LocalPoint[],
): boolean {
  let inside = false;
  for (
    let currentIndex = 0, previousIndex = polygon.length - 1;
    currentIndex < polygon.length;
    previousIndex = currentIndex, currentIndex += 1
  ) {
    const current = polygon[currentIndex];
    const previous = polygon[previousIndex];
    const crosses =
      current.z > z !== previous.z > z &&
      x <
        ((previous.x - current.x) * (z - current.z)) /
          (previous.z - current.z + Number.EPSILON) +
          current.x;
    if (crosses) inside = !inside;
  }
  return inside;
}

export function distance(x: number, z: number): number {
  return Math.hypot(x, z);
}
