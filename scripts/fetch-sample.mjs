import { VectorTile } from "@mapbox/vector-tile";
import { PbfReader } from "pbf";
import { writeFile } from "node:fs/promises";

const center = { lat: 38.7123, lon: -9.1313 };
const name = "阿尔法玛, 里斯本";
const zoom = 14;
const limit = 294;
const manifestResponse = await fetch("https://tiles.openfreemap.org/planet");
const manifest = await manifestResponse.json();
const template = manifest.tiles[0];

function tileCoordinate(latitude, longitude) {
  const count = 2 ** zoom;
  const lat = (latitude * Math.PI) / 180;
  return {
    x: Math.floor(((longitude + 180) / 360) * count),
    y: Math.floor(
      ((1 - Math.asinh(Math.tan(lat)) / Math.PI) / 2) * count,
    ),
    count,
  };
}

function toLocal(point) {
  const cosLat = Math.max(0.2, Math.cos((center.lat * Math.PI) / 180));
  return {
    x: (point.lon - center.lon) * 111_320 * cosLat,
    z: (point.lat - center.lat) * 111_320,
  };
}

function toGeo(point) {
  const cosLat = Math.max(0.2, Math.cos((center.lat * Math.PI) / 180));
  return {
    lat: center.lat + point.z / 111_320,
    lon: center.lon + point.x / (111_320 * cosLat),
  };
}

function clipSegment(start, end) {
  const dx = end.x - start.x;
  const dz = end.z - start.z;
  let low = 0;
  let high = 1;
  for (const [p, q] of [
    [-dx, start.x + limit],
    [dx, limit - start.x],
    [-dz, start.z + limit],
    [dz, limit - start.z],
  ]) {
    if (Math.abs(p) < 1e-9) {
      if (q < 0) return undefined;
      continue;
    }
    const ratio = q / p;
    if (p < 0) {
      if (ratio > high) return undefined;
      low = Math.max(low, ratio);
    } else {
      if (ratio < low) return undefined;
      high = Math.min(high, ratio);
    }
  }
  return [
    { x: start.x + low * dx, z: start.z + low * dz },
    { x: end.x + high * dx, z: end.z + high * dz },
  ];
}

function clipLine(line) {
  const local = line.map(toLocal);
  let best = [];
  let current = [];
  for (let index = 0; index < local.length - 1; index += 1) {
    const segment = clipSegment(local[index], local[index + 1]);
    if (!segment) {
      if (current.length > best.length) best = current;
      current = [];
      continue;
    }
    if (!current.length) current.push(segment[0]);
    current.push(segment[1]);
  }
  if (current.length > best.length) best = current;
  return best.map(toGeo);
}

function positions(value) {
  return Array.isArray(value)
    ? value
        .filter((item) => Array.isArray(item) && item.length >= 2)
        .map(([lon, lat]) => ({ lat, lon }))
    : [];
}

function polygons(geometry) {
  if (geometry?.type === "Polygon") return [positions(geometry.coordinates?.[0])];
  if (geometry?.type === "MultiPolygon") {
    return geometry.coordinates
      .map((polygon) => positions(polygon?.[0]))
      .filter((outline) => outline.length >= 3);
  }
  return [];
}

function lines(geometry) {
  if (geometry?.type === "LineString") return [positions(geometry.coordinates)];
  if (geometry?.type === "MultiLineString") {
    return geometry.coordinates.map(positions).filter((line) => line.length >= 2);
  }
  return [];
}

function area(outline) {
  const projected = outline.map(toLocal);
  let sum = 0;
  projected.forEach((point, index) => {
    const next = projected[(index + 1) % projected.length];
    sum += point.x * next.z - next.x * point.z;
  });
  return Math.abs(sum) / 2;
}

