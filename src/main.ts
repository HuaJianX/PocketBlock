import "./styles.css";
import L from "leaflet";
import {
  ArrowUpRight,
  ChevronsUpDown,
  CloudRain,
  CloudSun,
  Copy,
  createIcons,
  Focus,
  ImageDown,
  MapPin,
  Moon,
  Pause,
  Play,
  Rotate3d,
  Search,
  Share2,
  ShieldCheck,
  Snowflake,
  Sun,
  Sunset,
  X,
} from "lucide";
import { generateFallbackBlock } from "./data/fallback";
import { PLACES } from "./data/places";
import sampleBlockJson from "./data/sample-block.json";
import { fetchOsmBlock } from "./lib/osm";
import { PocketBlockScene } from "./scene/PocketBlockScene";
import type {
  BlockStats,
  MapBlockData,
  PlaceSuggestion,
  Weather,
} from "./types";

const ICONS = {
  ArrowUpRight,
  ChevronsUpDown,
  CloudRain,
  CloudSun,
  Copy,
  Focus,
  ImageDown,
  MapPin,
  Moon,
  Pause,
  Play,
  Rotate3d,
  Search,
  Share2,
  ShieldCheck,
  Snowflake,
  Sun,
  Sunset,
  X,
};

class ElementRegistry {
  readonly app = this.get<HTMLElement>("#app");
  readonly scene = this.get<HTMLElement>("#scene");
  readonly placeTrigger = this.get<HTMLButtonElement>("#placeTrigger");
  readonly currentPlace = this.get<HTMLElement>("#currentPlace");
  readonly shareButton = this.get<HTMLButtonElement>("#shareButton");
  readonly postcardButton = this.get<HTMLButtonElement>("#postcardButton");
  readonly blockNumber = this.get<HTMLElement>("#blockNumber");
  readonly sourceBadge = this.get<HTMLElement>("#sourceBadge");
  readonly blockTitle = this.get<HTMLElement>("#blockTitle");
  readonly heroDescription = this.get<HTMLElement>("#heroDescription");
  readonly statBuildings = this.get<HTMLElement>("#statBuildings");
  readonly statRoads = this.get<HTMLElement>("#statRoads");
  readonly statCars = this.get<HTMLElement>("#statCars");
  readonly motionButton = this.get<HTMLButtonElement>("#motionButton");
  readonly phaseIcon = this.get<HTMLElement>("#phaseIcon");
  readonly timeSlider = this.get<HTMLInputElement>("#timeSlider");
  readonly timeLabel = this.get<HTMLOutputElement>("#timeLabel");
  readonly weatherButtons = Array.from(
    document.querySelectorAll<HTMLButtonElement>("[data-weather]"),
  ).filter((element) => element.classList.contains("weather-button"));
  readonly resetButton = this.get<HTMLButtonElement>("#resetButton");
  readonly pickerDialog = this.get<HTMLDialogElement>("#pickerDialog");
  readonly closePicker = this.get<HTMLButtonElement>("#closePicker");
  readonly searchForm = this.get<HTMLFormElement>("#searchForm");
  readonly searchInput = this.get<HTMLInputElement>("#searchInput");
  readonly searchStatus = this.get<HTMLElement>("#searchStatus");
  readonly searchResults = this.get<HTMLElement>("#searchResults");
  readonly suggestionGrid = this.get<HTMLElement>("#suggestionGrid");
  readonly mapPicker = this.get<HTMLElement>("#mapPicker");
  readonly selectedPlaceName = this.get<HTMLElement>("#selectedPlaceName");
  readonly selectedCoords = this.get<HTMLElement>("#selectedCoords");
  readonly buildButton = this.get<HTMLButtonElement>("#buildButton");
  readonly loader = this.get<HTMLElement>("#loader");
  readonly loaderTitle = this.get<HTMLElement>("#loaderTitle");
  readonly loaderMessage = this.get<HTMLElement>("#loaderMessage");
  readonly toast = this.get<HTMLElement>("#toast");
  readonly coordinateLabels =
    document.querySelectorAll<HTMLElement>(".coordinate-stamp span");

