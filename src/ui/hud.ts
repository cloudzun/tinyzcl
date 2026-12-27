import type {
  BasemapMode,
  BusAgent,
  CameraPresetId,
  ComfortLevel,
  CommuteOption,
  HudSnapshot,
  LayerVisibility,
  OrientationMode,
  StopRouteTimetable,
  StopTimetableSummary,
  TimeOfDayMode,
  TrainAgent,
  WeatherCondition
} from '../types/bus';

export interface HudCallbacks {
  onPreset: (preset: CameraPresetId) => void;
  onOrientationChange: (mode: OrientationMode) => void;
  onTogglePause: () => void;
  onSpeedChange: (mult: number) => void;
  onTimeJump: (clockMin: number | 'live') => void;
  onTimeOfDayChange: (mode: TimeOfDayMode) => void;
  onBasemapChange: (mode: BasemapMode) => void;
  onToggleLayer: (layer: keyof LayerVisibility) => void;
  onRefreshL2: () => void;
  onManualCalibration: (lineName: string, stopsAway: number | null, etaMin: number | null) => void;
  onTargetBellChange: (bellMin: number) => void;
  onSelectBus: (busId: string | null) => void;
  onSelectStop: (stopName: string | null) => void;
  onFocusLine: (lineName: string) => void;
  onToggleFollow: () => void;
}

const WEATHER_ICON: Record<WeatherCondition, string> = {
  CLEAR: '☀️',
  CLOUDY: '⛅',
  MIST: '🌫️',
  RAIN: '🌧️',
  STORM: '⛈️'
};

const COMFORT_LABEL: Record<ComfortLevel, string> = {
  0: '舒适度未知',
  1: '舒适',
  2: '较舒适',
  3: '拥挤'
};

const STATE_LABEL: Record<BusAgent['state'], string> = {
  CRUISING: '巡航行驶',
  DWELLING: '进站停靠',
  SIGNAL_HOLD: '路口等灯',
  QUEUED: '车流缓行'
};

const LAYER_LABELS: Array<{ key: keyof LayerVisibility; label: string }> = [
  { key: 'buildings', label: '建筑轮廓' },
  { key: 'routes', label: '公交线网' },
  { key: 'stops', label: '公交站点' },
  { key: 'signals', label: '路口信号' },
  { key: 'walkPaths', label: '步行接驳' },
  { key: 'rail', label: '地铁与国铁' },
  { key: 'traffic', label: '社会车流' },
  { key: 'pedestrians', label: '行人上下车' },
  { key: 'labels', label: '地标标注' },
  { key: 'weather', label: '天气天色' }
];

function sourceLabel(
  source: 'sim' | 'live' | 'manual',
  scheduleSource?: 'timetable' | 'headway',
): { text: string; cls: string } {
  if (source === 'live') return { text: 'L2 实时', cls: 'emerald' };
  if (source === 'manual') return { text: '人工校时', cls: 'amber' };
  if (scheduleSource === 'timetable') return { text: '实测时刻表', cls: 'sky' };
  return { text: 'L1 推算', cls: 'slate' };
}

function parseClockInputToMin(value: string): number | null {
  const m = /^(\d{2}):(\d{2})$/.exec(value.trim());
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
  return hh * 60 + mm;
}

export class CorridorHud {
  private readonly root: HTMLElement;
  private readonly callbacks: HudCallbacks;
  private readonly resizeObserver: ResizeObserver;

  private topBar!: HTMLElement;
  private clockEl!: HTMLElement;
  private liveClockChip!: HTMLElement;
  private l2StatusChip!: HTMLElement;
  private busCountEl!: HTMLElement;
  private weatherTextEl!: HTMLElement;
  private pauseBtn!: HTMLButtonElement;
  private refreshL2Btn!: HTMLButtonElement;
  private commuteBtn!: HTMLButtonElement;
  private calibBtn!: HTMLButtonElement;
  private layersBtn!: HTMLButtonElement;

  private presetButtons = new Map<CameraPresetId, HTMLButtonElement>();
  private orientButtons = new Map<OrientationMode, HTMLButtonElement>();
  private speedButtons = new Map<number, HTMLButtonElement>();
  private jumpButtons = new Map<string, HTMLButtonElement>();
  private todButtons = new Map<TimeOfDayMode, HTMLButtonElement>();
  private basemapButtons = new Map<BasemapMode, HTMLButtonElement>();
  private layerButtons = new Map<keyof LayerVisibility, HTMLButtonElement>();

  private commuteDrawer!: HTMLElement;
  private bellInput!: HTMLInputElement;
  private commuteTbody!: HTMLTableSectionElement;
  private commuteAltEl!: HTMLElement;
  private syncLabelEl!: HTMLElement;

  private calibPopover!: HTMLElement;
  private calibLineSelect!: HTMLSelectElement;
  private calibModeSelect!: HTMLSelectElement;
  private calibValueInput!: HTMLInputElement;
  private calibValueLabel!: HTMLLabelElement;

  private layersPopover!: HTMLElement;

  private inspectorCard!: HTMLElement;
  private inspTitleEl!: HTMLElement;
  private inspSourceBadge!: HTMLElement;
  private inspDirEl!: HTMLElement;
  private inspSpeedEl!: HTMLElement;
  private inspStateEl!: HTMLElement;
  private inspNextStopEl!: HTMLElement;
  private inspSchoolEtaEl!: HTMLElement;
  private inspPlateEl!: HTMLElement;
  private inspComfortEl!: HTMLElement;
  private inspBarrierEl!: HTMLElement;
  private inspEtaLabelEl!: HTMLElement;
  private inspPlateLabelEl!: HTMLElement;
  private inspComfortLabelEl!: HTMLElement;
  private inspBarrierLabelEl!: HTMLElement;
  private inspFollowBtn!: HTMLButtonElement;

  private stopCard!: HTMLElement;
  private stopTitleEl!: HTMLElement;
  private stopCountBadge!: HTMLElement;
  private stopFilterButtons = new Map<'all' | 'south' | 'north', HTMLButtonElement>();
  private stopRoutesEl!: HTMLElement;
  private stopFilter: 'all' | 'south' | 'north' = 'all';
  private expandedStopRoutes = new Set<string>();
  private lastStopSignature = '';
  private currentStopData: StopTimetableSummary | null = null;