const origin = tileCoordinate(center.lat, center.lon);
const tiles = [];
for (let dx = -1; dx <= 1; dx += 1) {
  for (let dy = -1; dy <= 1; dy += 1) {
    const x = (origin.x + dx + origin.count) % origin.count;
    const y = Math.max(0, Math.min(origin.count - 1, origin.y + dy));
    const url = template
      .replace("{z}", String(zoom))
      .replace("{x}", String(x))
      .replace("{y}", String(y));
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${response.status} for ${url}`);
    tiles.push({ x, y, data: await response.arrayBuffer() });
  }
}

const buildings = [];
const roads = [];
const greenAreas = [];
const waterAreas = [];
const waterways = [];
const roadClasses = {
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

for (const tileData of tiles) {
  const tile = new VectorTile(new PbfReader(new Uint8Array(tileData.data)));
  const buildingLayer = tile.layers.building;
  if (buildingLayer) {
    for (let index = 0; index < buildingLayer.length; index += 1) {
      const feature = buildingLayer.feature(index);
      const geometry = feature.toGeoJSON(tileData.x, tileData.y, zoom).geometry;
      polygons(geometry).forEach((outline, polygonIndex) => {
        if (area(outline) < 22) return;
        const local = outline.map(toLocal);
        const cx = local.reduce((sum, point) => sum + point.x, 0) / local.length;
        const cz = local.reduce((sum, point) => sum + point.z, 0) / local.length;
        if (Math.hypot(cx, cz) > 292) return;
        buildings.push({
          id: `osm-${tileData.x}-${tileData.y}-${index}-${polygonIndex}`,
          outline,
          levels: Number(feature.properties.render_height) > 0
            ? Number(feature.properties.render_height) / 3.25
            : undefined,
        });
      });
    }
  }

  const transportation = tile.layers.transportation;
  if (transportation) {
    for (let index = 0; index < transportation.length; index += 1) {
      const feature = transportation.feature(index);
      const highway = roadClasses[String(feature.properties.class ?? "")];
      if (!highway || feature.properties.brunnel === "tunnel") continue;
      const geometry = feature.toGeoJSON(tileData.x, tileData.y, zoom).geometry;
      lines(geometry).forEach((line, lineIndex) => {
        const path = clipLine(line);
        if (path.length >= 2) {
          roads.push({
            id: `osm-road-${tileData.x}-${tileData.y}-${index}-${lineIndex}`,
            highway,
            path,
          });
        }
      });
    }
  }

  for (const layerName of ["park", "landcover", "landuse"]) {
    const layer = tile.layers[layerName];
    if (!layer) continue;
    for (let index = 0; index < layer.length; index += 1) {
      const feature = layer.feature(index);
      const category = String(feature.properties.class ?? "");
      const kind =
        layerName === "park"
          ? category === "garden" ? "garden" : "park"
          : ["wood", "forest"].includes(category)
            ? "wood"
            : ["grass", "recreation_ground", "pitch", "cemetery"].includes(category)
              ? "grass"
              : undefined;
      if (!kind) continue;
      const geometry = feature.toGeoJSON(tileData.x, tileData.y, zoom).geometry;
      polygons(geometry).forEach((outline, polygonIndex) => {
        const local = outline.map(toLocal);
        const cx = local.reduce((sum, point) => sum + point.x, 0) / local.length;
        const cz = local.reduce((sum, point) => sum + point.z, 0) / local.length;
        if (Math.hypot(cx, cz) < 380) {
          greenAreas.push({
            id: `osm-green-${tileData.x}-${tileData.y}-${layerName}-${index}-${polygonIndex}`,
            outline,
            kind,
          });
        }
      });
    }
  }

  for (const [layerName, target] of [
    ["water", waterAreas],
    ["waterway", waterways],
  ]) {
    const layer = tile.layers[layerName];
    if (!layer) continue;
    for (let index = 0; index < layer.length; index += 1) {
      const feature = layer.feature(index);
      const geometry = feature.toGeoJSON(tileData.x, tileData.y, zoom).geometry;
      if (layerName === "water") {
        polygons(geometry).forEach((outline, polygonIndex) => {
          const local = outline.map(toLocal);
          const cx = local.reduce((sum, point) => sum + point.x, 0) / local.length;
          const cz = local.reduce((sum, point) => sum + point.z, 0) / local.length;
          if (Math.hypot(cx, cz) < 400) {
            target.push({
              id: `osm-water-${tileData.x}-${tileData.y}-${index}-${polygonIndex}`,
              outline,
              kind: "water",
            });
          }
        });
      } else {
        lines(geometry).forEach((line, lineIndex) => {
          const path = clipLine(line);
          if (path.length >= 2) {
            target.push({
              id: `osm-waterway-${tileData.x}-${tileData.y}-${index}-${lineIndex}`,
              path,
              kind: String(feature.properties.class ?? "stream"),
            });
          }
        });
      }
    }
  }
}

buildings.sort((a, b) => area(b.outline) - area(a.outline));
roads.sort((a, b) => {
  const rank = (highway) => ({ secondary: 3, tertiary: 2, residential: 1 })[highway] ?? 0;
  return rank(b.highway) - rank(a.highway);
});

const output = {
  center,
  radius: 245,
  name,
  buildings: buildings.slice(0, 280),
  roads: roads.slice(0, 180),
  greenAreas: greenAreas.slice(0, 70),
  waterAreas: waterAreas.slice(0, 25),
  waterways: waterways.slice(0, 25),
  source: "openstreetmap",
  fetchedAt: new Date().toISOString(),
};

const target = new URL("../src/data/sample-block.json", import.meta.url);
await writeFile(target, `${JSON.stringify(output)}\n`, "utf8");
console.log({
  buildings: output.buildings.length,
  roads: output.roads.length,
  greenAreas: output.greenAreas.length,
  waterAreas: output.waterAreas.length,
  waterways: output.waterways.length,
  bytes: Buffer.byteLength(JSON.stringify(output)),
});
