export type RouteDirection = 'south' | 'north';
export type RouteRole = 'primary' | 'background';
export type ComfortLevel = 0 | 1 | 2 | 3; // 0-未知, 1-舒适, 2-较舒适, 3-拥挤
export type WeatherCondition = 'CLEAR' | 'CLOUDY' | 'MIST' | 'RAIN' | 'STORM';
export type TimeOfDayMode = 'auto' | 'day' | 'sunset' | 'night';
export type BasemapMode = 'diorama' | 'google-vec' | 'google-img';
export type OrientationMode = 'vertical' | 'horizontal';
export type CameraPresetId =
  | 'overview'
  | 'start-shenbei'
  | 'loop-747'
  | 'school-xindu'
  | 'school-tianyuan'
  | 'humin-rd'
  | 'xinzhuang-hub';

export type RailKind = 'metro-1' | 'metro-5' | 'suburban-jinshan' | 'national-rail';
export type TrainLivery =
  | 'metro-1'
  | 'metro-5'
  | 'jinshan-crh6a'
  | 'hsr-fuxing'
  | 'hsr-hexie'
  | 'rail-green';

export type LatLonTuple = [number, number]; // [lat, lon]

export interface WorldPoint {
  x: number;
  y: number;
}

export interface OsmStopData {
  id: string;
  name: string;
  lat: number;
  lon: number;
  s: number;
}

export interface OsmRouteData {
  id: string;
  relId: number;
  lineName: string;
  direction: RouteDirection;
  role: RouteRole;
  osmName: string;
  from: string;
  to: string;
  openingHours: string;
  path: LatLonTuple[];
  stops: OsmStopData[];
}

export interface OsmRoadData {
  id: number;
  name: string;
  kind: string;
  lanes: number;
  path: LatLonTuple[];
}

export interface OsmBuildingData {
  id: number;
  name: string;
  kind: string;
  ring: LatLonTuple[];
}

export interface OsmLandmarkData {
  id: number;
  name: string;
  category: 'home' | 'school' | 'campus' | 'park' | 'poi';
  ring: LatLonTuple[];
}

export interface OsmParkData {
  id: number;
  name: string;
  ring: LatLonTuple[];
}

export interface OsmWaterwayData {
  id: number;
  name: string;
  isArea: boolean;
  path: LatLonTuple[];
}

export interface OsmPitchData {
  id: number;
  name: string;
  sport: string;
  ring: LatLonTuple[];
}

export interface OsmZoneData {
  id: number;
  name: string;
  kind: 'residential' | 'kindergarten' | 'facility' | 'grassland';
  ring: LatLonTuple[];
}

export interface OsmPoiNodeData {
  id: number;
  name: string;
  kind: string;
  lat: number;
  lon: number;
}

export interface OsmRailRouteData {
  id: string;
  relId: number;
  lineName: string;
  kind: RailKind;
  direction: RouteDirection;
  from: string;
  to: string;
  path: LatLonTuple[];
  stops: OsmStopData[];
}

export interface CorridorOsmData {
  generatedAt: string;
  origin: { lat: number; lon: number };
  attribution: string;
  routes: OsmRouteData[];
  railRoutes?: OsmRailRouteData[];
  roads: OsmRoadData[];
  buildings: OsmBuildingData[];
  landmarks: OsmLandmarkData[];
  parks: OsmParkData[];
  waterways: OsmWaterwayData[];
  pitches?: OsmPitchData[];
  zones?: OsmZoneData[];
  poiNodes?: OsmPoiNodeData[];
}

export interface RouteScheduleConfig {
  id: string;
  lineName: string;
  shortLabel: string;
  role: RouteRole;
  l2Supported: boolean;
  color: string;
  livery: 'shanghai-orange' | 'minhang-blue' | 'express-indigo' | 'corridor-teal' | 'corridor-slate';
  firstBus: string;
  lastBus: string;
  peakHeadwayMin: number;
  offPeakHeadwayMin: number;
  weekdayOnly?: boolean;
  scheduleSource?: 'timetable' | 'headway';
  corridorEntryOffsetMin?: {
    south?: number;
    north?: number;
  };
  departuresByDirection?: {
    south?: string[];
    north?: string[];
  };
  note: string;
}

