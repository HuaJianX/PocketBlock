import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { pointInPolygon, toLocalMeters } from "../lib/geo";
import type {
  BlockStats,
  GeoPoint,
  MapBlockData,
  Weather,
} from "../types";

type LightPhase = "day" | "dusk" | "night";

interface Vehicle {
  group: THREE.Group;
  points: THREE.Vector3[];
  lengths: number[];
  distance: number;
  direction: 1 | -1;
  speed: number;
  totalLength: number;
  loop: boolean;
}

interface Cloud {
  group: THREE.Group;
  speed: number;
  offset: number;
}

interface SceneOptions {
  onStats?: (stats: BlockStats) => void;
}

const WALL_COLORS = [
  "#e88464",
  "#f0ba67",
  "#78b3a7",
  "#e6d2ad",
  "#d86870",
  "#84aebf",
  "#efa06e",
  "#aeb477",
  "#f0c187",
];

const ROOF_COLORS = ["#ad5949", "#bd684f", "#5e7d7b", "#cf7757"];
const CAR_COLORS = [
  "#ef6b5c",
  "#f2bd4f",
  "#2f8492",
  "#f2eee3",
  "#7f70c4",
  "#d95f83",
];
const TREE_COLORS = ["#4e8767", "#629a70", "#3d755f", "#7da56c"];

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

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function phaseForHour(hour: number): LightPhase {
  if (hour >= 6.4 && hour < 17.2) return "day";
  if ((hour >= 5.2 && hour < 6.4) || (hour >= 17.2 && hour < 19.6)) {
    return "dusk";
  }
  return "night";
}

function daylightForHour(hour: number): number {
  const sunHeight = Math.sin(((hour - 6) / 12) * Math.PI);
  return clamp((sunHeight + 0.08) / 0.92, 0, 1);
}

function shapeFromPoints(points: GeoPoint[], center: GeoPoint): THREE.Shape {
  const shape = new THREE.Shape();
  points.forEach((point, index) => {
    const local = toLocalMeters(center, point);
    if (index === 0) shape.moveTo(local.x, -local.z);
    else shape.lineTo(local.x, -local.z);
  });
  shape.closePath();
  return shape;
}

function createRibbonGeometry(
  points: Array<{ x: number; z: number }>,
  width: number,
): THREE.BufferGeometry {
  const vertices: number[] = [];
  const indices: number[] = [];
  const halfWidth = width / 2;

  points.forEach((point, index) => {
    const previous = points[Math.max(0, index - 1)];
    const next = points[Math.min(points.length - 1, index + 1)];
    let dx = next.x - previous.x;
    let dz = next.z - previous.z;
    const length = Math.hypot(dx, dz) || 1;
    dx /= length;
    dz /= length;
    const nx = -dz;
    const nz = dx;
    vertices.push(
      point.x + nx * halfWidth,
      0,
      point.z + nz * halfWidth,
      point.x - nx * halfWidth,
      0,
      point.z - nz * halfWidth,
    );
    if (index < points.length - 1) {
      const base = index * 2;
      indices.push(base, base + 2, base + 1, base + 2, base + 3, base + 1);
    }
  });

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    "position",
    new THREE.Float32BufferAttribute(vertices, 3),
  );
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

function createSlabGeometry(
  width: number,
  height: number,
  depth: number,
  radius: number,
): THREE.ExtrudeGeometry {
  const halfWidth = width / 2;
  const halfDepth = depth / 2;
  const shape = new THREE.Shape();
  shape.moveTo(-halfWidth + radius, -halfDepth);
  shape.lineTo(halfWidth - radius, -halfDepth);
  shape.quadraticCurveTo(halfWidth, -halfDepth, halfWidth, -halfDepth + radius);
  shape.lineTo(halfWidth, halfDepth - radius);
  shape.quadraticCurveTo(halfWidth, halfDepth, halfWidth - radius, halfDepth);
  shape.lineTo(-halfWidth + radius, halfDepth);
  shape.quadraticCurveTo(-halfWidth, halfDepth, -halfWidth, halfDepth - radius);
  shape.lineTo(-halfWidth, -halfDepth + radius);
  shape.quadraticCurveTo(-halfWidth, -halfDepth, -halfWidth + radius, -halfDepth);
  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth: height,
    bevelEnabled: false,
    curveSegments: 7,
  });
  geometry.rotateX(-Math.PI / 2);
  return geometry;
}

function disposeObject(object: THREE.Object3D): void {
  object.traverse((child) => {
    if (!(child instanceof THREE.Mesh || child instanceof THREE.LineSegments || child instanceof THREE.Points)) {
      return;
    }
    child.geometry?.dispose();
    const materials = Array.isArray(child.material)
      ? child.material
      : [child.material];
    materials.forEach((material) => material?.dispose());
  });
}

export class PocketBlockScene {
  readonly renderer: THREE.WebGLRenderer;

