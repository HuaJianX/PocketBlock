import { VectorTile } from "@mapbox/vector-tile";
import { PbfReader } from "pbf";
import { distance, polygonArea, toLocalMeters } from "./geo";
import type {
  AreaFeature,
  BuildingFeature,
  GeoPoint,
  MapBlockData,
  RoadFeature,
  WaterFeature,
  WaterwayFeature,
} from "../types";

interface OverpassPoint {
  lat: number;
  lon: number;
}

interface OverpassElement {
  type: "node" | "way" | "relation";
  id: number;
  geometry?: OverpassPoint[];
  tags?: Record<string, string>;
}

interface OverpassResponse {
  elements?: OverpassElement[];
}

interface TileManifest {
  tiles?: string[];
}

type GeoPosition = [number, number];

interface VectorGeometry {
  type: string;
  coordinates: unknown;
}

const ENDPOINTS = [
  "https://overpass.private.coffee/api/interpreter",
  "https://overpass-api.de/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
];

const VECTOR_MANIFEST = "https://tiles.openfreemap.org/planet";

const ROAD_PATTERN =
  "^(residential|service|living_street|pedestrian|tertiary|secondary)$";

function overpassQuery(lat: number, lon: number): string {
  const around = `around:245,${lat.toFixed(6)},${lon.toFixed(6)}`;
  return `[out:json][timeout:18];
(
  way(${around})["building"];
  way(${around})["highway"~"${ROAD_PATTERN}"];
  way(${around})["leisure"~"^(park|garden|playground)$"];
  way(${around})["landuse"~"^(grass|forest|recreation_ground|village_green)$"];
  way(${around})["natural"~"^(water|wood|scrub)$"];
  way(${around})["waterway"~"^(river|canal|stream)$"];
);
out tags geom;`;
}

async function requestOverpass(
  endpoint: string,
  query: string,
  signal?: AbortSignal,
): Promise<OverpassResponse> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 10_000);
  const abort = () => controller.abort();
  signal?.addEventListener("abort", abort, { once: true });

  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
      },
      body: new URLSearchParams({ data: query }),
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`Overpass returned ${response.status}`);
    }
    const payload = (await response.json()) as OverpassResponse;
    if (!payload.elements?.length) {
      throw new Error("The map returned no geometry");
    }
    return payload;
  } finally {
    window.clearTimeout(timeout);
    signal?.removeEventListener("abort", abort);
  }
}

function cleanPoints(points: OverpassPoint[] | undefined): GeoPoint[] {
  return (points ?? []).map(({ lat, lon }) => ({ lat, lon }));
}

function parseLevels(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const parsed = Number.parseFloat(value.replace(",", "."));
  return Number.isFinite(parsed) ? Math.min(8, Math.max(1, parsed)) : undefined;
}

function finalizeBlock(
  center: GeoPoint,
  name: string,
  rawBuildings: BuildingFeature[],
  rawRoads: RoadFeature[],
  greenAreas: AreaFeature[],
  waterAreas: WaterFeature[],
  waterways: WaterwayFeature[],
): MapBlockData {
  const buildings = rawBuildings
    .map((building) => {
      const { x, z, projected } = centroid(building.outline, center);
      return {
        building,
        distance: distance(x, z),
        area: polygonArea(projected),
      };
    })
    .filter((item) => item.area > 22 && item.distance < 292)
    .sort((a, b) => a.distance - b.distance || b.area - a.area)
    .slice(0, 340)
    .map((item) => item.building);

  const roads = rawRoads
    .map((road) => ({
      ...road,
      path: clipLineToBox(road.path, center, 294),
    }))
    .filter((road) => road.path.length >= 2)
    .slice(0, 210);

  if (buildings.length < 6 || roads.length < 2) {
    throw new Error("Not enough map geometry to build this block");
  }

  return {
    center,
    radius: 245,
    name,
    buildings,
    roads,
    greenAreas,
    waterAreas,
    waterways,
    source: "openstreetmap",
    fetchedAt: new Date().toISOString(),
  };
}

