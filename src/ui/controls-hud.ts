import { QUALITY_PRESETS } from '../config/presets';
import { isHorionSpecificLabel, type MediaDeviceOption } from '../media/devices';
import type { FitMode, PortalMode, QualityPresetId } from '../types/portal';
import { ICONS } from './icons';

export interface HudCallbacks {
  onToggleAudio: () => void;
  onToggleFullscreen: () => void;
  onToggleDiagnostics: () => void;
  onTogglePip: () => void;
  onToggleCinema: () => void;
  onManualReconnect: () => void;
  onRetryCamera: () => void;
  onDrawerOpen?: () => void;
  onSelectCamera: (deviceId: string) => void;
  onSelectMic: (deviceId: string) => void;
  onSelectQuality: (quality: QualityPresetId) => void;
  onSelectMode: (mode: PortalMode, rotateSeconds: number) => void;
  onSelectFit: (fit: FitMode) => void;
}

export class ControlsHud {
  private readonly root: HTMLElement;
  private readonly hudEl: HTMLElement;
  private readonly drawerEl: HTMLElement;
  private readonly callbacks: HudCallbacks;

  private readonly audioBtn: HTMLButtonElement;
  private readonly audioLabel: HTMLSpanElement;
  private readonly audioIconWrap: HTMLSpanElement;

  private readonly diagBtn: HTMLButtonElement;
  private readonly setupBtn: HTMLButtonElement;
  private readonly fullscreenBtn: HTMLButtonElement;
  private readonly fullscreenIconWrap: HTMLSpanElement;
  private readonly fullscreenLabel: HTMLSpanElement;

  private readonly cameraSelect: HTMLSelectElement;
  private readonly cameraStatusEl: HTMLElement;
  private readonly micSelect: HTMLSelectElement;
  private readonly qualitySelect: HTMLSelectElement;
  private readonly layoutSelect: HTMLSelectElement;

  private readonly fitCoverBtn: HTMLButtonElement;
  private readonly fitContainBtn: HTMLButtonElement;
  private readonly pipBtn: HTMLButtonElement;
  private readonly cinemaBtn: HTMLButtonElement;

  private drawerOpen = false;
  private idleTimer: number | null = null;
  private destroyed = false;

  private readonly onActivity = () => {
    this.wakeUp();
  };