  private readonly container: HTMLElement;
  private readonly scene = new THREE.Scene();
  private readonly camera: THREE.OrthographicCamera;
  private readonly controls: OrbitControls;
  private readonly world = new THREE.Group();
  private readonly traffic = new THREE.Group();
  private readonly clouds: Cloud[] = [];
  private readonly vehicles: Vehicle[] = [];
  private readonly waterMaterials: THREE.MeshStandardMaterial[] = [];
  private readonly onStats?: (stats: BlockStats) => void;

  private hemisphere: THREE.HemisphereLight;
  private sunLight: THREE.DirectionalLight;
  private cloudMaterial?: THREE.MeshBasicMaterial;
  private windowLitMaterial?: THREE.MeshStandardMaterial;
  private lampBulbMaterial?: THREE.MeshStandardMaterial;
  private headlightMaterial?: THREE.MeshStandardMaterial;
  private weatherGroup = new THREE.Group();
  private rain?: THREE.LineSegments;
  private snow?: THREE.Points;
  private rainPositions?: Float32Array;
  private snowPositions?: Float32Array;
  private activeWeather: Weather = "clear";
  private hour = 16.8;
  private isRunning = true;
  private elapsed = 0;
  private lastFrame = performance.now();
  private animationFrame = 0;
  private viewSize = 440;

  constructor(container: HTMLElement, options: SceneOptions = {}) {
    this.container = container;
    this.onStats = options.onStats;
    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      powerPreference: "high-performance",
      preserveDrawingBuffer: true,
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.domElement.setAttribute("aria-hidden", "true");
    this.container.appendChild(this.renderer.domElement);

    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 2400);
    this.camera.position.set(520, 500, 520);
    this.camera.lookAt(0, 18, 0);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.target.set(0, 18, 0);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.075;
    this.controls.enablePan = false;
    this.controls.minZoom = 0.72;
    this.controls.maxZoom = 2.15;
    this.controls.minPolarAngle = 0.58;
    this.controls.maxPolarAngle = 1.22;
    this.controls.rotateSpeed = 0.45;
    this.controls.zoomSpeed = 0.8;

    this.hemisphere = new THREE.HemisphereLight("#fff6e3", "#354b54", 1.6);
    this.scene.add(this.hemisphere);
    this.sunLight = new THREE.DirectionalLight("#fff1d4", 3.4);
    this.sunLight.position.set(-260, 410, 240);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(2048, 2048);
    this.sunLight.shadow.camera.left = -460;
    this.sunLight.shadow.camera.right = 460;
    this.sunLight.shadow.camera.top = 460;
    this.sunLight.shadow.camera.bottom = -460;
    this.sunLight.shadow.camera.near = 20;
    this.sunLight.shadow.camera.far = 1200;
    this.sunLight.shadow.bias = -0.00025;
    this.sunLight.shadow.normalBias = 0.45;
    this.scene.add(this.sunLight);
    const fill = new THREE.DirectionalLight("#8bbfd3", 0.55);
    fill.position.set(300, 180, -320);
    this.scene.add(fill);

    this.scene.add(this.world);
    this.world.add(this.traffic);
    this.scene.add(this.weatherGroup);
    this.createWeatherEffects();
    this.updateEnvironment();