  private get<T extends Element>(selector: string): T {
    const element = document.querySelector<T>(selector);
    if (!element) throw new Error(`Missing element: ${selector}`);
    return element;
  }
}

interface SelectedPlace {
  name: string;
  lat: number;
  lon: number;
  id?: string;
}

interface PhotonFeature {
  geometry: { coordinates: [number, number] };
  properties: {
    name?: string;
    street?: string;
    housenumber?: string;
    city?: string;
    district?: string;
    state?: string;
    country?: string;
    postcode?: string;
  };
}

interface PhotonResponse {
  features?: PhotonFeature[];
}

const elements = new ElementRegistry();
let currentPlace: SelectedPlace = {
  id: PLACES[0].id,
  name: PLACES[0].name,
  lat: PLACES[0].lat,
  lon: PLACES[0].lon,
};
let pickerPlace: SelectedPlace = { ...currentPlace };
let currentBlock: MapBlockData = sampleBlockJson as unknown as MapBlockData;
let currentWeather: Weather = "clear";
let motionOn = true;
let toastTimer = 0;
let activeBuild: AbortController | undefined;
let buildSequence = 0;
let urlSyncAllowed = false;
let map: L.Map | undefined;
let marker: L.Marker | undefined;

function escapeHtml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (character) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#039;",
      })[character] ?? character,
  );
}

function shortName(name: string): string {
  const cleaned = name
    .replace(/\s*·\s*/g, ", ")
    .split(",")[0]
    .trim()
    .replace(/[.!?]+$/, "");
  return cleaned || "somewhere";
}

function hashText(value: string): number {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = (Math.imul(hash, 31) + value.charCodeAt(index)) >>> 0;
  }
  return hash;
}

function formatCoordinate(value: number, latitude: boolean): string {
  const direction = latitude ? (value >= 0 ? "N" : "S") : value >= 0 ? "E" : "W";
  return `${Math.abs(value).toFixed(4)}° ${direction}`;
}

function compactCoordinate(value: number, latitude: boolean): string {
  const direction = latitude ? (value >= 0 ? "N" : "S") : value >= 0 ? "E" : "W";
  const absolute = Math.abs(value);
  const degrees = Math.floor(absolute);
  const minutes = Math.floor((absolute - degrees) * 60);
  return `${degrees}°${String(minutes).padStart(2, "0")}′${direction}`;
}

