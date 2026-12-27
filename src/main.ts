import { onAuthStateChanged, type User } from 'firebase/auth';
import type { Unsubscribe } from 'firebase/firestore';
import corridorOsmRaw from '../data/corridor-osm.json';
import corridorRailScheduleRaw from '../data/corridor-rail-schedule.json';
import corridorScheduleRaw from '../data/corridor-schedule.json';
import './style.css';
import {
  addCalibrationLog,
  deleteCalibrationLog,
  saveCommuterPreference,
  subscribeUserCloudState,
} from './api/cloudSync';
import { fetchCorridorSnapshot, fetchLiveBus, fetchLiveHealth, fetchWeather } from './api/liveBus';
import {
  auth,
  getStandaloneAuthUrl,
  isEmbeddedFrame,
  signInWithGoogle,
  signOutGoogle,
} from './firebase';
import { CorridorRenderer } from './render/corridorRenderer';
import { BusSimulation } from './sim/busSim';
import { PedestrianSim } from './sim/pedestrianSim';
import { RailSimulation } from './sim/railSim';
import { AmbientTrafficSim } from './sim/trafficSim';
import type {
  AirQualityApiResponse,
  BasemapMode,
  CameraPresetId,
  CloudCalibrationLog,
  CloudSyncState,
  CommuteRoutesApiResponse,
  CorridorOsmData,
  HudSnapshot,
  LayerVisibility,
  LiveBusArrival,
  LiveHealthResponse,
  RailScheduleConfig,
  RouteScheduleConfig,
  TimeOfDayMode,
  WeatherApiResponse
} from './types/bus';
import { CorridorHud } from './ui/hud';
import { buildCorridorWorld } from './world/corridorWorld';
import { resolveWorldPalette } from './world/weather';

const WEATHER_POLL_MS = 5 * 60 * 1000;
const L2_POLL_MS = 120 * 1000;
const L2_COMMUTE_LINES = ['闵行21路', '747路'] as const;
const BOARDING_STOP = '中春路申北路';

function formatSyncTimeLabel(isoOrDate: Date | string): string {
  const d = typeof isoOrDate === 'string' ? new Date(isoOrDate) : isoOrDate;
  if (Number.isNaN(d.getTime())) return '刚刚';
  return d.toLocaleTimeString('en-GB', {
    timeZone: 'Asia/Shanghai',
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  });
}