    this.resizeObserver.observe(this.container);
    window.addEventListener("resize", this.handleResize);
    this.resize();
    this.animationFrame = requestAnimationFrame(this.animate);
  }

  private readonly resizeObserver = new ResizeObserver(() => this.resize());

  private readonly handleResize = () => this.resize();

  private readonly animate = (now: number) => {
    this.animationFrame = requestAnimationFrame(this.animate);
    const delta = Math.min(0.05, (now - this.lastFrame) / 1000);
    this.lastFrame = now;
    if (this.isRunning) this.elapsed += delta;

    if (this.isRunning) {
      this.vehicles.forEach((vehicle) => this.updateVehicle(vehicle, delta));
      this.updateClouds(delta);
      this.updateWeather(delta);
      this.waterMaterials.forEach((material, index) => {
        material.emissiveIntensity = 0.12 + Math.sin(this.elapsed * 1.4 + index) * 0.05;
      });
    }

    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  };

  private resize(): void {
    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    const aspect = width / height;
    this.viewSize = aspect < 0.82 ? 590 : aspect < 1.2 ? 500 : 445;
    this.camera.left = (-this.viewSize * aspect) / 2;
    this.camera.right = (this.viewSize * aspect) / 2;
    this.camera.top = this.viewSize / 2;
    this.camera.bottom = -this.viewSize / 2;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height, false);
  }

  setData(data: MapBlockData): void {
    this.clearWorld();
    const stats = this.buildWorld(data);
    this.updateEnvironment();
    this.onStats?.(stats);
  }

  setWeather(weather: Weather): void {
    this.activeWeather = weather;
    if (this.rain) this.rain.visible = weather === "rain";
    if (this.snow) this.snow.visible = weather === "snow";
  }

  setHour(hour: number): void {
    this.hour = clamp(hour, 0, 24);
    this.updateEnvironment();
  }

  setRunning(running: boolean): void {
    this.isRunning = running;
  }

  resetView(): void {
    this.camera.position.set(520, 500, 520);
    this.camera.zoom = 1;
    this.controls.target.set(0, 18, 0);
    this.camera.updateProjectionMatrix();
    this.controls.update();
  }

  getEnvironment(): { phase: LightPhase; hour: number } {
    return { phase: phaseForHour(this.hour), hour: this.hour };
  }

  private clearWorld(): void {
    this.vehicles.length = 0;
    this.clouds.length = 0;
    this.waterMaterials.length = 0;
    this.cloudMaterial = undefined;
    this.windowLitMaterial = undefined;
    this.lampBulbMaterial = undefined;
    this.headlightMaterial = undefined;
    for (const child of [...this.world.children]) {
      this.world.remove(child);
      disposeObject(child);
    }
    this.traffic.clear();
    this.world.add(this.traffic);
  }

  private buildWorld(data: MapBlockData): BlockStats {
    this.addBase();
    this.addGreenAreas(data);
    this.addWater(data);
    this.addRoads(data);
    const buildingCount = this.addBuildings(data);
    const treeCount = this.addTrees(data);
    const carCount = this.addVehicles(data);
    this.addClouds();
    const stats: BlockStats = {
      buildings: buildingCount,
      roads: data.roads.length,
      trees: treeCount,
      cars: carCount,
    };
    return stats;
  }

  private addBase(): void {
    const soil = new THREE.Mesh(
      createSlabGeometry(642, 13, 642, 26),
      new THREE.MeshStandardMaterial({
        color: "#c9865b",
        roughness: 0.82,
        metalness: 0,
      }),
    );
    soil.position.y = -26;
    soil.receiveShadow = true;
    this.world.add(soil);

    const strata = new THREE.Mesh(
      createSlabGeometry(638, 7, 638, 26),
      new THREE.MeshStandardMaterial({
        color: "#e7b27b",
        roughness: 0.9,
      }),
    );
    strata.position.y = -13;
    strata.receiveShadow = true;
    this.world.add(strata);

    const surface = new THREE.Mesh(
      createSlabGeometry(628, 6, 628, 25),
      new THREE.MeshStandardMaterial({
        color: "#d9d6ad",
        roughness: 0.96,
      }),
    );
    surface.position.y = -6;
    surface.receiveShadow = true;
    this.world.add(surface);
  }

  private addGreenAreas(data: MapBlockData): void {
    data.greenAreas.forEach((area, index) => {
      if (area.outline.length < 3) return;
      const shape = shapeFromPoints(area.outline, data.center);
      const geometry = new THREE.ShapeGeometry(shape);
      geometry.rotateX(-Math.PI / 2);
      const colors =
        area.kind === "wood"
          ? ["#5e916f", "#668f69"]
          : ["#8db879", "#9ebd7c", "#7fac77"];
      const mesh = new THREE.Mesh(
        geometry,
        new THREE.MeshStandardMaterial({
          color: colors[index % colors.length],
          roughness: 1,
          polygonOffset: true,
          polygonOffsetFactor: -1,
        }),
      );
      mesh.position.y = 0.2;
      mesh.receiveShadow = true;
      this.world.add(mesh);
    });
  }

  private addWater(data: MapBlockData): void {
    data.waterAreas.forEach((area) => {
      if (area.outline.length < 3) return;
      const geometry = new THREE.ShapeGeometry(
        shapeFromPoints(area.outline, data.center),
      );
      geometry.rotateX(-Math.PI / 2);
      const material = new THREE.MeshStandardMaterial({
        color: "#70b8c6",
        roughness: 0.23,
        metalness: 0.08,
        emissive: "#5ca8be",
        emissiveIntensity: 0.15,
      });
      this.waterMaterials.push(material);
      const mesh = new THREE.Mesh(geometry, material);
      mesh.position.y = 0.28;
      mesh.receiveShadow = true;
      this.world.add(mesh);
    });

    data.waterways.forEach((waterway) => {
      if (waterway.path.length < 2) return;
      const points = waterway.path.map((point) => toLocalMeters(data.center, point));
      const width = ["river", "canal"].includes(waterway.kind) ? 17 : 7;
      const material = new THREE.MeshStandardMaterial({
        color: "#70b8c6",
        roughness: 0.25,
        metalness: 0.08,
        emissive: "#5ca8be",
        emissiveIntensity: 0.15,
      });
      this.waterMaterials.push(material);
      const mesh = new THREE.Mesh(
        createRibbonGeometry(points, width),
        material,
      );
      mesh.position.y = 0.25;
      mesh.receiveShadow = true;
      this.world.add(mesh);
    });
  }

  private roadWidth(highway: string): number {
    if (highway === "secondary") return 9;
    if (highway === "tertiary") return 7.6;
    if (highway === "pedestrian") return 5.2;
    if (highway === "service") return 4;
    return 6.4;
  }

  private addRoads(data: MapBlockData): void {
    const sidewalkMaterial = new THREE.MeshStandardMaterial({
      color: "#eee7d0",
      roughness: 0.95,
    });
    const roadMaterial = new THREE.MeshStandardMaterial({
      color: "#3c4d50",
      roughness: 0.9,
    });
    const poleGeometry = new THREE.CylinderGeometry(0.36, 0.48, 7.2, 6);
    const poleMaterial = new THREE.MeshStandardMaterial({
      color: "#435453",
      roughness: 0.65,
    });
    const bulbGeometry = new THREE.SphereGeometry(0.92, 9, 7);
    this.lampBulbMaterial = new THREE.MeshStandardMaterial({
      color: "#f8e7b0",
      emissive: "#ffc15a",
      emissiveIntensity: 0,
      roughness: 0.35,
    });
    let lampCount = 0;
    const dashMatrices: THREE.Matrix4[] = [];

    data.roads.forEach((road) => {
      if (road.path.length < 2) return;
      const points = road.path.map((point) => toLocalMeters(data.center, point));
      const width = this.roadWidth(road.highway);

      const sidewalk = new THREE.Mesh(
        createRibbonGeometry(points, width + 2.8),
        sidewalkMaterial,
      );
      sidewalk.position.y = 0.1;
      sidewalk.receiveShadow = true;
      this.world.add(sidewalk);

      const surface = new THREE.Mesh(
        createRibbonGeometry(points, width),
        roadMaterial,
      );
      surface.position.y = 0.15;
      surface.receiveShadow = true;
      this.world.add(surface);

      if (["secondary", "tertiary"].includes(road.highway)) {
        const spacing = 12;
        let carried = 6;
        for (let index = 0; index < points.length - 1; index += 1) {
          const start = points[index];
          const end = points[index + 1];
          const dx = end.x - start.x;
          const dz = end.z - start.z;
          const segmentLength = Math.hypot(dx, dz);
          if (segmentLength < 0.1) continue;
          const tx = dx / segmentLength;
          const tz = dz / segmentLength;
          while (carried < segmentLength - 1) {
            const x = start.x + tx * carried;
            const z = start.z + tz * carried;
            const basis = new THREE.Matrix4().makeBasis(
              new THREE.Vector3(tx, 0, tz),
              new THREE.Vector3(0, 1, 0),
              new THREE.Vector3(-tz, 0, tx),
            );
            basis.setPosition(x, 0.26, z);
            dashMatrices.push(basis);
            carried += spacing;
          }
          carried -= segmentLength;
        }
      }

      if (
        ["secondary", "tertiary", "residential"].includes(road.highway) &&
        lampCount < 68
      ) {
        const lampSpacing =
          road.highway === "secondary"
            ? 31
            : road.highway === "tertiary"
              ? 38
              : 68;
        let carriedLamp = lampSpacing * 0.45;
        for (let index = 0; index < points.length - 1; index += 1) {
          const start = points[index];
          const end = points[index + 1];
          const dx = end.x - start.x;
          const dz = end.z - start.z;
          const segmentLength = Math.hypot(dx, dz);
          if (segmentLength < 0.1) continue;
          const tx = dx / segmentLength;
          const tz = dz / segmentLength;
          const nx = -tz;
          const nz = tx;
          while (
            carriedLamp < segmentLength - 1 &&
            lampCount < 68
          ) {
            const side = lampCount % 2 === 0 ? 1 : -1;
            const offset = width / 2 + 2.9;
            const x =
              start.x + tx * carriedLamp + nx * offset * side;
            const z =
              start.z + tz * carriedLamp + nz * offset * side;
            const lamp = new THREE.Group();
            const pole = new THREE.Mesh(poleGeometry, poleMaterial);
            pole.position.y = 3.75;
            pole.castShadow = true;
            lamp.add(pole);
            const bulb = new THREE.Mesh(bulbGeometry, this.lampBulbMaterial);
            bulb.position.y = 7.65;
            lamp.add(bulb);
            lamp.position.set(x, 0.16, z);
            this.world.add(lamp);
            lampCount += 1;
            carriedLamp += lampSpacing;
          }
          carriedLamp -= segmentLength;
        }
      }
    });

    if (dashMatrices.length > 0) {
      const dashes = new THREE.InstancedMesh(
        new THREE.BoxGeometry(2.6, 0.035, 0.24),
        new THREE.MeshStandardMaterial({
          color: "#f5dd9b",
          roughness: 0.8,
        }),
        dashMatrices.length,
      );
      dashMatrices.forEach((matrix, index) => dashes.setMatrixAt(index, matrix));
      dashes.instanceMatrix.needsUpdate = true;
      dashes.receiveShadow = true;
      this.world.add(dashes);
    }
  }

  private addBuildings(data: MapBlockData): number {
    const windowMatrices: THREE.Matrix4[] = [];
    const darkWindowMatrices: THREE.Matrix4[] = [];
    let renderedCount = 0;

    data.buildings.forEach((building) => {
      if (building.outline.length < 3) return;
      const projected = building.outline.map((point) =>
        toLocalMeters(data.center, point),
      );
      const centroidX =
        projected.reduce((sum, point) => sum + point.x, 0) / projected.length;
      const centroidZ =
        projected.reduce((sum, point) => sum + point.z, 0) / projected.length;
      const hash = hashString(building.id);
      const random = seededRandom(hash);
      let signedArea = 0;
      for (let index = 0; index < projected.length; index += 1) {
        const current = projected[index];
        const next = projected[(index + 1) % projected.length];
        signedArea += current.x * next.z - next.x * current.z;
      }
      const area = Math.abs(signedArea) / 2;
      if (area < 16) return;

      const height = building.levels
        ? clamp(building.levels * 4.1 + 3.5, 6, 31)
        : clamp(7.2 + Math.sqrt(area) * 0.2 + random() * 5.5, 6, 23);
      const shape = shapeFromPoints(building.outline, data.center);
      const geometry = new THREE.ExtrudeGeometry(shape, {
        depth: height,
        steps: 1,
        bevelEnabled: true,
        bevelSegments: 1,
        bevelSize: 0.8,
        bevelThickness: 0.8,
        curveSegments: 1,
      });
      geometry.rotateX(-Math.PI / 2);
      const wallColor = WALL_COLORS[hash % WALL_COLORS.length];
      const mesh = new THREE.Mesh(
        geometry,
        new THREE.MeshStandardMaterial({
          color: wallColor,
          roughness: 0.82,
          metalness: 0,
        }),
      );
      mesh.position.y = 0.26;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.world.add(mesh);

      const roofShape = shapeFromPoints(building.outline, data.center);
      const roofGeometry = new THREE.ShapeGeometry(roofShape);
      roofGeometry.rotateX(-Math.PI / 2);
      const roof = new THREE.Mesh(
        roofGeometry,
        new THREE.MeshStandardMaterial({
          color: ROOF_COLORS[(hash >>> 3) % ROOF_COLORS.length],
          roughness: 0.88,
        }),
      );
      roof.position.y = 0.26 + height + 0.86;
      roof.castShadow = true;
      roof.receiveShadow = true;
      this.world.add(roof);

      const edges = new THREE.LineSegments(
        new THREE.EdgesGeometry(geometry, 38),
        new THREE.LineBasicMaterial({
          color: "#533e36",
          transparent: true,
          opacity: 0.24,
        }),
      );
      edges.position.copy(mesh.position);
      this.world.add(edges);

      const floors = Math.min(7, Math.floor(height / 4));
      projected.forEach((start, edgeIndex) => {
        const end = projected[(edgeIndex + 1) % projected.length];
        const dx = end.x - start.x;
        const dz = end.z - start.z;
        const length = Math.hypot(dx, dz);
        if (length < 5.5) return;
        const tx = dx / length;
        const tz = dz / length;
        const midX = (start.x + end.x) / 2;
        const midZ = (start.z + end.z) / 2;
        let nx = tz;
        let nz = -tx;
        if ((midX - centroidX) * nx + (midZ - centroidZ) * nz < 0) {
          nx *= -1;
          nz *= -1;
        }
        const windowCount = Math.min(8, Math.floor((length - 1.5) / 4.1));
        for (let floor = 0; floor < floors; floor += 1) {
          for (let column = 0; column < windowCount; column += 1) {
            const along = (column - (windowCount - 1) / 2) * 4.1;
            const position = new THREE.Vector3(
              midX + tx * along + nx * 0.96,
              0.26 + 3 + floor * 3.85,
              midZ + tz * along + nz * 0.96,
            );
            const matrix = new THREE.Matrix4().makeBasis(
              new THREE.Vector3(tx, 0, tz),
              new THREE.Vector3(0, 1, 0),
              new THREE.Vector3(nx, 0, nz),
            );
            matrix.setPosition(position);
            const sunlitSide = nx * -0.75 + nz * -0.65 > -0.1;
            const lit =
              sunlitSide && (((hash + edgeIndex * 7 + floor * 3 + column) % 5) !== 0);
            (lit ? windowMatrices : darkWindowMatrices).push(matrix);
          }
        }
      });
      renderedCount += 1;
    });

    this.windowLitMaterial = new THREE.MeshStandardMaterial({
      color: "#557b7c",
      roughness: 0.35,
      emissive: "#ffb04c",
      emissiveIntensity: 0,
      side: THREE.DoubleSide,
    });
    const darkMaterial = new THREE.MeshStandardMaterial({
      color: "#35595d",
      roughness: 0.4,
      side: THREE.DoubleSide,
    });
    const windowGeometry = new THREE.PlaneGeometry(1.35, 1.72);
    if (windowMatrices.length > 0) {
      const windows = new THREE.InstancedMesh(
        windowGeometry,
        this.windowLitMaterial,
        windowMatrices.length,
      );
      windowMatrices.forEach((matrix, index) => windows.setMatrixAt(index, matrix));
      windows.instanceMatrix.needsUpdate = true;
      this.world.add(windows);
    }
    if (darkWindowMatrices.length > 0) {
      const darkWindows = new THREE.InstancedMesh(
        windowGeometry.clone(),
        darkMaterial,
        darkWindowMatrices.length,
      );
      darkWindowMatrices.forEach((matrix, index) =>
        darkWindows.setMatrixAt(index, matrix),
      );
      darkWindows.instanceMatrix.needsUpdate = true;
      this.world.add(darkWindows);
    }

    return renderedCount;
  }

  private addTrees(data: MapBlockData): number {
    const foliageGeometries = [
      new THREE.ConeGeometry(4.5, 10.5, 6),
      new THREE.IcosahedronGeometry(4.8, 1),
    ];
    const trunkGeometry = new THREE.CylinderGeometry(0.9, 1.15, 5.2, 6);
    const trunkMaterial = new THREE.MeshStandardMaterial({
      color: "#77543b",
      roughness: 1,
    });
    const foliageMaterials = TREE_COLORS.map(
      (color) =>
        new THREE.MeshStandardMaterial({
          color,
          roughness: 0.95,
        }),
    );
    const waterPolygons = data.waterAreas.map((area) =>
      area.outline.map((point) => toLocalMeters(data.center, point)),
    );
    let treeCount = 0;

    data.greenAreas.forEach((area, areaIndex) => {
      const polygon = area.outline.map((point) =>
        toLocalMeters(data.center, point),
      );
      if (polygon.length < 3) return;
      const minX = Math.min(...polygon.map((point) => point.x));
      const maxX = Math.max(...polygon.map((point) => point.x));
      const minZ = Math.min(...polygon.map((point) => point.z));
      const maxZ = Math.max(...polygon.map((point) => point.z));
      const random = seededRandom(hashString(area.id) + 17);
      const attempts = Math.min(34, Math.max(8, Math.floor((maxX - minX) * (maxZ - minZ) / 190)));

      for (let attempt = 0; attempt < attempts; attempt += 1) {
        const x = minX + random() * (maxX - minX);
        const z = minZ + random() * (maxZ - minZ);
        if (!pointInPolygon(x, z, polygon)) continue;
        if (waterPolygons.some((water) => pointInPolygon(x, z, water))) continue;
        const group = new THREE.Group();
        const trunk = new THREE.Mesh(trunkGeometry, trunkMaterial);
        trunk.position.y = 2.85;
        trunk.castShadow = true;
        group.add(trunk);
        const foliage = new THREE.Mesh(
          foliageGeometries[(treeCount + areaIndex) % foliageGeometries.length],
          foliageMaterials[(treeCount + areaIndex) % foliageMaterials.length],
        );
        foliage.position.y = foliageGeometries[(treeCount + areaIndex) % foliageGeometries.length] === foliageGeometries[0] ? 9 : 8.2;
        foliage.rotation.y = random() * Math.PI;
        foliage.castShadow = true;
        foliage.receiveShadow = true;
        group.add(foliage);
        group.position.set(x, 0.25, z);
        const scale = 0.72 + random() * 0.62;
        group.scale.setScalar(scale);
        this.world.add(group);
        treeCount += 1;
      }
    });
    return treeCount;
  }

  private addVehicles(data: MapBlockData): number {
    const roofMaterial = new THREE.MeshStandardMaterial({
      color: "#c9ddd8",
      roughness: 0.35,
      metalness: 0.15,
    });
    const carMaterials = CAR_COLORS.map(
      (color) =>
        new THREE.MeshStandardMaterial({
          color,
          roughness: 0.55,
          metalness: 0.08,
        }),
    );
    this.headlightMaterial = new THREE.MeshStandardMaterial({
      color: "#fff4bd",
      emissive: "#ffd86a",
      emissiveIntensity: 0,
    });
    const bodyGeometry = new THREE.BoxGeometry(6.2, 1.65, 3);
    const roofGeometry = new THREE.BoxGeometry(3.25, 1.2, 2.35);
    const lightGeometry = new THREE.BoxGeometry(0.2, 0.55, 0.7);
    const lightMeshes: THREE.Mesh[] = [];

    data.roads.forEach((road, roadIndex) => {
      if (this.vehicles.length >= 52) return;
      if (road.path.length < 2 || ["pedestrian"].includes(road.highway)) return;
      const points = road.path.map((point) => {
        const local = toLocalMeters(data.center, point);
        return new THREE.Vector3(local.x, 0, local.z);
      });
      const lengths: number[] = [];
      let totalLength = 0;
      for (let index = 0; index < points.length - 1; index += 1) {
        const segment = points[index].distanceTo(points[index + 1]);
        lengths.push(segment);
        totalLength += segment;
      }
      if (totalLength < 46) return;
      const count = Math.min(
        54 - this.vehicles.length,
        2,
        Math.max(1, Math.floor(totalLength / (road.highway === "service" ? 180 : 118))),
      );
      const loop = points[0].distanceTo(points[points.length - 1]) < 4;

      for (let carIndex = 0; carIndex < count; carIndex += 1) {
        const group = new THREE.Group();
        const material = carMaterials[(roadIndex + carIndex * 2) % carMaterials.length];
        const body = new THREE.Mesh(bodyGeometry.clone(), material);
        body.position.y = 1;
        body.castShadow = true;
        body.receiveShadow = true;
        group.add(body);
        const roof = new THREE.Mesh(roofGeometry.clone(), roofMaterial);
        roof.position.set(-0.35, 2.05, 0);
        roof.castShadow = true;
        group.add(roof);
        for (const z of [-0.88, 0.88]) {
          const light = new THREE.Mesh(lightGeometry.clone(), this.headlightMaterial);
          light.position.set(3.08, 1.05, z);
          group.add(light);
          lightMeshes.push(light);
        }
        group.position.y = 0.27;
        group.scale.setScalar(1.08);
        this.traffic.add(group);
        this.vehicles.push({
          group,
          points,
          lengths,
          distance: ((roadIndex * 17 + carIndex * 71) % Math.max(1, totalLength)),
          direction: (roadIndex + carIndex) % 2 === 0 ? 1 : -1,
          speed: 7.5 + ((roadIndex * 3 + carIndex) % 5) * 0.72,
          totalLength,
          loop,
        });
      }
    });
    this.headlightMaterial = this.headlightMaterial;
    return this.vehicles.length;
  }

  private updateVehicle(vehicle: Vehicle, delta: number): void {
    vehicle.distance += vehicle.direction * vehicle.speed * delta;
    if (vehicle.loop) {
      vehicle.distance = ((vehicle.distance % vehicle.totalLength) + vehicle.totalLength) % vehicle.totalLength;
    } else if (vehicle.distance > vehicle.totalLength) {
      vehicle.distance = vehicle.totalLength;
      vehicle.direction = -1;
    } else if (vehicle.distance < 0) {
      vehicle.distance = 0;
      vehicle.direction = 1;
    }

    let remaining = vehicle.distance;
    let segmentIndex = 0;
    while (
      segmentIndex < vehicle.lengths.length - 1 &&
      remaining > vehicle.lengths[segmentIndex]
    ) {
      remaining -= vehicle.lengths[segmentIndex];
      segmentIndex += 1;
    }
    const start = vehicle.points[segmentIndex];
    const end = vehicle.points[segmentIndex + 1];
    if (!start || !end) return;
    const segmentLength = Math.max(0.001, vehicle.lengths[segmentIndex]);
    const ratio = clamp(remaining / segmentLength, 0, 1);
    vehicle.group.position.x = THREE.MathUtils.lerp(start.x, end.x, ratio);
    vehicle.group.position.z = THREE.MathUtils.lerp(start.z, end.z, ratio);
    const tangent = end
      .clone()
      .sub(start)
      .normalize()
      .multiplyScalar(vehicle.direction);
    vehicle.group.quaternion.setFromUnitVectors(
      new THREE.Vector3(1, 0, 0),
      tangent,
    );
  }

  private addClouds(): void {
    this.cloudMaterial = new THREE.MeshBasicMaterial({
      color: "#fff8e7",
      transparent: true,
      opacity: 0.58,
      depthWrite: false,
    });
    const geometry = new THREE.SphereGeometry(1, 12, 8);
    const cloudSpecs = [
      { x: -210, y: 92, z: -70, scale: 1.0, speed: 3.2 },
      { x: 80, y: 118, z: -150, scale: 1.35, speed: 2.4 },
      { x: 250, y: 104, z: 115, scale: 0.85, speed: 3.8 },
    ];
    cloudSpecs.forEach((spec, index) => {
      const group = new THREE.Group();
      const puffs = [
        [0, 0, 0, 16, 8, 9],
        [17, 2, 0, 21, 11, 10],
        [38, 0, 1, 15, 8, 8],
      ];
      puffs.forEach(([x, y, z, sx, sy, sz]) => {
        const puff = new THREE.Mesh(geometry, this.cloudMaterial);
        puff.position.set(x, y, z);
        puff.scale.set(sx, sy, sz);
        group.add(puff);
      });
      group.position.set(spec.x, spec.y, spec.z);
      group.scale.setScalar(spec.scale);
      this.world.add(group);
      this.clouds.push({
        group,
        speed: spec.speed,
        offset: index * 8,
      });
    });
  }

  private updateClouds(delta: number): void {
    this.clouds.forEach((cloud) => {
      cloud.group.position.x += cloud.speed * delta;
      if (cloud.group.position.x > 390) cloud.group.position.x = -390;
    });
  }

  private createWeatherEffects(): void {
    const rainCount = 260;
    this.rainPositions = new Float32Array(rainCount * 6);
    const random = seededRandom(2917);
    for (let index = 0; index < rainCount; index += 1) {
      const x = (random() - 0.5) * 620;
      const y = random() * 190;
      const z = (random() - 0.5) * 620;
      const offset = index * 6;
      this.rainPositions[offset] = x;
      this.rainPositions[offset + 1] = y;
      this.rainPositions[offset + 2] = z;
      this.rainPositions[offset + 3] = x - 1.4;
      this.rainPositions[offset + 4] = y - 8;
      this.rainPositions[offset + 5] = z + 0.8;
    }
    const rainGeometry = new THREE.BufferGeometry();
    rainGeometry.setAttribute(
      "position",
      new THREE.BufferAttribute(this.rainPositions, 3),
    );
    this.rain = new THREE.LineSegments(
      rainGeometry,
      new THREE.LineBasicMaterial({
        color: "#d9f2f8",
        transparent: true,
        opacity: 0.52,
      }),
    );
    this.rain.visible = false;
    this.weatherGroup.add(this.rain);

    const snowCount = 360;
    this.snowPositions = new Float32Array(snowCount * 3);
    for (let index = 0; index < snowCount; index += 1) {
      const offset = index * 3;
      this.snowPositions[offset] = (random() - 0.5) * 640;
      this.snowPositions[offset + 1] = random() * 180;
      this.snowPositions[offset + 2] = (random() - 0.5) * 640;
    }
    const snowGeometry = new THREE.BufferGeometry();
    snowGeometry.setAttribute(
      "position",
      new THREE.BufferAttribute(this.snowPositions, 3),
    );
    this.snow = new THREE.Points(
      snowGeometry,
      new THREE.PointsMaterial({
        color: "#ffffff",
        size: 2.5,
        sizeAttenuation: true,
        transparent: true,
        opacity: 0.88,
        depthWrite: false,
      }),
    );
    this.snow.visible = false;
    this.weatherGroup.add(this.snow);
  }

  private updateWeather(delta: number): void {
    if (this.activeWeather === "rain" && this.rain && this.rainPositions) {
      for (let index = 0; index < this.rainPositions.length / 6; index += 1) {
        const offset = index * 6;
        const fall = delta * 165;
        this.rainPositions[offset] -= delta * 25;
        this.rainPositions[offset + 1] -= fall;
        this.rainPositions[offset + 3] -= delta * 25;
        this.rainPositions[offset + 4] -= fall;
        if (this.rainPositions[offset + 1] < 0) {
          const reset = 140 + ((index * 37) % 65);
          this.rainPositions[offset + 1] = reset;
          this.rainPositions[offset + 4] = reset - 8;
        }
      }
      const attribute = this.rain.geometry.getAttribute("position");
      attribute.needsUpdate = true;
    }

    if (this.activeWeather === "snow" && this.snow && this.snowPositions) {
      const attribute = this.snow.geometry.getAttribute("position");
      for (let index = 0; index < this.snowPositions.length / 3; index += 1) {
        const offset = index * 3;
        this.snowPositions[offset] +=
          Math.sin(this.elapsed * 0.75 + index * 0.71) * delta * 5.2;
        this.snowPositions[offset + 1] -= delta * (8 + (index % 7));
        this.snowPositions[offset + 2] += Math.cos(this.elapsed + index) * delta * 1.4;
        if (this.snowPositions[offset + 1] < 0) {
          this.snowPositions[offset + 1] = 125 + ((index * 19) % 60);
        }
        attribute.setXYZ(
          index,
          this.snowPositions[offset],
          this.snowPositions[offset + 1],
          this.snowPositions[offset + 2],
        );
      }
      attribute.needsUpdate = true;
    }
  }

  private updateEnvironment(): void {
    const hour = this.hour;
    const daylight = daylightForHour(hour);
    const phase = phaseForHour(hour);
    const night = 1 - daylight;
    this.renderer.toneMappingExposure = 0.93 + daylight * 0.2;

    if (phase === "day") {
      this.hemisphere.intensity = 1.55 + daylight * 0.35;
      this.hemisphere.color.set("#fff8e8");
      this.hemisphere.groundColor.set("#536f6d");
      this.sunLight.color.set("#fff2d7");
      this.sunLight.intensity = 2.6 + daylight * 1.3;
    } else if (phase === "dusk") {
      this.hemisphere.intensity = 1.15;
      this.hemisphere.color.set("#ffc897");
      this.hemisphere.groundColor.set("#344856");
      this.sunLight.color.set("#ff9e67");
      this.sunLight.intensity = 2.9;
    } else {
      this.hemisphere.intensity = 1.06;
      this.hemisphere.color.set("#6f96b8");
      this.hemisphere.groundColor.set("#172738");
      this.sunLight.color.set("#8bb4df");
      this.sunLight.intensity = 1.12;
    }

    const solarAngle = ((hour - 6) / 12) * Math.PI;
    this.sunLight.position.set(
      Math.cos(solarAngle) * 390,
      95 + daylight * 400,
      Math.sin(solarAngle) * 280,
    );

    const glow = clamp((night - 0.2) / 0.75, 0, 1);
    if (this.windowLitMaterial) {
      this.windowLitMaterial.color
        .set("#557b7c")
        .lerp(new THREE.Color("#ffd17d"), glow);
      this.windowLitMaterial.emissiveIntensity = glow * 1.85;
    }
    if (this.lampBulbMaterial) {
      this.lampBulbMaterial.emissiveIntensity = glow * 3.5;
    }
    if (this.headlightMaterial) {
      this.headlightMaterial.emissiveIntensity = glow * 3.2;
    }
    if (this.cloudMaterial) {
      const cloudColor =
        phase === "day" ? "#fff8e7" : phase === "dusk" ? "#ffd2aa" : "#64788d";
      this.cloudMaterial.color.set(cloudColor);
      this.cloudMaterial.opacity = phase === "night" ? 0.32 : 0.58;
    }
  }
}

export type { LightPhase };
export { phaseForHour };
