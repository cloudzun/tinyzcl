import {
  Timestamp,
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDoc,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type Unsubscribe,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase';
import type {
  BasemapMode,
  CloudCalibrationLog,
  CloudCommuterPreference,
  LayerVisibility,
  OrientationMode,
  TimeOfDayMode,
} from '../types/bus';

const PREFS_COLLECTION = 'commuterPreferences';
const CALIB_COLLECTION = 'calibrationLogs';

const VALID_ORIENTATIONS = new Set<OrientationMode>(['vertical', 'horizontal']);
const VALID_TOD = new Set<TimeOfDayMode>(['auto', 'day', 'sunset', 'night']);
const VALID_BASEMAPS = new Set<BasemapMode>(['diorama', 'google-vec', 'google-img']);
const VALID_CALIB_LINES = new Set(['747路', '闵行21路', '闵行21路B线']);

function normalizeBasemapMode(raw: unknown): BasemapMode {
  if (raw === 'tianditu-vec') return 'google-vec';
  if (raw === 'tianditu-img') return 'google-img';
  return VALID_BASEMAPS.has(raw as BasemapMode) ? (raw as BasemapMode) : 'diorama';
}

const LAYER_KEYS: Array<keyof LayerVisibility> = [
  'buildings',
  'routes',
  'stops',
  'signals',
  'walkPaths',
  'rail',
  'traffic',
  'pedestrians',
  'labels',
  'weather',
];

function clampBellMin(min: number): number {
  const rounded = Math.round(min);
  return Math.max(300, Math.min(1439, rounded));
}

function sanitizeLayers(raw: unknown): LayerVisibility {
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    buildings: typeof src.buildings === 'boolean' ? src.buildings : true,
    routes: typeof src.routes === 'boolean' ? src.routes : true,
    stops: typeof src.stops === 'boolean' ? src.stops : true,
    signals: typeof src.signals === 'boolean' ? src.signals : true,
    walkPaths: typeof src.walkPaths === 'boolean' ? src.walkPaths : true,
    rail: typeof src.rail === 'boolean' ? src.rail : true,
    traffic: typeof src.traffic === 'boolean' ? src.traffic : true,
    pedestrians: typeof src.pedestrians === 'boolean' ? src.pedestrians : true,
    labels: typeof src.labels === 'boolean' ? src.labels : true,
    weather: typeof src.weather === 'boolean' ? src.weather : true,
  };
}

function toMillis(val: unknown): number {
  if (val instanceof Timestamp) return val.toMillis();
  if (val && typeof val === 'object' && 'toMillis' in val && typeof (val as { toMillis: unknown }).toMillis === 'function') {
    return (val as { toMillis: () => number }).toMillis();
  }
  return Date.now();
}

export interface UserCloudCallbacks {
  onPreference: (pref: CloudCommuterPreference | null) => void;
  onCalibrationLogs: (logs: CloudCalibrationLog[]) => void;
  onError: (message: string) => void;
}

export function subscribeUserCloudState(uid: string, callbacks: UserCloudCallbacks): Unsubscribe {
  const prefPath = `${PREFS_COLLECTION}/${uid}`;
  const unsubPref = onSnapshot(
    doc(db, PREFS_COLLECTION, uid),
    (snap) => {
      if (!snap.exists()) {
        callbacks.onPreference(null);
        return;
      }
      const d = snap.data();
      const targetBellMin =
        typeof d.targetBellMin === 'number' && Number.isFinite(d.targetBellMin)
          ? clampBellMin(d.targetBellMin)
          : 455;
      const orientation: OrientationMode = VALID_ORIENTATIONS.has(d.orientation as OrientationMode)
        ? (d.orientation as OrientationMode)
        : 'vertical';
      const timeOfDayMode: TimeOfDayMode = VALID_TOD.has(d.timeOfDayMode as TimeOfDayMode)
        ? (d.timeOfDayMode as TimeOfDayMode)
        : 'auto';
      const basemapMode: BasemapMode = normalizeBasemapMode(d.basemapMode);
      const layers = sanitizeLayers(d.layers);

      callbacks.onPreference({
        ownerId: uid,
        targetBellMin,
        orientation,
        timeOfDayMode,
        basemapMode,
        layers,
        updatedAtMs: toMillis(d.updatedAt),
      });
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.GET, prefPath);
      } catch (wrapped) {
        callbacks.onError(wrapped instanceof Error ? wrapped.message : String(wrapped));
      }
    },
  );

  const calibQuery = query(
    collection(db, CALIB_COLLECTION),
    where('ownerId', '==', uid),
    limit(20),
  );
  const unsubLogs = onSnapshot(
    calibQuery,
    (snap) => {
      const logs: CloudCalibrationLog[] = [];
      for (const docSnap of snap.docs) {
        const d = docSnap.data();
        const lineName = typeof d.lineName === 'string' ? d.lineName : '';
        const mode = d.mode === 'stops' || d.mode === 'minutes' ? d.mode : null;
        const value = typeof d.value === 'number' && Number.isFinite(d.value) ? d.value : null;
        const stopName = typeof d.stopName === 'string' ? d.stopName : '中春路申北路';
        const note = typeof d.note === 'string' ? d.note : undefined;
        if (!lineName || !mode || value === null) continue;
        logs.push({
          id: docSnap.id,
          ownerId: uid,
          lineName,
          mode,
          value,
          stopName,
          note,
          createdAtMs: toMillis(d.createdAt),
        });
      }
      logs.sort((a, b) => b.createdAtMs - a.createdAtMs);
      callbacks.onCalibrationLogs(logs);
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.LIST, CALIB_COLLECTION);
      } catch (wrapped) {
        callbacks.onError(wrapped instanceof Error ? wrapped.message : String(wrapped));
      }
    },
  );

  return () => {
    unsubPref();
    unsubLogs();
  };
}