/**
 * Exact 31-field output schema from data.sh.gov.cn "公交实时信息" (Shanghai MaaS / 随申行).
 */
export interface ShOpenBusRecord {
  indexId?: number | string;
  lineId?: string;
  lineName?: string;
  stopId?: string;
  stopName?: string;
  startStopName?: string;
  endStopName?: string;
  startEarlyLateTime?: string;
  endEarlyLateTime?: string;
  upDown?: string | number; // 0-上行, 1-下行
  type?: string | number; // 1-公交, 2-地铁, 3-轮渡
  lon?: string | number;
  lat?: string | number;
  currentBusDistance?: string | number;
  currentBusArriveTime?: string | number;
  currentBusComfort?: string | number; // 0-未知, 1-舒适, 2-较舒适, 3-拥挤
  currentBusStopCount?: string | number;
  currentLicensePlate?: string;
  currentBarrierFree?: boolean | string;
  nextBusDistance?: string | number;
  nextBusArriveTime?: string | number;
  nextBusStopCount?: string | number;
  nextLicensePlate?: string;
  nextBarrierFree?: boolean | string;
  direction?: string | number; // 0-上行, 1-下行
  scheduleCode?: number | string; // -1-不在运营时间, 0-暂无实时数据, 1-等待首站发车
  scheduleMsgDefault?: string;
  scheduleMsgShort?: string;
  vehicle?: string;
  time?: string;
  countdown?: string;
}

export interface LiveBusArrival {
  lineName: string;
  direction: RouteDirection;
  targetStopName: string;
  slot: 'current' | 'next';
  distanceMeters: number | null;
  arriveTimeMin: number | null;
  stopsAway: number | null;
  comfort: ComfortLevel;
  licensePlate: string | null;
  barrierFree: boolean | null;
  scheduleCode: number | null;
  scheduleMsg: string | null;
  countdown: string | null;
  source: 'live' | 'manual';
  updatedAt: string;
}

export interface LiveBusApiResponse {
  source: 'live' | 'fallback';
  line: string;
  stop: string;
  dir: RouteDirection;
  fetchedAt: string;
  configured: {
    hasToken: boolean;
    hasUrl: boolean;
  };
  arrivals: LiveBusArrival[];
  message: string | null;
}

export interface LiveHealthResponse {
  hasToken: boolean;
  hasUrl: boolean;
  mode: 'l2-ready' | 'l1-sim';
  supportedLines: string[];
}

export interface WeatherApiResponse {
  source: 'live' | 'fallback';
  fetchedAt: string;
  tempC: number;
  humidityPct: number;
  windSpeedKmh: number;
  windDirDeg: number;
  weatherCode: number;
  condition: WeatherCondition;
  label: string;
}

export interface WorldPalette {
  modeName: 'day' | 'dawn' | 'sunset' | 'night';
  isDark: boolean;
  landBg: string;
  parkBg: string;
  waterBg: string;
  waterStroke: string;
  buildingBg: string;
  buildingStroke: string;
  homeHighlightBg: string;
  homeHighlightStroke: string;
  schoolHighlightBg: string;
  schoolHighlightStroke: string;
  roadPrimaryBg: string;
  roadSecondaryBg: string;
  roadMinorBg: string;
  roadLine: string;
  walkPath: string;
  stopFill: string;
  stopStroke: string;
  labelText: string;
  mutedText: string;
  pillBg: string;
  pillBorder: string;
  ambientTint: string;
}

export interface WorldStop {
  id: string;
  name: string;
  x: number;
  y: number;
  s: number;
}