function formatTime(hour: number): string {
  const wrapped = ((hour % 24) + 24) % 24;
  const hours = Math.floor(wrapped);
  const minutes = Math.round((wrapped - hours) * 60);
  return `${String(hours).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

function descriptionFor(place: SelectedPlace): string {
  const descriptions = [
    "高低不一的小楼、弯来弯去的巷子，还有一小块一直安静不下来的街区。",
    "街道不长，房子挤得很近。把时间往后拨一点，窗户就会一盏盏亮起来。",
    "地图上原本只有一些线条，搭起来以后才像真的有人住在这里。",
    "先别急着退出，等一辆小车从最远的那条街开回来。",
  ];
  const index =
    Math.abs(Math.round(place.lat * 100 + place.lon * 70)) %
    descriptions.length;
  return descriptions[index];
}

function updateBlockUI(data: MapBlockData, place: SelectedPlace): void {
  const name = shortName(data.name || place.name);
  const blockNumber =
    (Math.abs(
      Math.round(place.lat * 73 - place.lon * 41) + hashText(name),
    ) %
      89) +
    1;
  elements.currentPlace.textContent = data.name || place.name;
  elements.blockNumber.textContent = String(blockNumber).padStart(2, "0");
  elements.blockTitle.innerHTML = `从<em>${escapeHtml(name)}</em><br />截下的一小块。`;
  elements.heroDescription.textContent = descriptionFor(place);
  elements.sourceBadge.textContent =
    data.source === "openstreetmap"
      ? "OPENSTREETMAP · 实景数据"
      : "离线街区 · 虚构样式";
  const coordinates = [
    compactCoordinate(place.lat, true),
    compactCoordinate(place.lon, false),
  ];
  elements.coordinateLabels.forEach((label, index) => {
    label.textContent = coordinates[index];
  });
  document.title = `${name} · PocketBlock`;
}

function updateStats(stats: BlockStats): void {
  elements.statBuildings.textContent = String(stats.buildings);
  elements.statRoads.textContent = String(stats.roads);
  elements.statCars.textContent = String(stats.cars);
}

function createScene(): PocketBlockScene {
  return new PocketBlockScene(elements.scene, {
    onStats: updateStats,
  });
}

const scene = createScene();
scene.setData(currentBlock);

function replaceIcon(root: HTMLElement, name: string): void {
  root.innerHTML = `<i data-lucide="${name}"></i>`;
  createIcons({ icons: ICONS, root });
}

function showToast(message: string): void {
  window.clearTimeout(toastTimer);
  elements.toast.textContent = message;
  elements.toast.classList.add("is-visible");
  toastTimer = window.setTimeout(() => {
    elements.toast.classList.remove("is-visible");
  }, 3200);
}

function showLoader(
  title = "正在把街道摊开…",
  message = "找一下附近的房子、小路和绿地。",
): void {
  elements.loaderTitle.textContent = title;
  elements.loaderMessage.textContent = message;
  elements.loader.hidden = false;
}

function hideLoader(): void {
  elements.loader.hidden = true;
}

function updateUrl(): void {
  if (!urlSyncAllowed) return;
  const url = new URL(window.location.href);
  url.searchParams.set("lat", currentPlace.lat.toFixed(6));
  url.searchParams.set("lon", currentPlace.lon.toFixed(6));
  url.searchParams.set("name", currentPlace.name);
  url.searchParams.set("hour", elements.timeSlider.value);
  url.searchParams.set("weather", currentWeather);
  window.history.replaceState(null, "", url);
}

function applyHour(hour: number): void {
  scene.setHour(hour);
  const environment = scene.getEnvironment();
  elements.app.dataset.phase = environment.phase;
  elements.app.style.setProperty(
    "--sun-progress",
    String(Math.min(1, Math.max(0, (hour - 5.2) / 14.4))),
  );
  elements.timeSlider.value = String(hour);
  elements.timeLabel.textContent = formatTime(hour);
  replaceIcon(
    elements.phaseIcon,
    environment.phase === "day"
      ? "sun"
      : environment.phase === "dusk"
        ? "sunset"
        : "moon",
  );
  updateUrl();
}

function applyWeather(weather: Weather): void {
  currentWeather = weather;
  scene.setWeather(weather);
  elements.app.dataset.weather = weather;
  elements.weatherButtons.forEach((button) => {
    button.classList.toggle(
      "is-active",
      button.dataset.weather === weather,
    );
  });
  updateUrl();
}

function setMotion(running: boolean): void {
  motionOn = running;
  scene.setRunning(running);
  replaceIcon(elements.motionButton, running ? "pause" : "play");
  elements.motionButton.setAttribute(
    "aria-label",
    running ? "暂停动画" : "继续动画",
  );
  elements.motionButton.title = running ? "暂停动画" : "继续动画";
}

async function buildBlock(
  place: SelectedPlace,
  options: { announce?: boolean; closePicker?: boolean } = {},
): Promise<void> {
  activeBuild?.abort();
  activeBuild = new AbortController();
  const sequence = ++buildSequence;
  const controller = activeBuild;
  elements.buildButton.disabled = true;
  if (options.closePicker && elements.pickerDialog.open) {
    elements.pickerDialog.close();
  }
  showLoader(
    "正在把街道摊开…",
    "先读取附近的 OpenStreetMap 矢量瓦片。",
  );

  let data: MapBlockData;
  let usedFallback = false;
  try {
    data = await fetchOsmBlock(
      { lat: place.lat, lon: place.lon },
      place.name,
      controller.signal,
    );
  } catch (error) {
    if (controller.signal.aborted || sequence !== buildSequence) return;
    usedFallback = true;
    data = generateFallbackBlock({ lat: place.lat, lon: place.lon }, place.name);
  }

  if (sequence !== buildSequence) return;
  currentPlace = { ...place };
  currentBlock = data;
  scene.setData(data);
  updateBlockUI(data, currentPlace);
  updateUrl();
  elements.buildButton.disabled = false;
  hideLoader();

  if (options.announce !== false) {
    showToast(
      usedFallback
        ? "地图服务暂时没接上，先用这个点的位置搭了一个虚构街区。"
        : "已经用 OpenStreetMap 上的真实街道和建筑搭好了。",
    );
  }
}

function setMarker(position: SelectedPlace): void {
  if (!map) return;
  const latLng: L.LatLngExpression = [position.lat, position.lon];
  if (!marker) {
    marker = L.marker(latLng, {
      icon: L.divIcon({
        className: "",
        html: '<div class="pb-map-marker"></div>',
        iconSize: [36, 44],
        iconAnchor: [18, 40],
      }),
      keyboard: false,
    }).addTo(map);
  } else {
    marker.setLatLng(latLng);
  }
}

function refreshSuggestionSelection(): void {
  elements.suggestionGrid
    .querySelectorAll<HTMLButtonElement>(".suggestion-card")
    .forEach((button) => {
      button.classList.toggle(
        "is-selected",
        button.dataset.placeId === pickerPlace.id,
      );
    });
}

function updatePickerCopy(): void {
  elements.selectedPlaceName.textContent = pickerPlace.name;
  elements.selectedCoords.textContent = `${formatCoordinate(pickerPlace.lat, true)}, ${formatCoordinate(pickerPlace.lon, false)}`;
  refreshSuggestionSelection();
}

function selectPickerPlace(place: SelectedPlace, zoom = 15): void {
  pickerPlace = { ...place };
  updatePickerCopy();
  if (map) {
    map.setView([place.lat, place.lon], zoom, { animate: true });
    setMarker(place);
  }
}

function buildSuggestions(): void {
  PLACES.forEach((place) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "suggestion-card";
    button.dataset.placeId = place.id;
    button.innerHTML = `
      <span class="suggestion-swatch" style="--swatch: ${place.palette}"></span>
      <span>
        <strong>${escapeHtml(shortName(place.name))}</strong>
        <small>${escapeHtml(place.detail.split(" · ")[1] ?? place.detail)}</small>
      </span>
    `;
    button.addEventListener("click", () => {
      elements.searchResults.replaceChildren();
      elements.searchStatus.textContent = "";
      selectPickerPlace(place);
    });
    elements.suggestionGrid.appendChild(button);
  });
}

function initMapPicker(): void {
  if (map) {
    window.setTimeout(() => map?.invalidateSize(), 80);
    return;
  }
  map = L.map(elements.mapPicker, {
    center: [pickerPlace.lat, pickerPlace.lon],
    zoom: 15,
    zoomControl: true,
    attributionControl: true,
    preferCanvas: true,
  });
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution:
      '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  }).addTo(map);
  setMarker(pickerPlace);
  map.on("click", async (event: L.LeafletMouseEvent) => {
    const place: SelectedPlace = {
      name: "随手点的位置",
      lat: event.latlng.lat,
      lon: event.latlng.lng,
    };
    selectPickerPlace(place, map?.getZoom() ?? 15);
    elements.searchResults.replaceChildren();
    elements.searchStatus.textContent = "正在给这个位置找名字…";
    try {
      const response = await fetch(
        `https://photon.komoot.io/reverse?lat=${place.lat.toFixed(6)}&lon=${place.lon.toFixed(6)}&lang=en`,
        { signal: AbortSignal.timeout(5500) },
      );
      if (!response.ok) throw new Error("Reverse lookup failed");
      const payload = (await response.json()) as PhotonResponse;
      const feature = payload.features?.[0];
      if (!feature) throw new Error("No place name");
      const named = placeFromPhoton(feature);
      if (pickerPlace.lat === place.lat && pickerPlace.lon === place.lon) {
        pickerPlace.name = named.name;
        updatePickerCopy();
      }
      elements.searchStatus.textContent = "";
    } catch {
      elements.searchStatus.textContent =
        "没找到地名，先用“随手点的位置”也可以。";
    }
  });
  window.setTimeout(() => map?.invalidateSize(), 80);
}

