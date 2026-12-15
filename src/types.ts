export type Weather = "clear" | "rain" | "snow";

export interface GeoPoint {
  lat: number;
  lon: number;
}

export interface BuildingFeature {
  id: string;
  outline: GeoPoint[];
  levels?: number;
  kind?: string;
}

export interface RoadFeature {
  id: string;
  path: GeoPoint[];
  highway: string;
  name?: string;
  oneway?: boolean;
}

export interface AreaFeature {
  id: string;
  outline: GeoPoint[];
  kind: "park" | "garden" | "wood" | "grass";
  name?: string;
}

export interface WaterFeature {
  id: string;
  outline: GeoPoint[];
  kind: "water";
  name?: string;
}

export interface WaterwayFeature {
  id: string;
  path: GeoPoint[];
  kind: string;
  name?: string;
}

export interface MapBlockData {
  center: GeoPoint;
  radius: number;
  name: string;
  buildings: BuildingFeature[];
  roads: RoadFeature[];
  greenAreas: AreaFeature[];
  waterAreas: WaterFeature[];
  waterways: WaterwayFeature[];
  source: "openstreetmap" | "fictional";
  fetchedAt?: string;
}

export interface BlockStats {
  buildings: number;
  roads: number;
  trees: number;
  cars: number;
}

export interface PlaceSuggestion {
  id: string;
  name: string;
  detail: string;
  lat: number;
  lon: number;
  palette: string;
}