export interface RouteGeometry {
  id: string;
  lineName: string;
  shortLabel: string;
  direction: RouteDirection;
  destinationName: string;
  role: RouteRole;
  l2Supported: boolean;
  color: string;
  livery: RouteScheduleConfig['livery'];
  firstBus: string;
  lastBus: string;
  peakHeadwayMin: number;
  offPeakHeadwayMin: number;
  weekdayOnly: boolean;
  scheduleSource: 'timetable' | 'headway';
  corridorEntryOffsetMin: number;
  fixedDepartures: string[];
  note: string;
  points: WorldPoint[];
  cumS: number[];
  totalLength: number;
  stops: WorldStop[];
  signalIntersections: Array<{
    intersectionId: string;
    s: number;
  }>;
}

export interface WorldRoad {
  id: number;
  name: string;
  kind: string;
  lanes: number;
  points: WorldPoint[];
}

export interface WorldBuilding {
  id: number;
  name: string;
  kind: string;
  ring: WorldPoint[];
}

export interface WorldLandmark {
  id: number;
  name: string;
  category: 'home' | 'school' | 'campus' | 'park' | 'poi';
  ring: WorldPoint[];
  center: WorldPoint;
}

export interface WorldPark {
  id: number;
  name: string;
  ring: WorldPoint[];
}

export interface WorldWaterway {
  id: number;
  name: string;
  isArea: boolean;
  points: WorldPoint[];
}

export interface WorldPitch {
  id: number;
  name: string;
  sport: string;
  ring: WorldPoint[];
  center: WorldPoint;
}

export interface WorldZone {
  id: number;
  name: string;
  kind: 'residential' | 'kindergarten' | 'facility' | 'grassland';
  ring: WorldPoint[];
  center: WorldPoint;
}

export interface WorldPoiNode {
  id: number;
  name: string;
  kind: string;
  x: number;
  y: number;
}

export interface WalkConnector {
  id: string;
  label: string;
  shortTag?: string;
  kind?: 'outbound' | 'return';
  distanceMeters: number;
  walkMinutes: number;
  points: WorldPoint[];
  badgePoint?: WorldPoint;
}

export interface SignalIntersection {
  id: string;
  name: string;
  x: number;
  y: number;
  cycleSec: number;
  greenSec: number;
  amberSec: number;
  offsetSec: number;
}

export type SignalPhase = 'GREEN' | 'AMBER' | 'RED';

export interface RailRouteGeometry {
  id: string;
  lineName: string;
  shortLabel: string;
  kind: RailKind;
  direction: RouteDirection;
  destinationName: string;
  color: string;
  livery: TrainLivery;
  points: WorldPoint[];
  cumS: number[];
  totalLength: number;
  stops: WorldStop[];
}

export interface WorldRailStation {
  id: string;
  name: string;
  x: number;
  y: number;
  lines: string[];
  isHub: boolean;
}

export interface RailScheduleEntry {
  trainNo: string;
  time: string;
  service: 'local' | 'express';
  to: string;
  from?: string;
  livery?: TrainLivery;
  carCount?: number;
  speedMps?: number;
  serviceLabel?: string;
  stopsAtXinzhuang?: boolean;
  originatesAtXinzhuang?: boolean;
  terminatesAtXinzhuang?: boolean;
  routeNote?: string;
}

export interface RailScheduleConfig {
  id: string;
  lineName: string;
  shortLabel: string;
  kind: RailKind;
  color: string;
  livery: TrainLivery;
  carCount: number;
  firstTrain: string;
  lastTrain: string;
  peakHeadwayMin: number;
  offPeakHeadwayMin: number;
  eveningHeadwayMin?: number;
  cruiseSpeedMps: number;
  expressSpeedMps?: number;
  dwellSec: number;
  alternatingDestinations?: string[];
  departuresByDirection?: {
    south?: RailScheduleEntry[];
    north?: RailScheduleEntry[];
  };
  note: string;
}