function clipSegmentToBox(
  start: { x: number; z: number },
  end: { x: number; z: number },
  limit: number,
): [{ x: number; z: number }, { x: number; z: number }] | undefined {
  const dx = end.x - start.x;
  const dz = end.z - start.z;
  let minimum = 0;
  let maximum = 1;
  const boundaries = [
    [-dx, start.x + limit],
    [dx, limit - start.x],
    [-dz, start.z + limit],
    [dz, limit - start.z],
  ];
  for (const [p, q] of boundaries) {
    if (Math.abs(p) < 1e-9) {
      if (q < 0) return undefined;
      continue;
    }
    const ratio = q / p;
    if (p < 0) {
      if (ratio > maximum) return undefined;
      minimum = Math.max(minimum, ratio);
    } else {
      if (ratio < minimum) return undefined;
      maximum = Math.min(maximum, ratio);
    }
  }
  return [
    { x: start.x + minimum * dx, z: start.z + minimum * dz },
    { x: start.x + maximum * dx, z: start.z + maximum * dz },
  ];
}

function localToGeo(center: GeoPoint, x: number, z: number): GeoPoint {
  const cosLat = Math.max(0.2, Math.cos((center.lat * Math.PI) / 180));
  return {
    lat: center.lat + z / 111_320,
    lon: center.lon + x / (111_320 * cosLat),
  };
}

function clipLineToBox(
  path: GeoPoint[],
  center: GeoPoint,
  limit: number,
): GeoPoint[] {
  const projected = path.map((point) => toLocalMeters(center, point));
  const pieces: GeoPoint[][] = [];
  let current: GeoPoint[] = [];
  for (let index = 0; index < projected.length - 1; index += 1) {
    const clipped = clipSegmentToBox(
      projected[index],
      projected[index + 1],
      limit,
    );
    if (!clipped) {
      if (current.length > 1) pieces.push(current);
      current = [];
      continue;
    }
    const [start, end] = clipped;
    const startPoint = localToGeo(center, start.x, start.z);
    const endPoint = localToGeo(center, end.x, end.z);
    if (current.length === 0) current.push(startPoint);
    current.push(endPoint);
    const touchesEnd = Math.abs(end.x - projected[index + 1].x) < 0.01 &&
      Math.abs(end.z - projected[index + 1].z) < 0.01;
    if (!touchesEnd) {
      if (current.length > 1) pieces.push(current);
      current = [];
    }
  }
  if (current.length > 1) pieces.push(current);
  return pieces.sort((a, b) => b.length - a.length)[0] ?? [];
}

function positionsToPoints(coordinates: unknown): GeoPoint[] {
  if (!Array.isArray(coordinates)) return [];
  return coordinates
    .filter(
      (position): position is GeoPosition =>
        Array.isArray(position) &&
        position.length >= 2 &&
        Number.isFinite(position[0]) &&
        Number.isFinite(position[1]),
    )
    .map(([lon, lat]) => ({ lat, lon }));
}

function polygonOutlines(geometry: VectorGeometry): GeoPoint[][] {
  if (geometry.type === "Polygon") {
    const coordinates = geometry.coordinates as unknown[];
    return [positionsToPoints(coordinates?.[0])];
  }
  if (geometry.type === "MultiPolygon") {
    const coordinates = geometry.coordinates as unknown[][];
    return coordinates
      .map((polygon) => positionsToPoints(polygon?.[0]))
      .filter((outline) => outline.length >= 3);
  }
  return [];
}

function linePaths(geometry: VectorGeometry): GeoPoint[][] {
  if (geometry.type === "LineString") {
    return [positionsToPoints(geometry.coordinates)];
  }
  if (geometry.type === "MultiLineString") {
    return (geometry.coordinates as unknown[])
      .map((line) => positionsToPoints(line))
      .filter((path) => path.length >= 2);
  }
  return [];
}