function placeFromPhoton(feature: PhotonFeature): SelectedPlace {
  const property = feature.properties;
  const street = [property.housenumber, property.street]
    .filter(Boolean)
    .join(" ");
  const parts = [
    property.name && property.name !== street ? property.name : "",
    street,
    property.district,
    property.city,
    property.country,
  ].filter((value, index, values): value is string =>
    Boolean(value && values.indexOf(value) === index),
  );
  return {
    name: parts.slice(0, 3).join(", ") || "地图上的一个小角落",
    lat: feature.geometry.coordinates[1],
    lon: feature.geometry.coordinates[0],
  };
}

function createSearchResult(place: SelectedPlace): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "search-result";
  const parts = place.name.split(", ");
  button.innerHTML = `
    <i data-lucide="map-pin"></i>
    <span>
      ${escapeHtml(parts[0] ?? place.name)}
      <small>${escapeHtml(parts.slice(1).join(", ") || `${formatCoordinate(place.lat, true)}, ${formatCoordinate(place.lon, false)}`)}</small>
    </span>
  `;
  createIcons({ icons: ICONS, root: button });
  button.addEventListener("click", () => {
    elements.searchResults.replaceChildren();
    elements.searchStatus.textContent = "";
    pickerPlace = { ...place, id: undefined };
    updatePickerCopy();
    map?.setView([place.lat, place.lon], 15, { animate: true });
    setMarker(pickerPlace);
  });
  return button;
}