export interface TrainAgent {
  id: string;
  routeId: string;
  kind: RailKind;
  lineName: string;
  trainNo: string;
  serviceLabel: string;
  direction: RouteDirection;
  originName?: string;
  destinationName: string;
  routeNote?: string;
  color: string;
  livery: TrainLivery;
  carCount: number;
  s: number;
  x: number;
  y: number;
  headingRad: number;
  speedMps: number;
  state: 'CRUISING' | 'DWELLING' | 'PASS_THROUGH';
  dwellRemainingSec: number;
  currentStationName: string | null;
  nextStationName: string | null;
  stopsAtXinzhuang: boolean;
}

export interface CorridorWorld {
  bounds: { minX: number; maxX: number; minY: number; maxY: number };
  routes: RouteGeometry[];
  routeById: Map<string, RouteGeometry>;
  railRoutes: RailRouteGeometry[];
  railRouteById: Map<string, RailRouteGeometry>;
  railStations: WorldRailStation[];
  roads: WorldRoad[];
  buildings: WorldBuilding[];
  landmarks: WorldLandmark[];
  parks: WorldPark[];
  waterways: WorldWaterway[];
  pitches: WorldPitch[];
  zones: WorldZone[];
  poiNodes: WorldPoiNode[];
  walkConnectors: WalkConnector[];
  intersections: SignalIntersection[];
  sampleRouteAt: (route: RouteGeometry | RailRouteGeometry, s: number) => {
    x: number;
    y: number;
    tangentRad: number;
  };
}

export interface BusAgent {
  id: string;
  routeId: string;
  lineName: string;
  shortLabel: string;
  direction: RouteDirection;
  destinationName: string;
  role: RouteRole;
  color: string;
  livery: RouteScheduleConfig['livery'];
  s: number;
  x: number;
  y: number;
  headingRad: number;
  speedMps: number;
  state: 'CRUISING' | 'DWELLING' | 'SIGNAL_HOLD' | 'QUEUED';
  dwellRemainingSec: number;
  dwellTotalSec: number;
  currentStopName: string | null;
  nextStopName: string | null;
  nextStopIndex: number;
  etaSchoolMin: number | null;
  terminusDeparture?: string | null;
  liveSource: 'sim' | 'live' | 'manual';
  licensePlate: string | null;
  comfort: ComfortLevel;
  barrierFree: boolean | null;
  liveUpdatedAt: string | null;
}

export interface AmbientVehicle {
  id: string;
  routeId: string;
  s: number;
  x: number;
  y: number;
  headingRad: number;
  speedMps: number;
  maxSpeedMps: number;
  lengthM: number;
  widthM: number;
  color: string;
  kind: 'sedan' | 'suv' | 'taxi';
  braking: boolean;
  laneOffsetM: number;
}

export interface PedestrianAgent {
  id: string;
  role: 'student' | 'resident';
  x: number;
  y: number;
  headingRad: number;
  phase: number;
  state: 'WALKING_TO_STOP' | 'WAITING' | 'BOARDING' | 'ALIGHTING_WALK';
  shirtColor: string;
  backpackColor: string | null;
  stopName: string;
  direction: RouteDirection;
  isWalking: boolean;
}

export interface CommuteOption {
  lineName: string;
  shortLabel: string;
  color: string;
  l2Supported: boolean;
  scheduleSource?: 'timetable' | 'headway';
  source: 'sim' | 'live' | 'manual';
  boardingStopName: string;
  alightingStopName: string;
  walkStartMin: number;
  waitMin: number | null;
  rideMin: number;
  walkEndMin: number;
  totalMin: number | null;
  etaSchoolClock: string | null;
  beatsBell: boolean | null;
  stopsAway: number | null;
  distanceMeters: number | null;
  licensePlate: string | null;
  comfort: ComfortLevel;
  barrierFree: boolean | null;
  scheduleMsg: string | null;
  note: string;
  isRecommended: boolean;
}

export interface CommuteSummary {
  clockSec: number;
  clockLabel: string;
  targetBellClock: string;
  options: CommuteOption[];
  bikeTotalMin: number;
  walkTotalMin: number;
}