  private toastEl!: HTMLElement;
  private toastTimer: number | null = null;

  private commuteOpen: boolean;
  private calibOpen = false;
  private layersOpen = false;
  private activePreset: CameraPresetId = 'overview';
  private activeJumpKey = '425';

  constructor(root: HTMLElement, callbacks: HudCallbacks) {
    this.root = root;
    this.callbacks = callbacks;
    this.commuteOpen = false;

    this.buildDom();
    this.updateOverlayVisibility();

    this.resizeObserver = new ResizeObserver(() => {
      this.syncTopOffset();
    });
    this.resizeObserver.observe(this.topBar);
    this.syncTopOffset();
  }

  private syncTopOffset(): void {
    const h = this.topBar.getBoundingClientRect().height;
    this.root.style.setProperty('--hud-top-offset', `${Math.ceil(h + 18)}px`);
  }

  private buildDom(): void {
    this.root.innerHTML = '';

    // 1. Top Bar
    this.topBar = document.createElement('div');
    this.topBar.className = 'hud-top-bar';

    const left = document.createElement('div');
    left.className = 'hud-top-left';

    // Brand + Clock pill
    const brandPill = document.createElement('div');
    brandPill.className = 'pill';
    const dot = document.createElement('span');
    dot.className = 'brand-dot';
    const title = document.createElement('span');
    title.className = 'brand-title';
    title.textContent = 'TinyZCL · 中春路';
    this.clockEl = document.createElement('span');
    this.clockEl.className = 'mono';
    this.clockEl.textContent = '07:05:00';
    this.liveClockChip = document.createElement('span');
    this.liveClockChip.className = 'live-chip hidden';
    this.liveClockChip.textContent = 'LIVE';
    brandPill.append(dot, title, this.clockEl, this.liveClockChip);
    left.appendChild(brandPill);

    // Camera Presets
    const presetGroup = document.createElement('div');
    presetGroup.className = 'pill-group';
    const presets: Array<{ id: CameraPresetId; label: string }> = [
      { id: 'overview', label: '全景' },
      { id: 'start-shenbei', label: '巴黎风情' },
      { id: 'loop-747', label: '747东环' },
      { id: 'school-xindu', label: '七宝鑫都' },
      { id: 'school-tianyuan', label: '北外田园' },
      { id: 'humin-rd', label: '沪闵路' },
      { id: 'xinzhuang-hub', label: '莘庄枢纽' }
    ];
    for (const p of presets) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `btn${p.id === this.activePreset ? ' active' : ''}`;
      btn.textContent = p.label;
      btn.addEventListener('click', () => {
        this.activePreset = p.id;
        this.callbacks.onPreset(p.id);
        this.syncPresetButtons();
      });
      this.presetButtons.set(p.id, btn);
      presetGroup.appendChild(btn);
    }
    left.appendChild(presetGroup);