  constructor(params: {
    root: HTMLElement;
    kiosk: boolean;
    initialQuality: QualityPresetId;
    initialMode: PortalMode;
    initialRotateSeconds: number;
    initialFit: FitMode;
    callbacks: HudCallbacks;
  }) {
    this.root = params.root;
    this.callbacks = params.callbacks;

    this.hudEl = document.createElement('div');
    this.hudEl.className = 'portal-hud';

    // Drawer de ajustes discretos (C)
    this.drawerEl = document.createElement('div');
    this.drawerEl.className = 'portal-drawer';

    const drawerHeader = document.createElement('div');
    drawerHeader.className = 'drawer-header';
    const drawerTitle = document.createElement('span');
    drawerTitle.textContent = 'Ajustes do Portal';
    const closeDrawerBtn = document.createElement('button');
    closeDrawerBtn.type = 'button';
    closeDrawerBtn.className = 'hud-btn';
    closeDrawerBtn.style.height = '26px';
    closeDrawerBtn.style.padding = '0 6px';
    closeDrawerBtn.innerHTML = ICONS.close;
    closeDrawerBtn.addEventListener('click', () => this.setDrawerOpen(false));
    drawerHeader.append(drawerTitle, closeDrawerBtn);

    this.cameraSelect = document.createElement('select');
    this.cameraSelect.className = 'drawer-select';
    this.cameraSelect.addEventListener('change', () => {
      if (this.cameraSelect.value) {
        this.callbacks.onSelectCamera(this.cameraSelect.value);
      } else {
        this.callbacks.onRetryCamera();
      }
    });

    const retryCameraBtn = document.createElement('button');
    retryCameraBtn.type = 'button';
    retryCameraBtn.className = 'drawer-icon-btn';
    retryCameraBtn.title = 'Detectar câmera novamente';
    retryCameraBtn.innerHTML = ICONS.refresh;
    retryCameraBtn.addEventListener('click', () => {
      this.callbacks.onRetryCamera();
    });

    const cameraWrap = document.createElement('div');
    cameraWrap.className = 'drawer-inline';
    cameraWrap.append(this.cameraSelect, retryCameraBtn);

    this.cameraStatusEl = document.createElement('div');
    this.cameraStatusEl.className = 'drawer-camera-status';
    this.cameraStatusEl.textContent = 'Detectando câmera...';

    this.micSelect = document.createElement('select');
    this.micSelect.className = 'drawer-select';
    this.micSelect.addEventListener('change', () => {
      if (this.micSelect.value) {
        this.callbacks.onSelectMic(this.micSelect.value);
      }
    });

    this.qualitySelect = document.createElement('select');
    this.qualitySelect.className = 'drawer-select';
    for (const preset of Object.values(QUALITY_PRESETS)) {
      const opt = document.createElement('option');
      opt.value = preset.id;
      opt.textContent = preset.label;
      this.qualitySelect.appendChild(opt);
    }
    this.qualitySelect.value = params.initialQuality;
    this.qualitySelect.addEventListener('change', () => {
      this.callbacks.onSelectQuality(this.qualitySelect.value as QualityPresetId);
    });

    this.layoutSelect = document.createElement('select');
    this.layoutSelect.className = 'drawer-select';
    const layoutOptions: Array<[string, string]> = [
      ['mirror:0', 'Espelho / Par (1:1)'],
      ['grid:0', 'Grade (múltiplas unidades)'],
      ['grid:45', 'Rodízio automático (45s)'],
    ];
    for (const [val, label] of layoutOptions) {
      const opt = document.createElement('option');
      opt.value = val;
      opt.textContent = label;
      this.layoutSelect.appendChild(opt);
    }
    if (params.initialMode === 'grid' && params.initialRotateSeconds > 0) {
      this.layoutSelect.value = 'grid:45';
    } else if (params.initialMode === 'grid') {
      this.layoutSelect.value = 'grid:0';
    } else {
      this.layoutSelect.value = 'mirror:0';
    }
    this.layoutSelect.addEventListener('change', () => {
      const [m, r] = this.layoutSelect.value.split(':');
      this.callbacks.onSelectMode(
        m === 'grid' ? 'grid' : 'mirror',
        Number.parseInt(r || '0', 10) || 0,
      );
    });

    const cameraRow = this.makeDrawerRow('Câmera', cameraWrap);
    cameraRow.appendChild(this.cameraStatusEl);

    this.drawerEl.append(
      drawerHeader,
      cameraRow,
      this.makeDrawerRow('Microfone', this.micSelect),
      this.makeDrawerRow('Qualidade', this.qualitySelect),
      this.makeDrawerRow('Visualização', this.layoutSelect),
    );

    const actions = document.createElement('div');
    actions.className = 'drawer-actions';

    this.fitCoverBtn = this.makeChip('Preencher tela', params.initialFit === 'cover', () => {
      this.setFitState('cover');
      this.callbacks.onSelectFit('cover');
    });
    this.fitContainBtn = this.makeChip('Enquadramento inteiro', params.initialFit === 'contain', () => {
      this.setFitState('contain');
      this.callbacks.onSelectFit('contain');
    });
    this.pipBtn = this.makeChip('Prévia local (P)', false, () => {
      this.callbacks.onTogglePip();
    });
    this.cinemaBtn = this.makeChip('Modo cinema (H)', false, () => {
      this.callbacks.onToggleCinema();
    });

    actions.append(this.fitCoverBtn, this.fitContainBtn, this.pipBtn, this.cinemaBtn);

    if (!params.kiosk) {
      const configLink = document.createElement('a');
      configLink.className = 'drawer-chip';
      configLink.href = '/';
      configLink.textContent = 'Configurador';
      actions.appendChild(configLink);
    }

    const shortcuts = document.createElement('div');
    shortcuts.className = 'drawer-shortcuts';
    shortcuts.textContent =
      'Atalhos: M áudio · F tela cheia · D diagnóstico · C ajustes · P prévia · H cinema · R reconectar';

    this.drawerEl.append(actions, shortcuts);

    // Barra flutuante compacta
    const bar = document.createElement('div');
    bar.className = 'portal-hud-bar';

    this.audioBtn = document.createElement('button');
    this.audioBtn.type = 'button';
    this.audioBtn.className = 'hud-btn';
    this.audioBtn.title = 'Alternar áudio do portal (M)';
    this.audioIconWrap = document.createElement('span');
    this.audioIconWrap.style.display = 'inline-flex';
    this.audioIconWrap.innerHTML = ICONS.micOff;
    this.audioLabel = document.createElement('span');
    this.audioLabel.textContent = 'Áudio mudo';
    this.audioBtn.append(this.audioIconWrap, this.audioLabel);
    this.audioBtn.addEventListener('click', () => this.callbacks.onToggleAudio());

    this.setupBtn = document.createElement('button');
    this.setupBtn.type = 'button';
    this.setupBtn.className = 'hud-btn';
    this.setupBtn.title = 'Câmera e qualidade (C)';
    this.setupBtn.innerHTML = `${ICONS.sliders}<span>Ajustes</span>`;
    this.setupBtn.addEventListener('click', () => this.setDrawerOpen(!this.drawerOpen));

    this.diagBtn = document.createElement('button');
    this.diagBtn.type = 'button';
    this.diagBtn.className = 'hud-btn';
    this.diagBtn.title = 'Diagnóstico rápido (D)';
    this.diagBtn.innerHTML = `${ICONS.activity}<span>Diagnóstico</span>`;
    this.diagBtn.addEventListener('click', () => this.callbacks.onToggleDiagnostics());

    const reconnectBtn = document.createElement('button');
    reconnectBtn.type = 'button';
    reconnectBtn.className = 'hud-btn';
    reconnectBtn.title = 'Reconectar portal (R)';
    reconnectBtn.innerHTML = ICONS.refresh;
    reconnectBtn.addEventListener('click', () => this.callbacks.onManualReconnect());

    this.fullscreenBtn = document.createElement('button');
    this.fullscreenBtn.type = 'button';
    this.fullscreenBtn.className = 'hud-btn';
    this.fullscreenBtn.title = 'Tela cheia (F)';
    this.fullscreenIconWrap = document.createElement('span');
    this.fullscreenIconWrap.style.display = 'inline-flex';
    this.fullscreenIconWrap.innerHTML = ICONS.fullscreenEnter;
    this.fullscreenLabel = document.createElement('span');
    this.fullscreenLabel.textContent = 'Tela cheia';
    this.fullscreenBtn.append(this.fullscreenIconWrap, this.fullscreenLabel);
    this.fullscreenBtn.addEventListener('click', () => this.callbacks.onToggleFullscreen());

    const divider = document.createElement('span');
    divider.className = 'hud-divider';

    bar.append(
      this.audioBtn,
      divider,
      this.setupBtn,
      this.diagBtn,
      reconnectBtn,
      this.fullscreenBtn,
    );

    this.hudEl.append(this.drawerEl, bar);
    this.root.appendChild(this.hudEl);

    window.addEventListener('pointermove', this.onActivity, { passive: true });
    window.addEventListener('pointerdown', this.onActivity, { passive: true });
    window.addEventListener('touchstart', this.onActivity, { passive: true });
    window.addEventListener('keydown', this.onActivity);

    this.wakeUp();
  }