export interface LayerVisibility {
  buildings: boolean;
  routes: boolean;
  stops: boolean;
  signals: boolean;
  walkPaths: boolean;
  rail: boolean;
  traffic: boolean;
  pedestrians: boolean;
  labels: boolean;
  weather: boolean;
}

export interface StopRouteTimetable {
  routeId: string;
  lineName: string;
  shortLabel: string;
  color: string;
  direction: RouteDirection;
  destinationName: string;
  role: RouteRole;
  scheduleSource: 'timetable' | 'headway';
  firstBus: string;
  lastBus: string;
  nextArrivalMin: number | null;
  nextBusLabel: string | null;
  upcomingArrivals: string[];
  allDayTimes: string[];
}

export interface StopTimetableSummary {
  stopName: string;
  clockLabel: string;
  routes: StopRouteTimetable[];
}

export interface CloudCommuterPreference {
  ownerId: string;
  targetBellMin: number;
  orientation: OrientationMode;
  timeOfDayMode: TimeOfDayMode;
  basemapMode: BasemapMode;
  layers: LayerVisibility;
  updatedAtMs: number;
}

export interface CloudCalibrationLog {
  id: string;
  ownerId: string;
  lineName: string;
  mode: 'stops' | 'minutes';
  value: number;
  stopName: string;
  note?: string;
  createdAtMs: number;
}

export interface CloudSyncState {
  authReady: boolean;
  user: {
    uid: string;
    displayName: string;
    email: string | null;
  } | null;
  saving: boolean;
  hasCloudPreference: boolean;
  lastSavedLabel: string | null;
  authFallbackUrl: string | null;
  errorMessage: string | null;
  calibrationLogs: CloudCalibrationLog[];
}

export interface AirQualityApiResponse {
  source: 'live' | 'unavailable';
  fetchedAt: string;
  aqi: number | null;
  aqiDisplay: string | null;
  indexCode: string | null;
  indexName: string | null;
  category: string | null;
  dominantPollutant: string | null;
  colorCss: string | null;
  healthAdvice: string | null;
  error: string | null;
}

export interface RouteAlternativeMetric {
  distanceMeters: number;
  durationMin: number;
  staticDurationMin: number;
  trafficDelayMin: number;
}

export interface CommuteRoutesApiResponse {
  source: 'live' | 'unavailable';
  fetchedAt: string;
  drive: RouteAlternativeMetric | null;
  walk: RouteAlternativeMetric | null;
  bicycle: RouteAlternativeMetric | null;
  error: string | null;
}

export interface CorridorSnapshotResponse {
  fetchedAt: string;
  weather: WeatherApiResponse;
  l2Health: LiveHealthResponse;
  airQuality: AirQualityApiResponse;
  commuteRoutes: CommuteRoutesApiResponse;
  maps: {
    configured: boolean;
    roadmapAttribution: string | null;
    satelliteAttribution: string | null;
  };
}

export interface HudSnapshot {
  clockLabel: string;
  isLiveClock: boolean;
  speedMultiplier: number;
  paused: boolean;
  orientation: OrientationMode;
  timeOfDayMode: TimeOfDayMode;
  basemapMode: BasemapMode;
  weather: WeatherApiResponse;
  airQuality: AirQualityApiResponse | null;
  commuteRoutes: CommuteRoutesApiResponse | null;
  mapsAttribution: string | null;
  mapsErrorBanner: string | null;
  l2Health: LiveHealthResponse;
  activeBusCount: number;
  activeTrainCount: number;
  liveTrackedCount: number;
  selectedBus: BusAgent | null;
  selectedTrain: TrainAgent | null;
  selectedStop: StopTimetableSummary | null;
  followSelected: boolean;
  commute: CommuteSummary;
  layers: LayerVisibility;
  lastL2SyncLabel: string;
  cloud: CloudSyncState;
}
