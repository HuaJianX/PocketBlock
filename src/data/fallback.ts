import type {
  AreaFeature,
  BuildingFeature,
  GeoPoint,
  MapBlockData,
  RoadFeature,
  WaterFeature,
  WaterwayFeature,
} from "../types";

function hashString(value: string): number {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function seededRandom(seed: number): () => number {
  let state = seed || 1;
  return () => {
    state += 0x6d2b79f5;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function localPoint(center: GeoPoint, x: number, z: number): GeoPoint {
  const lat = center.lat + z / 111_320;
  const cosLat = Math.max(0.2, Math.cos((center.lat * Math.PI) / 180));
  const lon = center.lon + x / (111_320 * cosLat);
  return { lat, lon };
}

function rectangle(
  center: GeoPoint,
  cx: number,
  cz: number,
  width: number,
  depth: number,
  angle: number,
  inset = 0,
): GeoPoint[] {
  const halfWidth = width / 2 - inset;
  const halfDepth = depth / 2 - inset;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return [
    [-halfWidth, -halfDepth],
    [halfWidth, -halfDepth],
    [halfWidth, halfDepth],
    [-halfWidth, halfDepth],
  ].map(([x, z]) =>
    localPoint(center, cx + x * cos - z * sin, cz + x * sin + z * cos),
  );
}

function circlePolygon(
  center: GeoPoint,
  cx: number,
  cz: number,
  radius: number,
  steps = 20,
): GeoPoint[] {
  return Array.from({ length: steps }, (_, index) => {
    const angle = (index / steps) * Math.PI * 2;
    return localPoint(
      center,
      cx + Math.cos(angle) * radius,
      cz + Math.sin(angle) * radius * 0.72,
    );
  });
}

export function generateFallbackBlock(
  center: GeoPoint,
  name: string,
): MapBlockData {
  const random = seededRandom(hashString(`${center.lat.toFixed(4)}:${center.lon.toFixed(4)}:${name}`));
  const xRoads = [-218, -112, -4, 106, 218];
  const zRoads = [-220, -112, 0, 112, 220];
  const roads: RoadFeature[] = [];
  const greenAreas: AreaFeature[] = [];
  const buildings: BuildingFeature[] = [];
  const waterAreas: WaterFeature[] = [];
  const waterways: WaterwayFeature[] = [];

  xRoads.forEach((x, index) => {
    const wobble = (random() - 0.5) * 16;
    roads.push({
      id: `fallback-road-ns-${index}`,
      highway: index === 2 ? "tertiary" : "residential",
      path: [
        localPoint(center, x + wobble * 0.3, -290),
        localPoint(center, x - wobble, -120),
        localPoint(center, x + wobble, 45),
        localPoint(center, x - wobble * 0.4, 290),
      ],
    });
  });

  zRoads.forEach((z, index) => {
    const wobble = (random() - 0.5) * 14;
    roads.push({
      id: `fallback-road-ew-${index}`,
      highway: index === 2 ? "secondary" : "residential",
      path: [
        localPoint(center, -290, z - wobble * 0.2),
        localPoint(center, -85, z + wobble),
        localPoint(center, 92, z - wobble),
        localPoint(center, 290, z + wobble * 0.3),
      ],
    });
  });

  const parkCells = new Set(["1-2", "3-1"]);
  const waterCell = "3-2";
  let buildingIndex = 0;

  for (let xi = 0; xi < xRoads.length - 1; xi += 1) {
    for (let zi = 0; zi < zRoads.length - 1; zi += 1) {
      const west = xRoads[xi] + 15;
      const east = xRoads[xi + 1] - 15;
      const south = zRoads[zi] + 15;
      const north = zRoads[zi + 1] - 15;
      const midX = (west + east) / 2;
      const midZ = (south + north) / 2;
      const cellKey = `${xi}-${zi}`;

      if (parkCells.has(cellKey)) {
        greenAreas.push({
          id: `fallback-park-${cellKey}`,
          kind: random() > 0.5 ? "garden" : "park",
          outline: rectangle(
            center,
            midX,
            midZ,
            east - west - 8,
            north - south - 8,
            (random() - 0.5) * 0.08,
          ),
        });
        continue;
      }

      if (cellKey === waterCell) {
        greenAreas.push({
          id: `fallback-park-${cellKey}`,
          kind: "park",
          outline: rectangle(
            center,
            midX,
            midZ,
            east - west - 8,
            north - south - 8,
            -0.03,
          ),
        });
        waterAreas.push({
          id: `fallback-pond-${cellKey}`,
          kind: "water",
          outline: circlePolygon(center, midX + 3, midZ, 27),
        });
        continue;
      }

      const quadrantWidth = (east - west) / 2;
      const quadrantDepth = (north - south) / 2;
      for (let qx = 0; qx < 2; qx += 1) {
        for (let qz = 0; qz < 2; qz += 1) {
          if (random() < 0.08) continue;
          const cx = west + quadrantWidth * (qx + 0.5) + (random() - 0.5) * 4;
          const cz = south + quadrantDepth * (qz + 0.5) + (random() - 0.5) * 4;
          const width = quadrantWidth - 9 - random() * 5;
          const depth = quadrantDepth - 9 - random() * 4;
          const angle = (random() - 0.5) * 0.11;
          buildings.push({
            id: `fallback-building-${buildingIndex}`,
            outline: rectangle(center, cx, cz, width, depth, angle),
            levels: 1 + Math.floor(random() * 3),
            kind: "residential",
          });
          buildingIndex += 1;
        }
      }
    }
  }

  const riverStart = localPoint(center, -330, -230);
  waterways.push({
    id: "fallback-canal",
    kind: "canal",
    path: [
      riverStart,
      localPoint(center, -210, -250),
      localPoint(center, -90, -245),
      localPoint(center, 20, -268),
      localPoint(center, 150, -260),
      localPoint(center, 320, -290),
    ],
  });

  return {
    center,
    radius: 280,
    name,
    buildings,
    roads,
    greenAreas,
    waterAreas,
    waterways,
    source: "fictional",
  };
}