  wakeUp(): void {
    if (this.destroyed) {
      return;
    }
    this.root.classList.remove('is-idle');
    if (this.idleTimer !== null) {
      window.clearTimeout(this.idleTimer);
    }
    this.idleTimer = window.setTimeout(() => {
      if (!this.drawerOpen) {
        this.root.classList.add('is-idle');
      }
    }, 4500);
  }

  setDrawerOpen(open: boolean): void {
    this.drawerOpen = open;
    this.drawerEl.classList.toggle('is-open', open);
    this.setupBtn.classList.toggle('is-active', open);
    this.hudEl.classList.toggle('is-pinned', open);
    if (open) {
      this.wakeUp();
      this.callbacks.onDrawerOpen?.();
    }
  }

  setCameraStatus(label: string, isFallback: boolean, detail?: string | null): void {
    this.cameraStatusEl.classList.toggle('is-warning', isFallback);
    if (isFallback && detail) {
      this.cameraStatusEl.textContent = detail;
    } else if (isFallback) {
      this.cameraStatusEl.textContent = `${label} — clique no botão ao lado para tentar detectar`;
    } else {
      this.cameraStatusEl.textContent = `Ativa: ${label}`;
    }
  }

  toggleDrawer(): boolean {
    this.setDrawerOpen(!this.drawerOpen);
    return this.drawerOpen;
  }