function centroid(points: GeoPoint[], center: GeoPoint) {
  const projected = points.map((point) => toLocalMeters(center, point));
  const count = Math.max(1, projected.length);
  return {
    x: projected.reduce((sum, point) => sum + point.x, 0) / count,
    z: projected.reduce((sum, point) => sum + point.z, 0) / count,
    projected,
  };
}

async function fetchOverpassBlock(
  center: GeoPoint,
  name: string,
  signal?: AbortSignal,
): Promise<MapBlockData> {
  const query = overpassQuery(center.lat, center.lon);
  const payload = await Promise.any(
    ENDPOINTS.map((endpoint) => requestOverpass(endpoint, query, signal)),
  );

  const seen = new Set<string>();
  const rawBuildings: BuildingFeature[] = [];
  const roads: RoadFeature[] = [];
  const greenAreas: AreaFeature[] = [];
  const waterAreas: WaterFeature[] = [];
  const waterways: WaterwayFeature[] = [];

  for (const element of payload.elements ?? []) {
    const key = `${element.type}:${element.id}`;
    if (seen.has(key) || element.type !== "way" || !element.geometry) continue;
    seen.add(key);

    const tags = element.tags ?? {};
    const points = cleanPoints(element.geometry);
    const id = `osm-${element.id}`;

    if (tags.building && points.length >= 3) {
      const projected = points.map((point) => toLocalMeters(center, point));
      const area = polygonArea(projected);
      if (area > 18) {
        rawBuildings.push({
          id,
          outline: points,
          levels: parseLevels(tags["building:levels"] ?? tags.levels),
          kind: tags.building,
        });
      }
      continue;
    }

    if (tags.highway && points.length >= 2) {
      if (tags.tunnel === "yes" || tags.covered === "yes") continue;
      roads.push({
        id,
        path: points,
        highway: tags.highway,
        name: tags.name,
        oneway: tags.oneway === "yes",
      });
      continue;
    }

    if (tags.waterway && points.length >= 2) {
      waterways.push({
        id,
        path: points,
        kind: tags.waterway,
        name: tags.name,
      });
      continue;
    }

    if (points.length < 3) continue;
    if (tags.natural === "water" || tags.water) {
      waterAreas.push({
        id,
        outline: points,
        kind: "water",
        name: tags.name,
      });
    } else if (tags.leisure || tags.landuse || tags.natural) {
      const kind =
        tags.natural === "wood" || tags.natural === "scrub"
          ? "wood"
          : tags.landuse === "grass" || tags.landuse === "village_green"
            ? "grass"
            : tags.leisure === "garden"
              ? "garden"
              : "park";
      greenAreas.push({
        id,
        outline: points,
        kind,
        name: tags.name,
      });
    }
  }

  return finalizeBlock(
    center,
    name,
    rawBuildings,
    roads,
    greenAreas,
    waterAreas,
    waterways,
  );
}

function tileCoordinate(
  latitude: number,
  longitude: number,
  zoom: number,
): { x: number; y: number; count: number } {
  const count = 2 ** zoom;
  const latitudeRadians = (latitude * Math.PI) / 180;
  const x = Math.floor(((longitude + 180) / 360) * count);
  const y = Math.floor(
    ((1 -
      Math.asinh(Math.tan(latitudeRadians)) / Math.PI) /
      2) *
      count,
  );
  return {
    x: ((x % count) + count) % count,
    y: Math.min(count - 1, Math.max(0, y)),
    count,
  };
}

async function fetchResource(
  url: string,
  signal: AbortSignal | undefined,
  timeoutMilliseconds: number,
): Promise<Response> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), timeoutMilliseconds);
  const abort = () => controller.abort();
  signal?.addEventListener("abort", abort, { once: true });
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) {
      throw new Error(`Map resource returned ${response.status}`);
    }
    return response;
  } finally {
    window.clearTimeout(timeout);
    signal?.removeEventListener("abort", abort);
  }
}