async function searchPlaces(query: string): Promise<void> {
  const trimmed = query.trim();
  if (!trimmed) {
    elements.searchStatus.textContent = "先填一个城市、街道或者地标。";
    elements.searchInput.focus();
    return;
  }
  elements.searchResults.replaceChildren();
  elements.searchStatus.textContent = "正在搜索…";
  const submitButton = elements.searchForm.querySelector("button");
  if (submitButton) submitButton.disabled = true;
  try {
    const response = await fetch(
      `https://photon.komoot.io/api/?q=${encodeURIComponent(trimmed)}&limit=6&lang=en`,
      { signal: AbortSignal.timeout(7000) },
    );
    if (!response.ok) throw new Error("Search failed");
    const payload = (await response.json()) as PhotonResponse;
    const features = payload.features ?? [];
    if (features.length === 0) {
      elements.searchStatus.textContent =
        "没搜到。可以换大一点的地名，或者直接在地图上点。";
      return;
    }
    elements.searchStatus.textContent = `找到 ${features.length} 个结果，选一个就行。`;
    features.forEach((feature) => {
      elements.searchResults.appendChild(
        createSearchResult(placeFromPhoton(feature)),
      );
    });
  } catch {
    elements.searchStatus.textContent =
      "搜索服务暂时没响应，直接在地图上点一个位置也可以。";
  } finally {
    if (submitButton) submitButton.disabled = false;
  }
}

function openPicker(): void {
  pickerPlace = { ...currentPlace };
  updatePickerCopy();
  elements.searchResults.replaceChildren();
  elements.searchStatus.textContent = "";
  elements.searchInput.value = "";
  if (!elements.pickerDialog.open) elements.pickerDialog.showModal();
  initMapPicker();
  if (map) {
    map.setView([pickerPlace.lat, pickerPlace.lon], 15, { animate: false });
    setMarker(pickerPlace);
    window.setTimeout(() => map?.invalidateSize(), 190);
  }
}

async function shareBlock(): Promise<void> {
  updateUrl();
  try {
    await navigator.clipboard.writeText(window.location.href);
    showToast("链接已经复制好了。发给别人就能看到同一个街区。");
  } catch {
    const input = document.createElement("textarea");
    input.value = window.location.href;
    input.style.position = "fixed";
    input.style.opacity = "0";
    document.body.appendChild(input);
    input.select();
    document.execCommand("copy");
    input.remove();
    showToast("链接已经复制好了。");
  }
}

function roundedRect(
  context: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  context.beginPath();
  context.roundRect(x, y, width, height, radius);
}