  setAudioState(enabled: boolean, remainingSeconds?: number): void {
    this.audioBtn.classList.toggle('is-audio-live', enabled);
    this.audioIconWrap.innerHTML = enabled ? ICONS.micOn : ICONS.micOff;
    if (!enabled) {
      this.audioLabel.textContent = 'Áudio mudo';
    } else if (remainingSeconds && remainingSeconds > 0) {
      this.audioLabel.textContent = `Áudio (${remainingSeconds}s)`;
    } else {
      this.audioLabel.textContent = 'Áudio ativo';
    }
  }

  setDiagnosticsActive(active: boolean): void {
    this.diagBtn.classList.toggle('is-active', active);
  }

  setFullscreenState(isFullscreen: boolean): void {
    this.fullscreenBtn.classList.toggle('is-active', isFullscreen);
    this.fullscreenIconWrap.innerHTML = isFullscreen
      ? ICONS.fullscreenExit
      : ICONS.fullscreenEnter;
    this.fullscreenLabel.textContent = isFullscreen ? 'Sair tela cheia' : 'Tela cheia';
  }

  setPipState(visible: boolean): void {
    this.pipBtn.classList.toggle('is-active', visible);
  }

  setCinemaState(enabled: boolean): void {
    this.cinemaBtn.classList.toggle('is-active', enabled);
  }

  setFitState(fit: FitMode): void {
    this.fitCoverBtn.classList.toggle('is-active', fit === 'cover');
    this.fitContainBtn.classList.toggle('is-active', fit === 'contain');
  }

  updateDevices(params: {
    cameras: MediaDeviceOption[];
    microphones: MediaDeviceOption[];
    activeCameraId: string | null;
    activeMicId: string | null;
  }): void {
    this.cameraSelect.innerHTML = '';
    if (params.cameras.length === 0) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = 'Nenhuma câmera detectada (fallback)';
      this.cameraSelect.appendChild(opt);
    } else {
      for (const cam of params.cameras) {
        const opt = document.createElement('option');
        opt.value = cam.deviceId;
        opt.textContent = isHorionSpecificLabel(cam.label)
          ? `${cam.label} (Horion detectada)`
          : cam.label;
        this.cameraSelect.appendChild(opt);
      }
      if (params.activeCameraId) {
        this.cameraSelect.value = params.activeCameraId;
      }
    }

    this.micSelect.innerHTML = '';
    if (params.microphones.length === 0) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = 'Microfone padrão do sistema';
      this.micSelect.appendChild(opt);
    } else {
      for (const mic of params.microphones) {
        const opt = document.createElement('option');
        opt.value = mic.deviceId;
        opt.textContent = mic.label;
        this.micSelect.appendChild(opt);
      }
      if (params.activeMicId) {
        this.micSelect.value = params.activeMicId;
      }
    }
  }

  destroy(): void {
    this.destroyed = true;
    if (this.idleTimer !== null) {
      window.clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    window.removeEventListener('pointermove', this.onActivity);
    window.removeEventListener('pointerdown', this.onActivity);
    window.removeEventListener('touchstart', this.onActivity);
    window.removeEventListener('keydown', this.onActivity);
    this.hudEl.remove();
  }

  private makeDrawerRow(labelText: string, control: HTMLElement): HTMLElement {
    const row = document.createElement('div');
    row.className = 'drawer-row';
    const label = document.createElement('label');
    label.textContent = labelText;
    row.append(label, control);
    return row;
  }

  private makeChip(
    text: string,
    active: boolean,
    onClick: () => void,
  ): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = active ? 'drawer-chip is-active' : 'drawer-chip';
    btn.textContent = text;
    btn.addEventListener('click', onClick);
    return btn;
  }
}