    // Orientation Toggle
    const orientGroup = document.createElement('div');
    orientGroup.className = 'pill-group';
    const orients: Array<{ mode: OrientationMode; label: string }> = [
      { mode: 'vertical', label: '↕ 纵向' },
      { mode: 'horizontal', label: '↔ 横向' }
    ];
    for (const o of orients) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn';
      btn.textContent = o.label;
      btn.addEventListener('click', () => this.callbacks.onOrientationChange(o.mode));
      this.orientButtons.set(o.mode, btn);
      orientGroup.appendChild(btn);
    }
    left.appendChild(orientGroup);

    // Playback & Speed
    const speedGroup = document.createElement('div');
    speedGroup.className = 'pill-group';
    this.pauseBtn = document.createElement('button');
    this.pauseBtn.type = 'button';
    this.pauseBtn.className = 'btn';
    this.pauseBtn.textContent = '⏸';
    this.pauseBtn.title = '暂停/继续 (Space)';
    this.pauseBtn.addEventListener('click', () => this.callbacks.onTogglePause());
    speedGroup.appendChild(this.pauseBtn);

    for (const spd of [1, 4, 12, 30]) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn';
      btn.textContent = `${spd}x`;
      btn.addEventListener('click', () => this.callbacks.onSpeedChange(spd));
      this.speedButtons.set(spd, btn);
      speedGroup.appendChild(btn);
    }
    left.appendChild(speedGroup);

    // Time Jump
    const jumpGroup = document.createElement('div');
    jumpGroup.className = 'pill-group';
    const jumps: Array<{ key: string; val: number | 'live'; label: string }> = [
      { key: '425', val: 425, label: '07:05 上学' },
      { key: '720', val: 720, label: '12:00 午间' },
      { key: '1000', val: 1000, label: '16:40 放学' },
      { key: '1275', val: 1275, label: '21:15 晚间' },
      { key: 'live', val: 'live', label: 'LIVE' }
    ];
    for (const j of jumps) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn';
      btn.textContent = j.label;
      btn.addEventListener('click', () => {
        this.activeJumpKey = j.key;
        this.callbacks.onTimeJump(j.val);
      });
      this.jumpButtons.set(j.key, btn);
      jumpGroup.appendChild(btn);
    }
    left.appendChild(jumpGroup);

    // Right Top Controls
    const right = document.createElement('div');
    right.className = 'hud-top-right';

    // Time of Day Mode
    const todGroup = document.createElement('div');
    todGroup.className = 'pill-group';
    const tods: Array<{ mode: TimeOfDayMode; label: string }> = [
      { mode: 'auto', label: '自动' },
      { mode: 'day', label: '昼' },
      { mode: 'sunset', label: '暮' },
      { mode: 'night', label: '夜' }
    ];
    for (const t of tods) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn';
      btn.textContent = t.label;
      btn.addEventListener('click', () => this.callbacks.onTimeOfDayChange(t.mode));
      this.todButtons.set(t.mode, btn);
      todGroup.appendChild(btn);
    }
    right.appendChild(todGroup);

    // Basemap Mode Switch (纯沙盘 / 天地图矢量 / 天地图卫星)
    const basemapGroup = document.createElement('div');
    basemapGroup.className = 'pill-group';
    const basemaps: Array<{ mode: BasemapMode; label: string; title: string }> = [
      { mode: 'diorama', label: '沙盘', title: '纯微缩沙盘（默认）' },
      { mode: 'tianditu-vec', label: '矢量', title: '叠加天地图矢量底图' },
      { mode: 'tianditu-img', label: '卫星', title: '叠加天地图卫星影像' }
    ];
    for (const bm of basemaps) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `btn${bm.mode === 'diorama' ? ' active' : ''}`;
      btn.textContent = bm.label;
      btn.title = bm.title;
      btn.addEventListener('click', () => this.callbacks.onBasemapChange(bm.mode));
      this.basemapButtons.set(bm.mode, btn);
      basemapGroup.appendChild(btn);
    }
    right.appendChild(basemapGroup);

    // Weather + L2 Status Pill
    const statusPill = document.createElement('div');
    statusPill.className = 'pill';
    this.weatherTextEl = document.createElement('span');
    this.weatherTextEl.textContent = '⛅ --°C';
    this.l2StatusChip = document.createElement('span');
    this.l2StatusChip.className = 'live-chip sim';
    this.l2StatusChip.textContent = 'L1 推算';
    this.busCountEl = document.createElement('span');
    this.busCountEl.className = 'muted mono';
    this.busCountEl.textContent = '0车';
    statusPill.append(this.weatherTextEl, this.l2StatusChip, this.busCountEl);
    right.appendChild(statusPill);

    // Action Buttons
    this.refreshL2Btn = document.createElement('button');
    this.refreshL2Btn.type = 'button';
    this.refreshL2Btn.className = 'btn-pill';
    this.refreshL2Btn.textContent = '🔄 刷新 L2';
    this.refreshL2Btn.addEventListener('click', () => this.callbacks.onRefreshL2());
    right.appendChild(this.refreshL2Btn);

    this.commuteBtn = document.createElement('button');
    this.commuteBtn.type = 'button';
    this.commuteBtn.className = 'btn-pill';
    this.commuteBtn.textContent = '🚌 通勤决策';
    this.commuteBtn.addEventListener('click', () => {
      this.commuteOpen = !this.commuteOpen;
      if (window.innerWidth <= 900 && this.commuteOpen) {
        this.calibOpen = false;
        this.layersOpen = false;
      }
      this.updateOverlayVisibility();
    });
    right.appendChild(this.commuteBtn);

    this.calibBtn = document.createElement('button');
    this.calibBtn.type = 'button';
    this.calibBtn.className = 'btn-pill';
    this.calibBtn.textContent = '⏱ 手动校时';
    this.calibBtn.addEventListener('click', () => {
      this.calibOpen = !this.calibOpen;
      if (this.calibOpen) {
        this.layersOpen = false;
        if (window.innerWidth <= 900) this.commuteOpen = false;
      }
      this.updateOverlayVisibility();
    });
    right.appendChild(this.calibBtn);

    this.layersBtn = document.createElement('button');
    this.layersBtn.type = 'button';
    this.layersBtn.className = 'btn-pill';
    this.layersBtn.textContent = '🗺 图层';
    this.layersBtn.addEventListener('click', () => {
      this.layersOpen = !this.layersOpen;
      if (this.layersOpen) {
        this.calibOpen = false;
        if (window.innerWidth <= 900) this.commuteOpen = false;
      }
      this.updateOverlayVisibility();
    });
    right.appendChild(this.layersBtn);

    this.topBar.append(left, right);
    this.root.appendChild(this.topBar);

    // 2. Commute Decision Drawer
    this.buildCommuteDrawer();
    // 3. Calibration Popover
    this.buildCalibPopover();
    // 4. Layers Popover
    this.buildLayersPopover();
    // 5. Bus Inspector Card
    this.buildInspectorCard();
    // 5b. Stop Timetable Card
    this.buildStopTimetableCard();

    // 6. Toast
    this.toastEl = document.createElement('div');
    this.toastEl.className = 'toast hidden';
    this.root.appendChild(this.toastEl);

    // 7. Compliance Footer
    const footer = document.createElement('div');
    footer.className = 'hud-bottom-right';
    const compliancePill = document.createElement('div');
    compliancePill.className = 'compliance-pill';
    compliancePill.textContent = '© OpenStreetMap contributors (ODbL) · Weather: Open-Meteo (CC-BY 4.0) · 示意仿真作品，非导航用途';
    footer.appendChild(compliancePill);
    this.root.appendChild(footer);
  }

  private buildCommuteDrawer(): void {
    this.commuteDrawer = document.createElement('section');
    this.commuteDrawer.className = 'card commute-drawer';
    this.commuteDrawer.setAttribute('aria-label', '通勤决策站牌');

    const header = document.createElement('div');
    header.className = 'card-header';
    const title = document.createElement('div');
    title.className = 'card-title';
    title.textContent = '🚌 通勤决策站牌 · 申北路566弄 → 七宝鑫都中学';
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'icon-btn';
    closeBtn.textContent = '收起';
    closeBtn.addEventListener('click', () => {
      this.commuteOpen = false;
      this.updateOverlayVisibility();
    });
    header.append(title, closeBtn);

    const subbar = document.createElement('div');
    subbar.className = 'commute-subbar';
    const routeHint = document.createElement('span');
    routeHint.className = 'muted';
    routeHint.textContent = '乘车站: 中春路申北路 → 下车站: 中春路联农路';

    const bellWrap = document.createElement('label');
    bellWrap.className = 'bell-control';
    bellWrap.textContent = '目标到校:';
    this.bellInput = document.createElement('input');
    this.bellInput.type = 'time';
    this.bellInput.className = 'hud-input mono';
    this.bellInput.value = '07:35';
    this.bellInput.addEventListener('change', () => {
      const parsed = parseClockInputToMin(this.bellInput.value);
      if (parsed !== null) {
        this.callbacks.onTargetBellChange(parsed);
      }
    });
    bellWrap.appendChild(this.bellInput);
    subbar.append(routeHint, bellWrap);

    const tableWrap = document.createElement('div');
    tableWrap.className = 'drawer-table-wrap';
    const table = document.createElement('table');
    table.className = 'drawer-table';
    const thead = document.createElement('thead');
    const headRow = document.createElement('tr');
    for (const col of ['线路', '候车', '在途', '门到校 / 到校', '状态 / 车况']) {
      const th = document.createElement('th');
      th.textContent = col;
      headRow.appendChild(th);
    }
    thead.appendChild(headRow);
    this.commuteTbody = document.createElement('tbody');
    table.append(thead, this.commuteTbody);
    tableWrap.appendChild(table);

    const footer = document.createElement('div');
    footer.className = 'commute-footer';
    this.commuteAltEl = document.createElement('div');
    this.commuteAltEl.className = 'commute-alt-badges';
    this.commuteAltEl.textContent = '🚲 骑行约 14m · 🚶 步行约 44m';
    this.syncLabelEl = document.createElement('span');
    this.syncLabelEl.className = 'mono';
    this.syncLabelEl.textContent = 'L2 同步: 未同步';
    footer.append(this.commuteAltEl, this.syncLabelEl);

    this.commuteDrawer.append(header, subbar, tableWrap, footer);
    this.root.appendChild(this.commuteDrawer);
  }

  private buildCalibPopover(): void {
    this.calibPopover = document.createElement('section');
    this.calibPopover.className = 'card calib-popover hidden';
    this.calibPopover.setAttribute('aria-label', '手动校时弹窗');

    const header = document.createElement('div');
    header.className = 'card-header';
    const title = document.createElement('div');
    title.className = 'card-title';
    title.textContent = '⏱ 随申行 / 实测手动校时';
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'icon-btn';
    closeBtn.textContent = '✕';
    closeBtn.addEventListener('click', () => {
      this.calibOpen = false;
      this.updateOverlayVisibility();
    });
    header.append(title, closeBtn);

    const form = document.createElement('form');
    form.className = 'form-stack';

    const lineField = document.createElement('div');
    lineField.className = 'form-field';
    const lineLabel = document.createElement('label');
    lineLabel.textContent = '选择公交线路（将最近南行车对齐至中春路申北路前）';
    this.calibLineSelect = document.createElement('select');
    this.calibLineSelect.className = 'hud-select';
    for (const line of ['747路', '闵行21路', '闵行21路B线']) {
      const opt = document.createElement('option');
      opt.value = line;
      opt.textContent = line;
      this.calibLineSelect.appendChild(opt);
    }
    lineField.append(lineLabel, this.calibLineSelect);

    const row = document.createElement('div');
    row.className = 'form-row-2';

    const modeField = document.createElement('div');
    modeField.className = 'form-field';
    const modeLabel = document.createElement('label');
    modeLabel.textContent = '校时依据';
    this.calibModeSelect = document.createElement('select');
    this.calibModeSelect.className = 'hud-select';
    const optStops = document.createElement('option');
    optStops.value = 'stops';
    optStops.textContent = '还有几站 (1-5站)';
    const optMins = document.createElement('option');
    optMins.value = 'minutes';
    optMins.textContent = '还有几分钟 (1-15分)';
    this.calibModeSelect.append(optStops, optMins);
    modeField.append(modeLabel, this.calibModeSelect);

    const valField = document.createElement('div');
    valField.className = 'form-field';
    this.calibValueLabel = document.createElement('label');
    this.calibValueLabel.textContent = '站数 (1-5)';
    this.calibValueInput = document.createElement('input');
    this.calibValueInput.type = 'number';
    this.calibValueInput.className = 'hud-input mono';
    this.calibValueInput.min = '1';
    this.calibValueInput.max = '5';
    this.calibValueInput.value = '2';
    valField.append(this.calibValueLabel, this.calibValueInput);

    this.calibModeSelect.addEventListener('change', () => {
      const byStops = this.calibModeSelect.value === 'stops';
      this.calibValueLabel.textContent = byStops ? '站数 (1-5)' : '分钟 (1-15)';
      this.calibValueInput.min = '1';
      this.calibValueInput.max = byStops ? '5' : '15';
      this.calibValueInput.value = byStops ? '2' : '5';
    });

    row.append(modeField, valField);

    const submitBtn = document.createElement('button');
    submitBtn.type = 'submit';
    submitBtn.className = 'primary-btn';
    submitBtn.textContent = '注入校时';

    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const lineName = this.calibLineSelect.value;
      const raw = Number(this.calibValueInput.value);
      if (!Number.isFinite(raw)) return;
      if (this.calibModeSelect.value === 'stops') {
        const stopsAway = Math.max(1, Math.min(5, Math.round(raw)));
        this.callbacks.onManualCalibration(lineName, stopsAway, null);
        this.showToast(`已注入校时: ${lineName} 距中春路申北路 ${stopsAway} 站`);
      } else {
        const etaMin = Math.max(1, Math.min(15, Math.round(raw)));
        this.callbacks.onManualCalibration(lineName, null, etaMin);
        this.showToast(`已注入校时: ${lineName} 约 ${etaMin} 分钟到站`);
      }
      this.calibOpen = false;
      this.updateOverlayVisibility();
    });

    form.append(lineField, row, submitBtn);
    this.calibPopover.append(header, form);
    this.root.appendChild(this.calibPopover);
  }

  private buildLayersPopover(): void {
    this.layersPopover = document.createElement('section');
    this.layersPopover.className = 'card layers-popover hidden';
    this.layersPopover.setAttribute('aria-label', '地图图层控制');

    const header = document.createElement('div');
    header.className = 'card-header';
    const title = document.createElement('div');
    title.className = 'card-title';
    title.textContent = '🗺 沙盘图层开关';
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'icon-btn';
    closeBtn.textContent = '✕';
    closeBtn.addEventListener('click', () => {
      this.layersOpen = false;
      this.updateOverlayVisibility();
    });
    header.append(title, closeBtn);

    const grid = document.createElement('div');
    grid.className = 'layer-list';
    for (const item of LAYER_LABELS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'layer-toggle active';
      const txt = document.createElement('span');
      txt.textContent = item.label;
      const state = document.createElement('span');
      state.textContent = '开';
      btn.append(txt, state);
      btn.addEventListener('click', () => this.callbacks.onToggleLayer(item.key));
      this.layerButtons.set(item.key, btn);
      grid.appendChild(btn);
    }

    this.layersPopover.append(header, grid);
    this.root.appendChild(this.layersPopover);
  }

  private buildInspectorCard(): void {
    this.inspectorCard = document.createElement('section');
    this.inspectorCard.className = 'card inspector-card hidden';
    this.inspectorCard.setAttribute('aria-label', '车辆检视卡片');

    const header = document.createElement('div');
    header.className = 'card-header';
    const titleWrap = document.createElement('div');
    titleWrap.className = 'card-title';
    this.inspTitleEl = document.createElement('span');
    this.inspSourceBadge = document.createElement('span');
    this.inspSourceBadge.className = 'status-badge slate';
    titleWrap.append(this.inspTitleEl, this.inspSourceBadge);

    const actions = document.createElement('div');
    actions.style.display = 'flex';
    actions.style.gap = '6px';
    this.inspFollowBtn = document.createElement('button');
    this.inspFollowBtn.type = 'button';
    this.inspFollowBtn.className = 'icon-btn';
    this.inspFollowBtn.textContent = '🎯 跟随视角';
    this.inspFollowBtn.addEventListener('click', () => this.callbacks.onToggleFollow());

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'icon-btn';
    closeBtn.textContent = '✕';
    closeBtn.addEventListener('click', () => this.callbacks.onSelectBus(null));
    actions.append(this.inspFollowBtn, closeBtn);
    header.append(titleWrap, actions);

    const grid = document.createElement('div');
    grid.className = 'grid-2';

    const makeKv = (label: string): { box: HTMLElement; labelEl: HTMLElement; val: HTMLElement } => {
      const box = document.createElement('div');
      box.className = 'kv';
      const labelEl = document.createElement('div');
      labelEl.className = 'kv-label';
      labelEl.textContent = label;
      const val = document.createElement('div');
      val.className = 'kv-val';
      box.append(labelEl, val);
      return { box, labelEl, val };
    };

    const dirKv = makeKv('行驶方向');
    const spdKv = makeKv('实时车速');
    const stateKv = makeKv('车辆状态');
    const nextKv = makeKv('下一站');
    const etaKv = makeKv('开往终点');
    const plateKv = makeKv('车牌号');
    const comfortKv = makeKv('车厢舒适度');
    const barrierKv = makeKv('无障碍低地板');

    this.inspDirEl = dirKv.val;
    this.inspSpeedEl = spdKv.val;
    this.inspStateEl = stateKv.val;
    this.inspNextStopEl = nextKv.val;
    this.inspEtaLabelEl = etaKv.labelEl;
    this.inspSchoolEtaEl = etaKv.val;
    this.inspPlateLabelEl = plateKv.labelEl;
    this.inspPlateEl = plateKv.val;
    this.inspComfortLabelEl = comfortKv.labelEl;
    this.inspComfortEl = comfortKv.val;
    this.inspBarrierLabelEl = barrierKv.labelEl;
    this.inspBarrierEl = barrierKv.val;

    grid.append(
      dirKv.box,
      spdKv.box,
      stateKv.box,
      nextKv.box,
      etaKv.box,
      plateKv.box,
      comfortKv.box,
      barrierKv.box
    );

    this.inspectorCard.append(header, grid);
    this.root.appendChild(this.inspectorCard);
  }

  private buildStopTimetableCard(): void {
    this.stopCard = document.createElement('section');
    this.stopCard.className = 'card stop-timetable-card hidden';
    this.stopCard.setAttribute('aria-label', '站点时刻表卡片');

    const header = document.createElement('div');
    header.className = 'card-header';
    const titleWrap = document.createElement('div');
    titleWrap.className = 'card-title';
    this.stopTitleEl = document.createElement('span');
    this.stopCountBadge = document.createElement('span');
    this.stopCountBadge.className = 'status-badge sky';
    titleWrap.append(this.stopTitleEl, this.stopCountBadge);

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'icon-btn';
    closeBtn.textContent = '✕';
    closeBtn.addEventListener('click', () => this.callbacks.onSelectStop(null));
    header.append(titleWrap, closeBtn);

    const filterBar = document.createElement('div');
    filterBar.className = 'stop-filter-bar';
    const filterItems: Array<{ key: 'all' | 'south' | 'north'; label: string }> = [
      { key: 'all', label: '全部方向' },
      { key: 'south', label: '下行' },
      { key: 'north', label: '上行' }
    ];
    for (const item of filterItems) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn';
      btn.textContent = item.label;
      btn.addEventListener('click', () => {
        this.stopFilter = item.key;
        for (const [k, b] of this.stopFilterButtons) {
          b.classList.toggle('active', k === this.stopFilter);
        }
        if (this.currentStopData) {
          this.updateStopCard(this.currentStopData, true);
        }
      });
      if (item.key === 'all') btn.classList.add('active');
      this.stopFilterButtons.set(item.key, btn);
      filterBar.appendChild(btn);
    }

    this.stopRoutesEl = document.createElement('div');
    this.stopRoutesEl.className = 'stop-routes-list';

    this.stopCard.append(header, filterBar, this.stopRoutesEl);
    this.root.appendChild(this.stopCard);
  }

  private syncPresetButtons(): void {
    for (const [id, btn] of this.presetButtons) {
      btn.classList.toggle('active', id === this.activePreset);
    }
  }

  private updateOverlayVisibility(): void {
    this.commuteDrawer.classList.toggle('hidden', !this.commuteOpen);
    this.commuteBtn.classList.toggle('active', this.commuteOpen);

    this.calibPopover.classList.toggle('hidden', !this.calibOpen);
    this.calibBtn.classList.toggle('active', this.calibOpen);

    this.layersPopover.classList.toggle('hidden', !this.layersOpen);
    this.layersBtn.classList.toggle('active', this.layersOpen);
  }

  public setActivePreset(preset: CameraPresetId): void {
    this.activePreset = preset;
    this.syncPresetButtons();
  }

  public closeOverlays(): boolean {
    if (this.calibOpen || this.layersOpen) {
      this.calibOpen = false;
      this.layersOpen = false;
      this.updateOverlayVisibility();
      return true;
    }
    return false;
  }

  public showToast(message: string): void {
    this.toastEl.textContent = message;
    this.toastEl.classList.remove('hidden');
    if (this.toastTimer !== null) {
      window.clearTimeout(this.toastTimer);
    }
    this.toastTimer = window.setTimeout(() => {
      this.toastEl.classList.add('hidden');
      this.toastTimer = null;
    }, 3200);
  }

  public update(snapshot: HudSnapshot): void {
    // Clock & LIVE chip
    this.clockEl.textContent = snapshot.clockLabel;
    this.liveClockChip.classList.toggle('hidden', !snapshot.isLiveClock);

    // Pause & Speed
    this.pauseBtn.textContent = snapshot.paused ? '▶' : '⏸';
    this.pauseBtn.classList.toggle('active', snapshot.paused);
    for (const [spd, btn] of this.speedButtons) {
      btn.classList.toggle('active', snapshot.speedMultiplier === spd && !snapshot.paused);
    }

    // Orientation
    for (const [mode, btn] of this.orientButtons) {
      btn.classList.toggle('active', snapshot.orientation === mode);
    }

    // Jump buttons
    const currentJump = snapshot.isLiveClock ? 'live' : this.activeJumpKey;
    for (const [key, btn] of this.jumpButtons) {
      btn.classList.toggle('active', key === currentJump);
    }

    // Time-of-day
    for (const [mode, btn] of this.todButtons) {
      btn.classList.toggle('active', snapshot.timeOfDayMode === mode);
    }

    // Basemap mode
    for (const [mode, btn] of this.basemapButtons) {
      btn.classList.toggle('active', snapshot.basemapMode === mode);
    }

    // Weather & L2 Health
    const icon = WEATHER_ICON[snapshot.weather.condition] ?? '⛅';
    this.weatherTextEl.textContent = `${icon} ${Math.round(snapshot.weather.tempC)}°C ${snapshot.weather.label}`;

    const isL2 = snapshot.l2Health.mode === 'l2-ready';
    this.l2StatusChip.className = `live-chip ${isL2 ? 'l2' : 'sim'}`;
    this.l2StatusChip.textContent = isL2 ? `L2 实时 (${snapshot.liveTrackedCount})` : 'L1 推算';
    this.busCountEl.textContent = `${snapshot.activeBusCount}车 · ${snapshot.activeTrainCount}列`;

    // Layer toggles
    for (const item of LAYER_LABELS) {
      const btn = this.layerButtons.get(item.key);
      if (!btn) continue;
      const on = snapshot.layers[item.key];
      btn.classList.toggle('active', on);
      const stateSpan = btn.lastElementChild;
      if (stateSpan) stateSpan.textContent = on ? '开' : '关';
    }

    // Commute Drawer (Iron Law 2: never overwrite bellInput while user focuses it)
    if (document.activeElement !== this.bellInput && this.bellInput.value !== snapshot.commute.targetBellClock) {
      this.bellInput.value = snapshot.commute.targetBellClock;
    }

    this.syncCommuteRows(snapshot.commute.options);
    this.commuteAltEl.textContent = `🚲 骑行直达约 ${snapshot.commute.bikeTotalMin} 分钟 · 🚶 全程步行约 ${snapshot.commute.walkTotalMin} 分钟`;
    this.syncLabelEl.textContent = `L2 同步: ${snapshot.lastL2SyncLabel}`;

    // Bus / Train Inspector Card
    if (snapshot.selectedBus) {
      this.inspectorCard.classList.remove('hidden');
      this.updateInspector(snapshot.selectedBus, snapshot.followSelected);
    } else if (snapshot.selectedTrain) {
      this.inspectorCard.classList.remove('hidden');
      this.updateTrainInspector(snapshot.selectedTrain, snapshot.followSelected);
    } else {
      this.inspectorCard.classList.add('hidden');
    }

    // Stop Timetable Card
    this.currentStopData = snapshot.selectedStop;
    if (!snapshot.selectedStop) {
      this.stopCard.classList.add('hidden');
      this.lastStopSignature = '';
    } else {
      this.stopCard.classList.remove('hidden');
      this.updateStopCard(snapshot.selectedStop, false);
    }
  }

  private syncCommuteRows(options: CommuteOption[]): void {
    const existingRows = new Map<string, HTMLTableRowElement>();
    for (const tr of Array.from(this.commuteTbody.querySelectorAll('tr'))) {
      const key = tr.getAttribute('data-line');
      if (key) existingRows.set(key, tr);
    }

    const orderedRows: HTMLTableRowElement[] = [];
    for (const opt of options) {
      let tr = existingRows.get(opt.lineName);
      if (!tr) {
        tr = this.createCommuteRow(opt.lineName);
      }
      this.patchCommuteRow(tr, opt);
      orderedRows.push(tr);
    }

    // Reorder / attach only if structure changed
    let needsReplace = this.commuteTbody.children.length !== orderedRows.length;
    if (!needsReplace) {
      for (let i = 0; i < orderedRows.length; i += 1) {
        if (this.commuteTbody.children[i] !== orderedRows[i]) {
          needsReplace = true;
          break;
        }
      }
    }
    if (needsReplace) {
      this.commuteTbody.replaceChildren(...orderedRows);
    }
  }

  private createCommuteRow(lineName: string): HTMLTableRowElement {
    const tr = document.createElement('tr');
    tr.className = 'drawer-row';
    tr.setAttribute('data-line', lineName);
    for (let i = 0; i < 5; i += 1) {
      tr.appendChild(document.createElement('td'));
    }
    tr.addEventListener('click', () => this.callbacks.onFocusLine(lineName));
    return tr;
  }

  private patchCommuteRow(tr: HTMLTableRowElement, opt: CommuteOption): void {
    tr.classList.toggle('recommended', opt.isRecommended);
    const cells = tr.children;
    const tdRoute = cells[0] as HTMLTableCellElement;
    const tdWait = cells[1] as HTMLTableCellElement;
    const tdRide = cells[2] as HTMLTableCellElement;
    const tdTotal = cells[3] as HTMLTableCellElement;
    const tdStatus = cells[4] as HTMLTableCellElement;

    // 1. Line + recommended tag
    const recHtml = opt.isRecommended ? '<span class="status-badge emerald">推荐</span>' : '';
    const l2Tag = opt.l2Supported ? '' : '<div class="sub-meta">仅L1推算</div>';
    tdRoute.innerHTML = `
      <div class="route-cell">
        <span class="route-swatch" style="background:${opt.color}"></span>
        <strong>${opt.lineName}</strong>
        ${recHtml}
      </div>
      ${l2Tag}
    `;

    // 2. Wait
    const waitStr = opt.waitMin !== null ? `${Math.round(opt.waitMin)}m` : '--';
    const stopsHint = opt.stopsAway !== null ? `${opt.stopsAway}站` : opt.distanceMeters !== null ? `${Math.round(opt.distanceMeters)}m` : '时刻推算';
    tdWait.innerHTML = `<div class="mono"><strong>${waitStr}</strong></div><div class="sub-meta">${stopsHint}</div>`;

    // 3. Ride + Walk
    tdRide.innerHTML = `<div class="mono">${Math.round(opt.rideMin)}m</div><div class="sub-meta">步${Math.round(opt.walkStartMin + opt.walkEndMin)}m</div>`;

    // 4. Total door-to-school + beats bell
    const totalStr = opt.totalMin !== null ? `${Math.round(opt.totalMin)}m` : '--';
    const etaStr = opt.etaSchoolClock ?? '--:--';
    const bellBadge =
      opt.beatsBell === true
        ? '<span class="status-badge emerald">准点</span>'
        : opt.beatsBell === false
          ? '<span class="status-badge rose">偏晚</span>'
          : '<span class="status-badge slate">待发</span>';
    tdTotal.innerHTML = `
      <div class="mono"><strong>${totalStr}</strong> · ${etaStr} ${bellBadge}</div>
    `;

    // 5. Source + vehicle details
    const src = sourceLabel(opt.source, opt.scheduleSource);
    const extras: string[] = [];
    if (opt.licensePlate) extras.push(opt.licensePlate);
    if (opt.comfort > 0) extras.push(COMFORT_LABEL[opt.comfort]);
    if (opt.barrierFree === true) extras.push('♿无障碍');
    if (opt.scheduleMsg) extras.push(opt.scheduleMsg);
    const extraLine = extras.length > 0 ? extras.join(' · ') : opt.note;
    tdStatus.innerHTML = `
      <span class="status-badge ${src.cls}">${src.text}</span>
      <div class="sub-meta">${extraLine}</div>
    `;
  }

  private updateInspector(bus: BusAgent, followSelected: boolean): void {
    this.inspTitleEl.textContent = `${bus.lineName} (${bus.shortLabel})`;
    const src = sourceLabel(bus.liveSource, bus.terminusDeparture ? 'timetable' : 'headway');
    this.inspSourceBadge.className = `status-badge ${src.cls}`;
    this.inspSourceBadge.textContent = src.text;

    if (bus.role === 'primary') {
      this.inspDirEl.textContent =
        bus.direction === 'south'
          ? `下行（南行）· 往 ${bus.destinationName}`
          : `上行（北行）· 往 ${bus.destinationName}`;
      this.inspEtaLabelEl.textContent = '预计到校';
      this.inspSchoolEtaEl.textContent =
        bus.etaSchoolMin !== null ? `约 ${Math.max(1, Math.round(bus.etaSchoolMin))} 分钟` : '已过校站或返程';
    } else {
      this.inspDirEl.textContent = `${bus.direction === 'south' ? '下行' : '上行'} · 往 ${bus.destinationName}`;
      this.inspEtaLabelEl.textContent = '开往终点';
      this.inspSchoolEtaEl.textContent = bus.destinationName;
    }

    this.inspSpeedEl.textContent = `${Math.round(bus.speedMps * 3.6)} km/h`;
    this.inspStateEl.textContent = STATE_LABEL[bus.state];
    this.inspNextStopEl.textContent = bus.nextStopName ?? '终点站附近';
    this.inspPlateLabelEl.textContent = '车牌号';
    this.inspPlateEl.textContent = bus.licensePlate
      ? bus.licensePlate
      : bus.terminusDeparture
        ? `始发 ${bus.terminusDeparture} 班（时刻表车辆）`
        : '未上报（仿真车辆）';
    this.inspComfortLabelEl.textContent = '车厢舒适度';
    this.inspComfortEl.textContent = COMFORT_LABEL[bus.comfort];
    this.inspBarrierLabelEl.textContent = '无障碍低地板';
    this.inspBarrierEl.textContent =
      bus.barrierFree === true ? '是（无障碍）' : bus.barrierFree === false ? '否' : '未知';

    this.inspFollowBtn.classList.toggle('active', followSelected);
    this.inspFollowBtn.textContent = followSelected ? '🎯 跟随中' : '🎯 跟随视角';
  }

  private updateTrainInspector(train: TrainAgent, followSelected: boolean): void {
    this.inspTitleEl.textContent = `${train.lineName} · ${train.trainNo}`;
    this.inspSourceBadge.className = `status-badge ${train.kind === 'suburban-jinshan' ? 'sky' : train.kind === 'national-rail' ? 'amber' : 'emerald'}`;
    this.inspSourceBadge.textContent = train.serviceLabel;

    this.inspDirEl.textContent = train.originName
      ? `${train.direction === 'south' ? '下行' : '上行'} · ${train.originName} → ${train.destinationName}`
      : `${train.direction === 'south' ? '下行' : '上行'} · 往 ${train.destinationName}`;
    this.inspSpeedEl.textContent = `${Math.round(train.speedMps * 3.6)} km/h`;
    this.inspStateEl.textContent =
      train.state === 'DWELLING'
        ? `站台停靠 (${train.currentStationName ?? ''})`
        : train.state === 'PASS_THROUGH'
          ? '高速通过'
          : '巡航行驶';
    this.inspNextStopEl.textContent = train.nextStationName ?? '不停站通过 / 区间运行';
    this.inspEtaLabelEl.textContent = '停靠方式';
    this.inspSchoolEtaEl.textContent = train.stopsAtXinzhuang ? '经停沿线站台' : '不停站通过';
    this.inspPlateLabelEl.textContent = '列车编组';
    this.inspPlateEl.textContent = `${train.carCount} 节编组`;
    this.inspComfortLabelEl.textContent = '列车类型';
    this.inspComfortEl.textContent = train.serviceLabel;
    this.inspBarrierLabelEl.textContent = '线路类别';
    this.inspBarrierEl.textContent =
      train.routeNote
        ? train.routeNote
        : train.kind === 'metro-1' || train.kind === 'metro-5'
          ? '城市轨道交通'
          : train.kind === 'suburban-jinshan'
            ? '市域铁路'
            : '国铁干线';

    this.inspFollowBtn.classList.toggle('active', followSelected);
    this.inspFollowBtn.textContent = followSelected ? '🎯 跟随中' : '🎯 跟随视角';
  }

  private updateStopCard(stop: StopTimetableSummary, forceRebuild: boolean): void {
    this.stopTitleEl.textContent = `🚏 ${stop.stopName}`;
    this.stopCountBadge.textContent = `${stop.routes.length} 条线`;

    const isZhongchunStop =
      stop.stopName.startsWith('中春路') || stop.stopName === '申北路中春路';
    const southBtn = this.stopFilterButtons.get('south');
    const northBtn = this.stopFilterButtons.get('north');
    if (southBtn) southBtn.textContent = isZhongchunStop ? '下行（去学校方向）' : '下行';
    if (northBtn) northBtn.textContent = isZhongchunStop ? '上行（去申北路）' : '上行';

    const filtered: StopRouteTimetable[] =
      this.stopFilter === 'all'
        ? stop.routes
        : stop.routes.filter((r) => r.direction === this.stopFilter);

    const expandedKey = [...this.expandedStopRoutes].sort().join(',');
    const dataKey = filtered
      .map(
        (r) =>
          `${r.routeId}:${r.nextArrivalMin ?? 'n'}:${r.nextBusLabel ?? ''}:${r.upcomingArrivals[0] ?? ''}`
      )
      .join('|');
    const signature = `${stop.stopName}::${this.stopFilter}::${expandedKey}::${dataKey}`;

    if (!forceRebuild && signature === this.lastStopSignature) {
      return;
    }
    this.lastStopSignature = signature;

    if (filtered.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'stop-empty-hint';
      empty.textContent = '该方向暂无经停线路，可切换“全部方向”查看。';
      this.stopRoutesEl.replaceChildren(empty);
      return;
    }

    const cards: HTMLElement[] = [];
    for (const r of filtered) {
      const card = document.createElement('div');
      card.className = 'stop-route-item';

      const top = document.createElement('div');
      top.className = 'stop-route-top';

      const leftInfo = document.createElement('div');
      leftInfo.className = 'stop-route-title';
      const swatch = document.createElement('span');
      swatch.className = 'route-swatch';
      swatch.style.background = r.color;
      const nameEl = document.createElement('strong');
      nameEl.textContent = r.lineName;
      const dirEl = document.createElement('span');
      dirEl.className = 'stop-route-dest';
      dirEl.textContent = `往 ${r.destinationName}`;
      leftInfo.append(swatch, nameEl, dirEl);

      const srcBadge = document.createElement('span');
      const isTimetable = r.scheduleSource === 'timetable';
      srcBadge.className = `status-badge ${isTimetable ? 'sky' : 'slate'}`;
      srcBadge.textContent = isTimetable ? '实测时刻表' : '班距推算';
      top.append(leftInfo, srcBadge);

      const metaRow = document.createElement('div');
      metaRow.className = 'stop-route-meta';
      const etaText =
        r.nextArrivalMin !== null
          ? r.nextArrivalMin === 0
            ? '即将进站'
            : `约 ${r.nextArrivalMin} 分钟`
          : '暂无近期班次';
      const etaStrong = document.createElement('strong');
      etaStrong.className = r.nextArrivalMin !== null ? 'mono stop-eta-live' : 'mono';
      etaStrong.textContent = etaText;
      const detailSpan = document.createElement('span');
      detailSpan.className = 'sub-meta';
      detailSpan.textContent = `${r.nextBusLabel ?? ''} · 首末班 ${r.firstBus}–${r.lastBus}`;
      metaRow.append(etaStrong, detailSpan);

      const upcomingRow = document.createElement('div');
      upcomingRow.className = 'stop-upcoming-row';
      const upLabel = document.createElement('span');
      upLabel.className = 'sub-meta';
      upLabel.textContent = '近期到站:';
      upcomingRow.appendChild(upLabel);

      if (r.upcomingArrivals.length === 0) {
        const noneChip = document.createElement('span');
        noneChip.className = 'sub-meta';
        noneChip.textContent = '今日已末班';
        upcomingRow.appendChild(noneChip);
      } else {
        for (let idx = 0; idx < r.upcomingArrivals.length; idx += 1) {
          const chip = document.createElement('span');
          chip.className = idx === 0 ? 'time-chip next' : 'time-chip';
          chip.textContent = r.upcomingArrivals[idx];
          upcomingRow.appendChild(chip);
        }
      }

      const actionsRow = document.createElement('div');
      actionsRow.className = 'stop-route-actions';
      const isExpanded = this.expandedStopRoutes.has(r.routeId);
      const toggleBtn = document.createElement('button');
      toggleBtn.type = 'button';
      toggleBtn.className = isExpanded ? 'icon-btn active' : 'icon-btn';
      toggleBtn.textContent = isExpanded
        ? `收起全天时刻表 (${r.allDayTimes.length}班)`
        : `展开全天时刻表 (${r.allDayTimes.length}班)`;
      toggleBtn.addEventListener('click', () => {
        if (this.expandedStopRoutes.has(r.routeId)) {
          this.expandedStopRoutes.delete(r.routeId);
        } else {
          this.expandedStopRoutes.add(r.routeId);
        }
        this.updateStopCard(stop, true);
      });
      actionsRow.appendChild(toggleBtn);

      card.append(top, metaRow, upcomingRow, actionsRow);

      if (isExpanded) {
        const grid = document.createElement('div');
        grid.className = 'stop-allday-grid mono';
        const nextTime = r.upcomingArrivals[0] ?? '';
        for (const t of r.allDayTimes) {
          const cell = document.createElement('span');
          cell.className = t === nextTime ? 'allday-cell next' : 'allday-cell';
          cell.textContent = t;
          grid.appendChild(cell);
        }
        card.appendChild(grid);
      }

      cards.push(card);
    }

    this.stopRoutesEl.replaceChildren(...cards);
  }

  public dispose(): void {
    this.resizeObserver.disconnect();
    if (this.toastTimer !== null) {
      window.clearTimeout(this.toastTimer);
    }
  }
}