export interface SavePreferenceInput {
  targetBellMin: number;
  orientation: OrientationMode;
  timeOfDayMode: TimeOfDayMode;
  basemapMode: BasemapMode;
  layers: LayerVisibility;
}

export async function saveCommuterPreference(
  uid: string,
  input: SavePreferenceInput,
  hasExistingDoc: boolean,
): Promise<void> {
  const prefPath = `${PREFS_COLLECTION}/${uid}`;
  const cleanLayers = {} as LayerVisibility;
  for (const k of LAYER_KEYS) {
    cleanLayers[k] = Boolean(input.layers[k]);
  }

  const normalized = {
    targetBellMin: clampBellMin(input.targetBellMin),
    orientation: VALID_ORIENTATIONS.has(input.orientation) ? input.orientation : 'vertical',
    timeOfDayMode: VALID_TOD.has(input.timeOfDayMode) ? input.timeOfDayMode : 'auto',
    basemapMode: VALID_BASEMAPS.has(input.basemapMode) ? input.basemapMode : 'diorama',
    layers: cleanLayers,
  };

  let op: OperationType = hasExistingDoc ? OperationType.UPDATE : OperationType.CREATE;
  try {
    const ref = doc(db, PREFS_COLLECTION, uid);
    const existing = await getDoc(ref);
    if (existing.exists()) {
      op = OperationType.UPDATE;
      await updateDoc(ref, {
        ...normalized,
        updatedAt: serverTimestamp(),
      });
    } else {
      op = OperationType.CREATE;
      await setDoc(ref, {
        ownerId: uid,
        ...normalized,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, op, prefPath);
  }
}

export interface AddCalibrationLogInput {
  lineName: string;
  mode: 'stops' | 'minutes';
  value: number;
  stopName: string;
  note?: string;
}

export async function addCalibrationLog(uid: string, input: AddCalibrationLogInput): Promise<void> {
  if (!VALID_CALIB_LINES.has(input.lineName)) {
    throw new Error('Unsupported bus line for calibration log.');
  }
  const value =
    input.mode === 'stops'
      ? Math.max(1, Math.min(5, Math.round(input.value)))
      : Math.max(1, Math.min(15, Math.round(input.value)));
  const stopName = input.stopName.trim().slice(0, 40) || '中春路申北路';
  const trimmedNote = input.note?.trim().slice(0, 120);

  const payload: Record<string, unknown> = {
    ownerId: uid,
    lineName: input.lineName,
    mode: input.mode,
    value,
    stopName,
    createdAt: serverTimestamp(),
  };
  if (trimmedNote) {
    payload.note = trimmedNote;
  }

  try {
    await addDoc(collection(db, CALIB_COLLECTION), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, CALIB_COLLECTION);
  }
}

export async function deleteCalibrationLog(logId: string): Promise<void> {
  const path = `${CALIB_COLLECTION}/${logId}`;
  try {
    await deleteDoc(doc(db, CALIB_COLLECTION, logId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}