function bootstrap(): void {
  const canvas = document.getElementById('world-canvas') as HTMLCanvasElement | null;
  const hudRoot = document.getElementById('hud-root');
  if (!canvas || !hudRoot) {
    throw new Error('Missing #world-canvas or #hud-root element');
  }

  const osm = corridorOsmRaw as unknown as CorridorOsmData;
  const schedules = corridorScheduleRaw as unknown as RouteScheduleConfig[];
  const railSchedules = corridorRailScheduleRaw as unknown as RailScheduleConfig[];
  const world = buildCorridorWorld(osm, schedules);
  const sim = new BusSimulation(world);
  const railSim = new RailSimulation(world, railSchedules);
  const trafficSim = new AmbientTrafficSim(world);
  const pedSim = new PedestrianSim(world);

  // If opened late at night when buses are out of service, start on morning commute peak
  const initHour = sim.getClockHour();
  if (initHour < 5.75 || initHour >= 22.5) {
    sim.jumpToClockMin(7 * 60 + 5);
  }
  pedSim.resetForClock(sim.getClockHour());
  railSim.rebuildForClock(sim.simClockSec);

  const renderer = new CorridorRenderer(canvas, world);

  let timeOfDayMode: TimeOfDayMode = 'auto';
  let basemapMode: BasemapMode = 'diorama';
  let selectedBusId: string | null = null;
  let selectedTrainId: string | null = null;
  let selectedStopName: string | null = null;
  let selectedStopKind: 'bus' | 'rail' = 'bus';
  let followSelected = false;
  let lastL2SyncLabel = '未同步 (L1 推算)';
  let l2QuotaLimited = false;

  const layers: LayerVisibility = {
    buildings: true,
    routes: true,
    stops: true,
    signals: true,
    walkPaths: true,
    rail: true,
    traffic: true,
    pedestrians: true,
    labels: true,
    weather: true
  };

  let weather: WeatherApiResponse = {
    source: 'fallback',
    fetchedAt: new Date().toISOString(),
    tempC: 18,
    humidityPct: 60,
    windSpeedKmh: 8,
    windDirDeg: 110,
    weatherCode: 0,
    condition: 'CLEAR',
    label: '晴朗'
  };

  let l2Health: LiveHealthResponse = {
    hasToken: false,
    hasUrl: false,
    mode: 'l1-sim',
    supportedLines: ['747路', '闵行21路', '708路', '莘庄工业区2路', '闵行17路']
  };

  let airQuality: AirQualityApiResponse | null = null;
  let commuteRoutes: CommuteRoutesApiResponse | null = null;
  let mapsRoadmapAttribution: string | null = null;
  let mapsSatelliteAttribution: string | null = null;
  let mapsTileError: string | null = null;
  let mapsSnapshotError: string | null = null;
  let mapsAlertDismissed = false;

  let cloudUnsub: Unsubscribe | null = null;
  let restoredPrefForUid: string | null = null;
  const cloudState: CloudSyncState = {
    authReady: false,
    user: null,
    saving: false,
    hasCloudPreference: false,
    lastSavedLabel: null,
    authFallbackUrl: isEmbeddedFrame() ? getStandaloneAuthUrl() : null,
    errorMessage: null,
    calibrationLogs: [],
  };

  let hudDirty = true;

  renderer.setTileErrorHandler((msg) => {
    if (msg !== mapsTileError) {
      mapsTileError = msg;
      if (msg) mapsAlertDismissed = false;
      hudDirty = true;
    }
  });

  const buildSnapshot = (): HudSnapshot => {
    const selectedBus = selectedBusId ? sim.getBusById(selectedBusId) : null;
    if (selectedBusId && !selectedBus) {
      selectedBusId = null;
      followSelected = false;
    }
    const selectedTrain = selectedTrainId ? railSim.getTrainById(selectedTrainId) : null;
    if (selectedTrainId && !selectedTrain) {
      selectedTrainId = null;
      followSelected = false;
    }
    const activeTrains = layers.rail ? railSim.getActiveTrains() : [];
    const selectedStop = selectedStopName
      ? selectedStopKind === 'rail'
        ? railSim.getStationTimetable(selectedStopName)
        : sim.getStopTimetable(selectedStopName)
      : null;

    const activeMapsAttr =
      basemapMode === 'google-img'
        ? mapsSatelliteAttribution
        : basemapMode === 'google-vec'
          ? mapsRoadmapAttribution
          : null;
    const rawMapsError = mapsTileError ?? mapsSnapshotError;
    const mapsErrorBanner = mapsAlertDismissed ? null : rawMapsError;

    return {
      clockLabel: sim.getClockLabel(),
      isLiveClock: sim.isLiveClock,
      speedMultiplier: sim.speedMultiplier,
      paused: sim.paused,
      orientation: renderer.getOrientation(),
      timeOfDayMode,
      basemapMode,
      weather,
      airQuality,
      commuteRoutes,
      mapsAttribution: activeMapsAttr,
      mapsErrorBanner,
      l2Health,
      activeBusCount: sim.getActiveBuses().length,
      activeTrainCount: activeTrains.length,
      liveTrackedCount: sim.getLiveTrackedCount(),
      selectedBus,
      selectedTrain,
      selectedStop,
      followSelected,
      commute: sim.getCommuteSummary(),
      layers: { ...layers },
      lastL2SyncLabel,
      cloud: {
        ...cloudState,
        user: cloudState.user ? { ...cloudState.user } : null,
        calibrationLogs: [...cloudState.calibrationLogs],
      },
    };
  };

  const syncHudNow = (): void => {
    hud.update(buildSnapshot());
    hudDirty = false;
  };

  const pollLiveBuses = async (force = false): Promise<void> => {
    if (l2Health.mode !== 'l2-ready') {
      if (force) {
        hud.showToast('当前未配置 SH_DATA_TOKEN，正在运行 L1 时刻表与信号灯推算');
      }
      return;
    }

    const responses = await Promise.all(
      L2_COMMUTE_LINES.map((line) => fetchLiveBus(line, BOARDING_STOP, 'south', force))
    );

    const allArrivals: LiveBusArrival[] = [];
    let anyLive = false;
    let firstMessage: string | null = null;
    for (const res of responses) {
      if (res.source === 'live') anyLive = true;
      if (!firstMessage && res.message) firstMessage = res.message;
      if (res.arrivals.length > 0) {
        allArrivals.push(...res.arrivals);
      }
    }

    if (allArrivals.length > 0) {
      sim.applyLiveArrivals(allArrivals);
    }

    const hitQuota = Boolean(
      firstMessage && (firstMessage.includes('-2903052') || firstMessage.includes('超过阈值')),
    );
    l2QuotaLimited = hitQuota && !anyLive;

    lastL2SyncLabel = anyLive
      ? `${formatSyncTimeLabel(new Date())} (L2)`
      : hitQuota
        ? '配额已满 (回退 L1)'
        : `${formatSyncTimeLabel(new Date())} (回退 L1)`;

    if (force) {
      hud.showToast(
        anyLive
          ? `已刷新 L2 实时公交数据（追踪 ${allArrivals.length} 班车）`
          : firstMessage ?? 'L2 接口暂未返回实车，已回退 L1 时刻推算'
      );
    }
    hudDirty = true;
  };

  const refreshCorridorSnapshot = async (includeL2Poll = false): Promise<void> => {
    const snap = await fetchCorridorSnapshot();
    if (snap) {
      weather = snap.weather;
      l2Health = snap.l2Health;
      airQuality = snap.airQuality;
      commuteRoutes = snap.commuteRoutes;
      mapsRoadmapAttribution = snap.maps.roadmapAttribution;
      mapsSatelliteAttribution = snap.maps.satelliteAttribution;

      const snapshotErrors: string[] = [];
      if (snap.maps.configured) {
        if (snap.airQuality.source !== 'live' && snap.airQuality.error) {
          snapshotErrors.push(snap.airQuality.error);
        }
        if (snap.commuteRoutes.source !== 'live' && snap.commuteRoutes.error) {
          snapshotErrors.push(snap.commuteRoutes.error);
        }
      }
      const nextErr = snapshotErrors.length > 0 ? snapshotErrors.join(' · ') : null;
      if (nextErr !== mapsSnapshotError) {
        mapsSnapshotError = nextErr;
        if (nextErr) mapsAlertDismissed = false;
      }

      if (includeL2Poll) {
        if (l2Health.mode === 'l2-ready') {
          await pollLiveBuses(false);
        } else {
          lastL2SyncLabel = '未配置 (L1 推算)';
        }
      }
      hudDirty = true;
      return;
    }

    // Graceful fallback when running against Cloudflare Worker without /api/corridor/snapshot
    weather = await fetchWeather();
    if (includeL2Poll) {
      l2Health = await fetchLiveHealth();
      if (l2Health.mode === 'l2-ready') {
        await pollLiveBuses(false);
      } else {
        lastL2SyncLabel = '未配置 (L1 推算)';
      }
    }
    hudDirty = true;
  };

  const refreshL2HealthAndBuses = async (force = false): Promise<void> => {
    l2Health = await fetchLiveHealth();
    if (l2Health.mode === 'l2-ready') {
      await pollLiveBuses(force);
    } else {
      lastL2SyncLabel = '未配置 (L1 推算)';
      if (force) {
        hud.showToast('未检测到随申行实时接口密钥，继续使用 L1 高精度仿真');
      }
    }
    hudDirty = true;
  };

  const ensureSignedInForCloudAction = async (): Promise<User | null> => {
    if (auth.currentUser) return auth.currentUser;
    cloudState.saving = true;
    cloudState.errorMessage = null;
    syncHudNow();
    const res = await signInWithGoogle();
    cloudState.saving = false;
    if (res.user) {
      cloudState.authFallbackUrl = null;
      cloudState.errorMessage = null;
      syncHudNow();
      return res.user;
    }
    if (res.needsStandaloneWindow) {
      cloudState.authFallbackUrl = getStandaloneAuthUrl();
    }
    if (res.errorMessage) {
      cloudState.errorMessage = res.errorMessage;
      hud.showToast(res.errorMessage);
      hud.openCloudPanel();
    }
    syncHudNow();
    return null;
  };

  const persistPreferencesNow = async (promptSignIn: boolean, silent = false): Promise<void> => {
    const user = promptSignIn ? await ensureSignedInForCloudAction() : auth.currentUser;
    if (!user) return;
    cloudState.saving = true;
    cloudState.errorMessage = null;
    syncHudNow();
    try {
      await saveCommuterPreference(
        user.uid,
        {
          targetBellMin: sim.targetBellMin,
          orientation: renderer.getOrientation(),
          timeOfDayMode,
          basemapMode,
          layers: { ...layers },
        },
        cloudState.hasCloudPreference,
      );
      cloudState.hasCloudPreference = true;
      cloudState.lastSavedLabel = formatSyncTimeLabel(new Date());
      if (!silent) {
        hud.showToast('已同步通勤与沙盘偏好至云端');
      }
    } catch (err) {
      cloudState.errorMessage =
        err instanceof Error ? `云端保存失败：${err.message}` : '云端保存失败，请检查网络或权限。';
      hud.showToast('云端保存失败，请打开云同步面板查看详情');
    } finally {
      cloudState.saving = false;
      syncHudNow();
    }
  };

  const hud = new CorridorHud(hudRoot, {
    onPreset: (preset: CameraPresetId) => {
      followSelected = false;
      renderer.setPreset(preset);
      hudDirty = true;
    },
    onOrientationChange: (mode) => {
      renderer.setOrientation(mode);
      hud.setActivePreset('overview');
      hudDirty = true;
    },
    onTogglePause: () => {
      sim.setPaused(!sim.paused);
      syncHudNow();
    },
    onSpeedChange: (mult) => {
      sim.setSpeedMultiplier(mult);
      sim.setPaused(false);
      syncHudNow();
    },
    onTimeJump: (val) => {
      if (val === 'live') {
        sim.setLiveMode();
        if (l2Health.mode === 'l2-ready') {
          void pollLiveBuses(true);
        }
      } else {
        sim.jumpToClockMin(val);
        sim.setPaused(false);
      }
      pedSim.resetForClock(sim.getClockHour());
      railSim.rebuildForClock(sim.simClockSec);
      syncHudNow();
    },
    onTimeOfDayChange: (mode) => {
      timeOfDayMode = mode;
      syncHudNow();
    },
    onBasemapChange: (mode) => {
      basemapMode = mode;
      mapsTileError = null;
      renderer.setBasemapMode(mode);
      syncHudNow();
      if (mode !== 'diorama' && (!mapsRoadmapAttribution || !mapsSatelliteAttribution)) {
        window.setTimeout(() => {
          void refreshCorridorSnapshot(false);
        }, 1200);
      }
    },
    onToggleLayer: (layer) => {
      layers[layer] = !layers[layer];
      syncHudNow();
    },
    onRefreshL2: () => {
      void refreshL2HealthAndBuses(true);
    },
    onManualCalibration: (lineName, stopsAway, etaMin, saveToCloud, note) => {
      sim.injectManualCalibration(lineName, stopsAway, etaMin);
      lastL2SyncLabel = `${formatSyncTimeLabel(new Date())} (人工校时)`;
      syncHudNow();
      if (saveToCloud) {
        void (async () => {
          const user = await ensureSignedInForCloudAction();
          if (!user) return;
          cloudState.saving = true;
          cloudState.errorMessage = null;
          syncHudNow();
          try {
            await addCalibrationLog(user.uid, {
              lineName,
              mode: stopsAway !== null ? 'stops' : 'minutes',
              value: stopsAway !== null ? stopsAway : (etaMin ?? 5),
              stopName: BOARDING_STOP,
              note,
            });
            cloudState.lastSavedLabel = formatSyncTimeLabel(new Date());
            hud.showToast(`已将 ${lineName} 手动校时记录同步至云端`);
          } catch (err) {
            cloudState.errorMessage =
              err instanceof Error ? `校时记录保存失败：${err.message}` : '校时记录保存失败';
            hud.openCloudPanel();
          } finally {
            cloudState.saving = false;
            syncHudNow();
          }
        })();
      }
    },
    onTargetBellChange: (bellMin) => {
      sim.setTargetBellMin(bellMin);
      syncHudNow();
      if (auth.currentUser) {
        void persistPreferencesNow(false, true);
      }
    },
    onSelectBus: (busId) => {
      selectedBusId = busId;
      if (!busId) {
        selectedTrainId = null;
        followSelected = false;
      } else {
        selectedTrainId = null;
        selectedStopName = null;
      }
      syncHudNow();
    },
    onSelectStop: (stopName) => {
      selectedStopName = stopName;
      if (stopName) {
        selectedBusId = null;
        selectedTrainId = null;
        followSelected = false;
      }
      syncHudNow();
    },
    onFocusLine: (lineName) => {
      const candidates = sim
        .getActiveBuses()
        .filter((b) => b.lineName === lineName && b.direction === 'south')
        .sort((a, b) => (a.etaSchoolMin ?? 999) - (b.etaSchoolMin ?? 999));
      const target = candidates[0];
      if (target) {
        selectedBusId = target.id;
        followSelected = false;
        renderer.focusWorldPoint(target.x, target.y, 0.88);
      } else {
        renderer.setPreset('start-shenbei');
        hud.setActivePreset('start-shenbei');
      }
      syncHudNow();
    },
    onToggleFollow: () => {
      if (!selectedBusId && !selectedTrainId) return;
      followSelected = !followSelected;
      syncHudNow();
    },
    onCloudSignIn: () => {
      void (async () => {
        const user = await ensureSignedInForCloudAction();
        if (user) {
          hud.showToast(`已登录 Google 账号：${user.displayName ?? user.email ?? '通勤用户'}`);
        }
      })();
    },
    onCloudSignOut: () => {
      void (async () => {
        try {
          await signOutGoogle();
          hud.showToast('已退出 Google 登录，本地仿真继续运行');
        } catch (err) {
          cloudState.errorMessage =
            err instanceof Error ? `退出登录失败：${err.message}` : '退出登录失败';
          syncHudNow();
        }
      })();
    },
    onCloudSavePreferences: () => {
      void persistPreferencesNow(true, false);
    },
    onApplyCalibrationLog: (log: CloudCalibrationLog) => {
      if (log.mode === 'stops') {
        sim.injectManualCalibration(log.lineName, log.value, null);
        hud.showToast(`已应用云端校时: ${log.lineName} 距${log.stopName} ${log.value} 站`);
      } else {
        sim.injectManualCalibration(log.lineName, null, log.value);
        hud.showToast(`已应用云端校时: ${log.lineName} 约 ${log.value} 分钟到站`);
      }
      lastL2SyncLabel = `${formatSyncTimeLabel(new Date())} (云端校时)`;
      syncHudNow();
    },
    onDeleteCalibrationLog: (logId: string) => {
      void (async () => {
        try {
          await deleteCalibrationLog(logId);
          hud.showToast('已删除该条云端校时记录');
        } catch (err) {
          cloudState.errorMessage =
            err instanceof Error ? `删除失败：${err.message}` : '删除校时记录失败';
          syncHudNow();
        }
      })();
    },
    onDismissMapsAlert: () => {
      mapsAlertDismissed = true;
      syncHudNow();
    },
  });

  // Subscribe to Firebase Auth & gate all Firestore listeners strictly behind signed-in user
  onAuthStateChanged(auth, (user) => {
    cloudUnsub?.();
    cloudUnsub = null;
    cloudState.authReady = true;
    cloudState.errorMessage = null;

    if (!user) {
      restoredPrefForUid = null;
      cloudState.user = null;
      cloudState.hasCloudPreference = false;
      cloudState.lastSavedLabel = null;
      cloudState.calibrationLogs = [];
      hud.setCalibCloudDefault(false);
      syncHudNow();
      return;
    }

    cloudState.user = {
      uid: user.uid,
      displayName: user.displayName || user.email || 'Google 通勤用户',
      email: user.email,
    };
    cloudState.authFallbackUrl = null;
    hud.setCalibCloudDefault(true);
    syncHudNow();

    cloudUnsub = subscribeUserCloudState(user.uid, {
      onPreference: (pref) => {
        if (!pref) {
          cloudState.hasCloudPreference = false;
          syncHudNow();
          return;
        }
        cloudState.hasCloudPreference = true;
        cloudState.lastSavedLabel = formatSyncTimeLabel(new Date(pref.updatedAtMs));
        if (restoredPrefForUid !== user.uid) {
          restoredPrefForUid = user.uid;
          sim.setTargetBellMin(pref.targetBellMin);
          if (renderer.getOrientation() !== pref.orientation) {
            renderer.setOrientation(pref.orientation);
          }
          timeOfDayMode = pref.timeOfDayMode;
          basemapMode = pref.basemapMode;
          renderer.setBasemapMode(pref.basemapMode);
          Object.assign(layers, pref.layers);
          hud.showToast('已从云端恢复您的通勤与沙盘偏好');
        }
        syncHudNow();
      },
      onCalibrationLogs: (logs) => {
        cloudState.calibrationLogs = logs;
        syncHudNow();
      },
      onError: (message) => {
        cloudState.errorMessage = message;
        syncHudNow();
      },
    });
  });

  // Mouse pan, zoom & bus click
  let isDragging = false;
  let dragDistance = 0;
  let lastMouseX = 0;
  let lastMouseY = 0;

  canvas.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    isDragging = true;
    dragDistance = 0;
    lastMouseX = e.clientX;
    lastMouseY = e.clientY;
  });

  window.addEventListener('mousemove', (e) => {
    if (!isDragging) {
      const rect = canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      if (sx >= 0 && sy >= 0 && sx <= rect.width && sy <= rect.height) {
        const overBus = renderer.hitTestBus(sx, sy, sim.getActiveBuses());
        const overTrain =
          !overBus && layers.rail ? renderer.hitTestTrain(sx, sy, railSim.getActiveTrains()) : null;
        const overStop = !overBus && !overTrain && layers.stops ? renderer.hitTestStop(sx, sy) : null;
        const overRailSt =
          !overBus && !overTrain && !overStop && layers.rail
            ? renderer.hitTestRailStation(sx, sy)
            : null;
        canvas.style.cursor = overBus || overTrain || overStop || overRailSt ? 'pointer' : 'grab';
      }
      return;
    }
    const dx = e.clientX - lastMouseX;
    const dy = e.clientY - lastMouseY;
    dragDistance += Math.hypot(dx, dy);
    lastMouseX = e.clientX;
    lastMouseY = e.clientY;
    if (dx !== 0 || dy !== 0) {
      if (followSelected) {
        followSelected = false;
        hudDirty = true;
      }
      renderer.panBy(dx, dy);
    }
  });

  window.addEventListener('mouseup', (e) => {
    if (!isDragging) return;
    isDragging = false;
    if (dragDistance < 6) {
      const rect = canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const hitBus = renderer.hitTestBus(sx, sy, sim.getActiveBuses());
      if (hitBus) {
        selectedBusId = hitBus.id;
        selectedTrainId = null;
        selectedStopName = null;
      } else {
        const hitTrain = layers.rail ? renderer.hitTestTrain(sx, sy, railSim.getActiveTrains()) : null;
        if (hitTrain) {
          selectedTrainId = hitTrain.id;
          selectedBusId = null;
          selectedStopName = null;
        } else {
          selectedBusId = null;
          selectedTrainId = null;
          followSelected = false;
          const hitStop = layers.stops ? renderer.hitTestStop(sx, sy) : null;
          if (hitStop) {
            selectedStopName = hitStop;
            selectedStopKind = 'bus';
          } else {
            const hitRailSt = layers.rail ? renderer.hitTestRailStation(sx, sy) : null;
            selectedStopName = hitRailSt;
            selectedStopKind = 'rail';
          }
        }
      }
      syncHudNow();
    }
  });

  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const factor = Math.exp(-e.deltaY * 0.0014);
      renderer.zoomAt(sx, sy, factor);
    },
    { passive: false }
  );

  // Touch pan, pinch-zoom & tap
  let touchMode: 'none' | 'pan' | 'pinch' = 'none';
  let touchMoved = 0;
  let lastTouchX = 0;
  let lastTouchY = 0;
  let lastPinchDist = 0;

  canvas.addEventListener(
    'touchstart',
    (e) => {
      if (e.touches.length === 1) {
        touchMode = 'pan';
        touchMoved = 0;
        lastTouchX = e.touches[0].clientX;
        lastTouchY = e.touches[0].clientY;
      } else if (e.touches.length === 2) {
        touchMode = 'pinch';
        const dx = e.touches[1].clientX - e.touches[0].clientX;
        const dy = e.touches[1].clientY - e.touches[0].clientY;
        lastPinchDist = Math.hypot(dx, dy);
      }
    },
    { passive: true }
  );

  canvas.addEventListener(
    'touchmove',
    (e) => {
      e.preventDefault();
      if (touchMode === 'pan' && e.touches.length === 1) {
        const dx = e.touches[0].clientX - lastTouchX;
        const dy = e.touches[0].clientY - lastTouchY;
        touchMoved += Math.hypot(dx, dy);
        lastTouchX = e.touches[0].clientX;
        lastTouchY = e.touches[0].clientY;
        if (followSelected) {
          followSelected = false;
          hudDirty = true;
        }
        renderer.panBy(dx, dy);
      } else if (touchMode === 'pinch' && e.touches.length === 2) {
        const dx = e.touches[1].clientX - e.touches[0].clientX;
        const dy = e.touches[1].clientY - e.touches[0].clientY;
        const dist = Math.hypot(dx, dy);
        if (lastPinchDist > 4 && dist > 4) {
          const rect = canvas.getBoundingClientRect();
          const midX = (e.touches[0].clientX + e.touches[1].clientX) / 2 - rect.left;
          const midY = (e.touches[0].clientY + e.touches[1].clientY) / 2 - rect.top;
          renderer.zoomAt(midX, midY, dist / lastPinchDist);
        }
        lastPinchDist = dist;
      }
    },
    { passive: false }
  );

  canvas.addEventListener('touchend', (e) => {
    if (touchMode === 'pan' && e.touches.length === 0 && touchMoved < 8) {
      const t = e.changedTouches[0];
      if (t) {
        const rect = canvas.getBoundingClientRect();
        const sx = t.clientX - rect.left;
        const sy = t.clientY - rect.top;
        const hitBus = renderer.hitTestBus(sx, sy, sim.getActiveBuses());
        if (hitBus) {
          selectedBusId = hitBus.id;
          selectedTrainId = null;
          selectedStopName = null;
        } else {
          const hitTrain = layers.rail ? renderer.hitTestTrain(sx, sy, railSim.getActiveTrains()) : null;
          if (hitTrain) {
            selectedTrainId = hitTrain.id;
            selectedBusId = null;
            selectedStopName = null;
          } else {
            selectedBusId = null;
            selectedTrainId = null;
            followSelected = false;
            const hitStop = layers.stops ? renderer.hitTestStop(sx, sy) : null;
            if (hitStop) {
              selectedStopName = hitStop;
              selectedStopKind = 'bus';
            } else {
              const hitRailSt = layers.rail ? renderer.hitTestRailStation(sx, sy) : null;
              selectedStopName = hitRailSt;
              selectedStopKind = 'rail';
            }
          }
        }
        syncHudNow();
      }
    }
    if (e.touches.length === 0) {
      touchMode = 'none';
    } else if (e.touches.length === 1) {
      touchMode = 'pan';
      lastTouchX = e.touches[0].clientX;
      lastTouchY = e.touches[0].clientY;
    }
  });

  // Keyboard shortcuts
  window.addEventListener('keydown', (e) => {
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA')) {
      return;
    }

    if (e.code === 'Space') {
      e.preventDefault();
      sim.setPaused(!sim.paused);
      syncHudNow();
      return;
    }

    if (e.key === 'o' || e.key === 'O') {
      const next = renderer.getOrientation() === 'vertical' ? 'horizontal' : 'vertical';
      renderer.setOrientation(next);
      hud.setActivePreset('overview');
      syncHudNow();
      return;
    }

    if (e.key === 'r' || e.key === 'R') {
      followSelected = false;
      renderer.setPreset('overview');
      hud.setActivePreset('overview');
      syncHudNow();
      return;
    }

    if (e.key === 'Escape') {
      if (hud.closeOverlays()) return;
      if (selectedBusId || selectedTrainId || selectedStopName) {
        selectedBusId = null;
        selectedTrainId = null;
        selectedStopName = null;
        followSelected = false;
        syncHudNow();
      }
    }
  });

  window.addEventListener('resize', () => {
    renderer.resize();
  });

  // Initial sync & polling (single aggregated BFF snapshot for weather + AQI + Routes + L2 health)
  syncHudNow();
  void refreshCorridorSnapshot(true);

  window.setInterval(() => {
    void refreshCorridorSnapshot(false);
  }, WEATHER_POLL_MS);

  window.setInterval(() => {
    if (l2Health.mode === 'l2-ready' && sim.isLiveClock && !l2QuotaLimited) {
      void pollLiveBuses(false);
    }
  }, L2_POLL_MS);

  // Main animation loop
  let lastFrameMs = performance.now();
  let hudAccumSec = 0;

  const tick = (nowMs: number): void => {
    const dtSec = Math.min(0.05, Math.max(0.001, (nowMs - lastFrameMs) / 1000));
    lastFrameMs = nowMs;

    sim.step(dtSec, weather.condition);
    if (layers.rail) {
      const railDt = sim.paused ? 0 : dtSec * (sim.isLiveClock ? 1 : sim.speedMultiplier);
      railSim.step(railDt, sim.simClockSec);
    }
    const trafficDt = sim.paused ? 0 : dtSec * (sim.isLiveClock ? 1 : Math.min(sim.speedMultiplier, 8));
    if (layers.traffic) {
      trafficSim.step(
        trafficDt,
        sim.getClockHour(),
        weather.condition,
        (ix) => sim.getSignalState(ix, sim.simClockSec)
      );
    }
    if (layers.pedestrians && !sim.paused) {
      const pedDt = dtSec * (sim.isLiveClock ? 1 : Math.min(sim.speedMultiplier, 6));
      pedSim.step(pedDt, sim.getClockHour(), sim.getActiveBuses(), (ix) =>
        sim.getSignalState(ix, sim.simClockSec),
      );
    }

    if (followSelected && selectedBusId) {
      const bus = sim.getBusById(selectedBusId);
      if (bus) {
        renderer.focusWorldPoint(bus.x, bus.y);
      } else {
        followSelected = false;
        hudDirty = true;
      }
    } else if (followSelected && selectedTrainId) {
      const train = railSim.getTrainById(selectedTrainId);
      if (train) {
        renderer.focusWorldPoint(train.x, train.y);
      } else {
        followSelected = false;
        hudDirty = true;
      }
    }

    const palette = resolveWorldPalette(timeOfDayMode, sim.getClockHour());
    const commute = sim.getCommuteSummary();
    renderer.render(
      sim.getActiveBuses(),
      (ix) => sim.getSignalState(ix, commute.clockSec),
      palette,
      weather,
      layers,
      selectedBusId,
      dtSec,
      layers.traffic ? trafficSim.getActiveVehicles() : [],
      layers.pedestrians ? pedSim.getActivePedestrians() : [],
      selectedStopName,
      layers.rail ? railSim.getActiveTrains() : [],
      selectedTrainId
    );

    hudAccumSec += dtSec;
    if (hudDirty || hudAccumSec >= 0.16) {
      hudAccumSec = 0;
      syncHudNow();
    }

    window.requestAnimationFrame(tick);
  };

  window.requestAnimationFrame(tick);
}

bootstrap();