function drawCover(
  context: CanvasRenderingContext2D,
  source: HTMLCanvasElement,
  x: number,
  y: number,
  width: number,
  height: number,
): void {
  const sourceRatio = source.width / source.height;
  const targetRatio = width / height;
  let sx = 0;
  let sy = 0;
  let sw = source.width;
  let sh = source.height;
  if (sourceRatio > targetRatio) {
    sw = source.height * targetRatio;
    sx = (source.width - sw) / 2;
  } else {
    sh = source.width / targetRatio;
    sy = (source.height - sh) / 2;
  }
  context.drawImage(source, sx, sy, sw, sh, x, y, width, height);
}

async function savePostcard(): Promise<void> {
  await document.fonts.ready;
  const canvas = document.createElement("canvas");
  canvas.width = 1600;
  canvas.height = 1200;
  const context = canvas.getContext("2d");
  if (!context) {
    showToast("浏览器没能生成这张明信片，再试一次。");
    return;
  }

  const phase = scene.getEnvironment().phase;
  const sky = context.createLinearGradient(0, 0, 1600, 1200);
  if (phase === "day") {
    sky.addColorStop(0, "#7db8c1");
    sky.addColorStop(0.55, "#b7d2c3");
    sky.addColorStop(1, "#f2d6a3");
  } else if (phase === "night") {
    sky.addColorStop(0, "#112d44");
    sky.addColorStop(0.55, "#2c5068");
    sky.addColorStop(1, "#667c83");
  } else {
    sky.addColorStop(0, "#b9717b");
    sky.addColorStop(0.52, "#eb9c78");
    sky.addColorStop(1, "#f2d09b");
  }
  context.fillStyle = sky;
  context.fillRect(0, 0, canvas.width, canvas.height);

  const sunGlow = context.createRadialGradient(1220, 245, 15, 1220, 245, 250);
  sunGlow.addColorStop(0, "rgba(255, 243, 190, .9)");
  sunGlow.addColorStop(0.24, "rgba(255, 220, 156, .38)");
  sunGlow.addColorStop(1, "rgba(255, 220, 156, 0)");
  context.fillStyle = sunGlow;
  context.fillRect(850, 0, 750, 600);

  context.save();
  roundedRect(context, 58, 84, 1484, 956, 42);
  context.clip();
  drawCover(context, scene.renderer.domElement, 58, 84, 1484, 956);
  const wash = context.createLinearGradient(0, 580, 0, 1040);
  wash.addColorStop(0, "rgba(28, 47, 47, 0)");
  wash.addColorStop(1, "rgba(25, 43, 44, .34)");
  context.fillStyle = wash;
  context.fillRect(58, 500, 1484, 540);
  context.restore();

  context.strokeStyle = "rgba(255, 250, 235, .72)";
  context.lineWidth = 3;
  roundedRect(context, 58, 84, 1484, 956, 42);
  context.stroke();

  context.fillStyle = "#263f3e";
  roundedRect(context, 82, 86, 62, 62, 17);
  context.fill();
  [
    ["#f3c26d", 96, 100],
    ["#ed795f", 112, 100],
    ["#ed795f", 96, 116],
    ["#f3c26d", 112, 116],
  ].forEach(([color, x, y]) => {
    context.fillStyle = String(color);
    roundedRect(context, Number(x), Number(y), 10, 10, 3);
    context.fill();
  });
  context.fillStyle = "#293f3f";
  context.font = '800 20px "Manrope Variable", sans-serif';
  context.letterSpacing = "3px";
  context.fillText("POCKET BLOCK", 155, 120);

  context.fillStyle = "#fff8e7";
  context.font = '600 68px "Microsoft YaHei", "PingFang SC", sans-serif';
  context.letterSpacing = "-2px";
  const title = `从${shortName(currentBlock.name)}截下的一小块。`;
  context.fillText(title, 76, 1073, 1320);

  context.font = '600 21px "Manrope Variable", sans-serif';
  context.letterSpacing = "0.6px";
  context.fillStyle = "rgba(255, 248, 231, .82)";
  context.fillText(
    `${formatCoordinate(currentPlace.lat, true)}  ·  ${formatCoordinate(currentPlace.lon, false)}`,
    80,
    1114,
  );

  context.textAlign = "right";
  context.fillStyle = "#fff8e7";
  context.font = '700 20px "Manrope Variable", sans-serif';
  context.letterSpacing = "1.2px";
  context.fillText("一小块会动的街区", 1512, 1080);
  context.font = '500 18px "Manrope Variable", sans-serif';
  context.fillStyle = "rgba(255, 248, 231, .72)";
  context.fillText("POCKETBLOCK / OPENSTREETMAP", 1512, 1111);

  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, "image/png", 0.95),
  );
  if (!blob) {
    showToast("明信片没能保存下来，再试一次。");
    return;
  }
  const link = document.createElement("a");
  const downloadableName = shortName(currentBlock.name)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  link.download = `pocket-block-${downloadableName || "postcard"}.png`;
  link.href = URL.createObjectURL(blob);
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 1500);
  showToast("明信片已经保存到下载目录。");
}