async function fetchVectorBlock(
  center: GeoPoint,
  name: string,
  signal?: AbortSignal,
): Promise<MapBlockData> {
  const manifestResponse = await fetchResource(
    VECTOR_MANIFEST,
    signal,
    8000,
  );
  const manifest = (await manifestResponse.json()) as TileManifest;
  const template = manifest.tiles?.[0];
  if (!template) throw new Error("Vector map manifest has no tiles");

  const zoom = 14;
  const coordinate = tileCoordinate(center.lat, center.lon, zoom);
  const tileRequests: Array<{
    x: number;
    y: number;
    promise: Promise<ArrayBuffer>;
  }> = [];
  for (let offsetX = -1; offsetX <= 1; offsetX += 1) {
    for (let offsetY = -1; offsetY <= 1; offsetY += 1) {
      const x = (coordinate.x + offsetX + coordinate.count) % coordinate.count;
      const y = Math.min(coordinate.count - 1, Math.max(0, coordinate.y + offsetY));
      const url = template
        .replace("{z}", String(zoom))
        .replace("{x}", String(x))
        .replace("{y}", String(y));
      tileRequests.push({
        x,
        y,
        promise: fetchResource(url, signal, 12_000).then((response) =>
          response.arrayBuffer(),
        ),
      });
    }
  }
  const tiles = await Promise.all(
    tileRequests.map(async (request) => ({
      x: request.x,
      y: request.y,
      data: await request.promise,
    })),
  );
  const rawBuildings: BuildingFeature[] = [];
  const roads: RoadFeature[] = [];
  const greenAreas: AreaFeature[] = [];
  const waterAreas: WaterFeature[] = [];
  const waterways: WaterwayFeature[] = [];

  for (const request of tiles) {
    const tile = new VectorTile(new PbfReader(new Uint8Array(request.data)));
    const buildingLayer = tile.layers.building;
    if (buildingLayer) {
      for (let index = 0; index < buildingLayer.length; index += 1) {
        const feature = buildingLayer.feature(index);
        const geometry = feature.toGeoJSON(request.x, request.y, zoom)
          .geometry as VectorGeometry | null;
        if (!geometry) continue;
        const renderHeight = Number(feature.properties.render_height);
        const levels =
          Number.isFinite(renderHeight) && renderHeight > 0
            ? renderHeight / 3.25
            : undefined;
        polygonOutlines(geometry).forEach((outline, polygonIndex) => {
          rawBuildings.push({
            id: `vector-${zoom}-${request.x}-${request.y}-b-${index}-${polygonIndex}`,
            outline,
            levels,
            kind: "building",
          });
        });
      }
    }

    const roadClasses: Record<string, string> = {
      motorway: "secondary",
      trunk: "secondary",
      primary: "secondary",
      secondary: "secondary",
      tertiary: "tertiary",
      minor: "residential",
      residential: "residential",
      living_street: "residential",
      service: "service",
      pedestrian: "pedestrian",
    };
    const transportationLayer = tile.layers.transportation;
    if (transportationLayer) {
      for (let index = 0; index < transportationLayer.length; index += 1) {
        const feature = transportationLayer.feature(index);
        const properties = feature.properties;
        const mappedClass = roadClasses[String(properties.class ?? "")];
        if (!mappedClass || properties.brunnel === "tunnel") continue;
        const geometry = feature.toGeoJSON(request.x, request.y, zoom)
          .geometry as VectorGeometry | null;
        if (!geometry) continue;
        linePaths(geometry).forEach((path, lineIndex) => {
          roads.push({
            id: `vector-${zoom}-${request.x}-${request.y}-r-${index}-${lineIndex}`,
            path,
            highway: mappedClass,
          });
        });
      }
    }

    const parkLayer = tile.layers.park;
    if (parkLayer) {
      for (let index = 0; index < parkLayer.length; index += 1) {
        const feature = parkLayer.feature(index);
        const geometry = feature.toGeoJSON(request.x, request.y, zoom)
          .geometry as VectorGeometry | null;
        if (!geometry) continue;
        polygonOutlines(geometry).forEach((outline, polygonIndex) => {
          greenAreas.push({
            id: `vector-${zoom}-${request.x}-${request.y}-p-${index}-${polygonIndex}`,
            outline,
            kind: String(feature.properties.class ?? "") === "garden" ? "garden" : "park",
          });
        });
      }
    }

    for (const layerName of ["landcover", "landuse"]) {
      const layer = tile.layers[layerName];
      if (!layer) continue;
      for (let index = 0; index < layer.length; index += 1) {
        const feature = layer.feature(index);
        const category = String(feature.properties.class ?? "");
        const kind =
          category === "wood" || category === "forest"
            ? "wood"
            : ["grass", "recreation_ground", "pitch", "cemetery"].includes(category)
              ? "grass"
              : ["garden"].includes(category)
                ? "garden"
                : undefined;
        if (!kind) continue;
        const geometry = feature.toGeoJSON(request.x, request.y, zoom)
          .geometry as VectorGeometry | null;
        if (!geometry) continue;
        polygonOutlines(geometry).forEach((outline, polygonIndex) => {
          greenAreas.push({
            id: `vector-${zoom}-${request.x}-${request.y}-${layerName}-${index}-${polygonIndex}`,
            outline,
            kind,
          });
        });
      }
    }

    const waterLayer = tile.layers.water;
    if (waterLayer) {
      for (let index = 0; index < waterLayer.length; index += 1) {
        const feature = waterLayer.feature(index);
        const geometry = feature.toGeoJSON(request.x, request.y, zoom)
          .geometry as VectorGeometry | null;
        if (!geometry) continue;
        polygonOutlines(geometry).forEach((outline, polygonIndex) => {
          waterAreas.push({
            id: `vector-${zoom}-${request.x}-${request.y}-w-${index}-${polygonIndex}`,
            outline,
            kind: "water",
          });
        });
      }
    }

    const waterwayLayer = tile.layers.waterway;
    if (waterwayLayer) {
      for (let index = 0; index < waterwayLayer.length; index += 1) {
        const feature = waterwayLayer.feature(index);
        const geometry = feature.toGeoJSON(request.x, request.y, zoom)
          .geometry as VectorGeometry | null;
        if (!geometry) continue;
        linePaths(geometry).forEach((path, lineIndex) => {
          waterways.push({
            id: `vector-${zoom}-${request.x}-${request.y}-ww-${index}-${lineIndex}`,
            path,
            kind: String(feature.properties.class ?? "stream"),
          });
        });
      }
    }
  }

  const relevantGreenAreas = greenAreas
    .map((area) => {
      const { x, z } = centroid(area.outline, center);
      return { area, distance: distance(x, z) };
    })
    .filter((item) => item.distance < 360)
    .map((item) => item.area)
    .slice(0, 80);
  const relevantWaterAreas = waterAreas
    .map((area) => {
      const { x, z } = centroid(area.outline, center);
      return { area, distance: distance(x, z) };
    })
    .filter((item) => item.distance < 400)
    .map((item) => item.area)
    .slice(0, 35);
  const relevantWaterways = waterways
    .map((waterway) => ({
      ...waterway,
      path: clipLineToBox(waterway.path, center, 300),
    }))
    .filter((waterway) => waterway.path.length >= 2)
    .slice(0, 35);

  return finalizeBlock(
    center,
    name,
    rawBuildings,
    roads,
    relevantGreenAreas,
    relevantWaterAreas,
    relevantWaterways,
  );
}

export async function fetchOsmBlock(
  center: GeoPoint,
  name: string,
  signal?: AbortSignal,
): Promise<MapBlockData> {
  try {
    return await fetchVectorBlock(center, name, signal);
  } catch (vectorError) {
    if (signal?.aborted) throw vectorError;
    return fetchOverpassBlock(center, name, signal);
  }
}