function applyInitialUrl(): SelectedPlace | undefined {
  const parameters = new URLSearchParams(window.location.search);
  const lat = parameters.has("lat") ? Number(parameters.get("lat")) : Number.NaN;
  const lon = parameters.has("lon") ? Number(parameters.get("lon")) : Number.NaN;
  const name = parameters.get("name");
  const hour = parameters.has("hour")
    ? Number(parameters.get("hour"))
    : Number.NaN;
  const weather = parameters.get("weather");

  if (Number.isFinite(hour) && parameters.has("hour")) {
    applyHour(Math.min(24, Math.max(0, hour)));
  }
  if (weather === "clear" || weather === "rain" || weather === "snow") {
    applyWeather(weather);
  }
  if (
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    Math.abs(lat) <= 85 &&
    Math.abs(lon) <= 180 &&
    name
  ) {
    return { lat, lon, name };
  }
  return undefined;
}

function wireEvents(): void {
  elements.placeTrigger.addEventListener("click", openPicker);
  elements.closePicker.addEventListener("click", () =>
    elements.pickerDialog.close(),
  );
  elements.pickerDialog.addEventListener("click", (event) => {
    if (event.target === elements.pickerDialog) {
      elements.pickerDialog.close();
    }
  });
  elements.buildButton.addEventListener("click", () => {
    void buildBlock(pickerPlace, { closePicker: true });
  });
  elements.searchForm.addEventListener("submit", (event) => {
    event.preventDefault();
    void searchPlaces(elements.searchInput.value);
  });
  elements.shareButton.addEventListener("click", () => void shareBlock());
  elements.postcardButton.addEventListener("click", () => void savePostcard());
  elements.timeSlider.addEventListener("input", () =>
    applyHour(Number(elements.timeSlider.value)),
  );
  elements.weatherButtons.forEach((button) => {
    button.addEventListener("click", () => {
      const weather = button.dataset.weather;
      if (weather === "clear" || weather === "rain" || weather === "snow") {
        applyWeather(weather);
      }
    });
  });
  elements.motionButton.addEventListener("click", () =>
    setMotion(!motionOn),
  );
  elements.resetButton.addEventListener("click", () => {
    scene.resetView();
    showToast("镜头已经回到中间。");
  });
  window.addEventListener("keydown", (event) => {
    if (
      event.key.toLowerCase() === "g" &&
      !elements.pickerDialog.open &&
      elements.loader.hidden &&
      !(event.target instanceof HTMLInputElement)
    ) {
      openPicker();
    }
  });
}

function init(): void {
  createIcons({ icons: ICONS });
  buildSuggestions();
  wireEvents();
  updateBlockUI(currentBlock, currentPlace);
  applyHour(17.2);
  applyWeather("clear");
  const sharedPlace = applyInitialUrl();
  urlSyncAllowed = true;
  if (sharedPlace) {
    currentPlace = sharedPlace;
    pickerPlace = { ...sharedPlace };
    void buildBlock(currentPlace, { closePicker: false, announce: false });
  }
  window.setTimeout(() => {
    document.querySelector(".drag-note")?.classList.add("is-settled");
  }, 900);
}

init();
