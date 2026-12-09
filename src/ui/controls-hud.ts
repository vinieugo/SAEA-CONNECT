import { QUALITY_PRESETS } from '../config/presets';
import { isHorionSpecificLabel, type MediaDeviceOption } from '../media/devices';
import type {
  FitMode,
  MicPolicyMode,
  PortalMode,
  QualityPresetId,
  ReactionEmoji,
} from '../types/portal';
import { ICONS } from './icons';

export interface HudCallbacks {
  onToggleAudio: () => void;
  onWave: () => void;
  onReaction: (emoji: ReactionEmoji) => void;
  onGreeting: (text: string) => void;
  onToggleDraw: () => void;
  onTogglePttMode: (enabled: boolean) => void;
  onPttPress: () => void;
  onPttRelease: () => void;
  onTogglePrivacy: () => void;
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
  private readonly reactionsBarEl: HTMLElement;
  private readonly callbacks: HudCallbacks;

  private readonly audioBtn: HTMLButtonElement;
  private readonly audioIconWrap: HTMLSpanElement;
  private readonly audioCountdownEl: HTMLSpanElement;
  private readonly audioLabelEl: HTMLSpanElement;
  private readonly reactionToggleBtn: HTMLButtonElement;
  private readonly drawBtn: HTMLButtonElement;
  private readonly drawLabelEl: HTMLSpanElement;
  private readonly privacyBtn: HTMLButtonElement;
  private readonly privacyLabelEl: HTMLSpanElement;
  private readonly setupBtn: HTMLButtonElement;

  private readonly diagChipBtn: HTMLButtonElement;
  private readonly fullscreenChipBtn: HTMLButtonElement;

  private readonly cameraSelect: HTMLSelectElement;
  private readonly cameraStatusEl: HTMLElement;
  private readonly micSelect: HTMLSelectElement;
  private readonly qualityChips = new Map<QualityPresetId, HTMLButtonElement>();

  private readonly fitCoverBtn: HTMLButtonElement;
  private readonly fitContainBtn: HTMLButtonElement;
  private readonly pipBtn: HTMLButtonElement;
  private readonly cinemaBtn: HTMLButtonElement;
  private readonly pttChipBtn: HTMLButtonElement;
  private readonly pttHoldBtn: HTMLButtonElement;
  private readonly reactionBtns: HTMLButtonElement[] = [];

  private drawerOpen = false;
  private reactionsOpen = false;
  private pttMode = false;
  private micPolicy: MicPolicyMode = 'user';
  private audioLive = false;
  private idleTimer: number | null = null;
  private reactionCooldownTimer: number | null = null;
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
    initialPttMode?: boolean;
    callbacks: HudCallbacks;
  }) {
    this.root = params.root;
    this.callbacks = params.callbacks;
    this.pttMode = Boolean(params.initialPttMode);

    this.hudEl = document.createElement('div');
    this.hudEl.className = 'portal-hud';

    // Drawer de ajustes de hardware (C) — sem seletores confusos de modo
    this.drawerEl = document.createElement('div');
    this.drawerEl.className = 'portal-drawer';

    const drawerHeader = document.createElement('div');
    drawerHeader.className = 'drawer-header';
    const drawerTitle = document.createElement('span');
    drawerTitle.textContent = 'Ajustes do Portal';
    const closeDrawerBtn = document.createElement('button');
    closeDrawerBtn.type = 'button';
    closeDrawerBtn.className = 'drawer-icon-btn';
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

    const qualityChipGroup = document.createElement('div');
    qualityChipGroup.className = 'drawer-chip-group';

    const qualityShortLabel: Record<QualityPresetId, string> = {
      eco: 'Eco 480p',
      balanced: '720p · 30fps',
      hd: 'HD 1080p',
    };

    for (const preset of Object.values(QUALITY_PRESETS)) {
      const chip = this.makeChip(
        qualityShortLabel[preset.id],
        preset.id === params.initialQuality,
        () => {
          this.setQualityState(preset.id);
          this.callbacks.onSelectQuality(preset.id);
        },
      );
      this.qualityChips.set(preset.id, chip);
      qualityChipGroup.appendChild(chip);
    }

    const cameraRow = this.makeDrawerRow('Câmera', cameraWrap);
    cameraRow.appendChild(this.cameraStatusEl);

    this.drawerEl.append(
      drawerHeader,
      cameraRow,
      this.makeDrawerRow('Microfone', this.micSelect),
      this.makeDrawerRow('Qualidade', qualityChipGroup),
    );

    const actions = document.createElement('div');
    actions.className = 'drawer-actions';

    this.fitCoverBtn = this.makeChip('Preencher', params.initialFit === 'cover', () => {
      this.setFitState('cover');
      this.callbacks.onSelectFit('cover');
    });
    this.fitContainBtn = this.makeChip('Enquadrar', params.initialFit === 'contain', () => {
      this.setFitState('contain');
      this.callbacks.onSelectFit('contain');
    });
    this.pipBtn = this.makeChip('Prévia local', false, () => {
      this.callbacks.onTogglePip();
    });
    this.pttChipBtn = this.makeChip('Segure para falar', this.pttMode, () => {
      this.setPttMode(!this.pttMode);
      this.callbacks.onTogglePttMode(this.pttMode);
    });
    this.diagChipBtn = this.makeChip('Diagnóstico', false, () => {
      this.callbacks.onToggleDiagnostics();
    });
    this.fullscreenChipBtn = this.makeChip('Tela cheia', false, () => {
      this.callbacks.onToggleFullscreen();
    });
    this.cinemaBtn = this.makeChip('Ocultar topo', false, () => {
      this.callbacks.onToggleCinema();
    });
    const reconnectChip = this.makeChip('Reconectar', false, () => {
      this.callbacks.onManualReconnect();
    });

    actions.append(
      this.fitCoverBtn,
      this.fitContainBtn,
      this.pipBtn,
      this.pttChipBtn,
      this.diagChipBtn,
      this.fullscreenChipBtn,
      this.cinemaBtn,
      reconnectChip,
    );

    if (!params.kiosk) {
      const adminLink = document.createElement('a');
      adminLink.className = 'drawer-chip';
      adminLink.href = '/';
      adminLink.textContent = 'Painel Admin';
      actions.appendChild(adminLink);
    }

    const shortcuts = document.createElement('div');
    shortcuts.className = 'drawer-shortcuts';
    shortcuts.textContent =
      'Atalhos: M áudio · X privacidade · F tela cheia · D diagnóstico · C ajustes · P prévia · R reconectar';

    this.drawerEl.append(actions, shortcuts);

    // Popover limpo de reações e saudações rápidas (abre acima do dock)
    this.reactionsBarEl = document.createElement('div');
    this.reactionsBarEl.className = 'portal-reactions-bar';

    const emojiRow = document.createElement('div');
    emojiRow.className = 'portal-emojis-row';
    const reactionList: ReactionEmoji[] = ['👋', '❤️', '⭐', '😂'];
    for (const emoji of reactionList) {
      const rBtn = document.createElement('button');
      rBtn.type = 'button';
      rBtn.className = 'reaction-btn';
      rBtn.textContent = emoji;
      rBtn.title = `Enviar ${emoji}`;
      rBtn.addEventListener('click', () => {
        this.callbacks.onReaction(emoji);
        this.setReactionsOpen(false);
      });
      this.reactionBtns.push(rBtn);
      emojiRow.appendChild(rBtn);
    }

    const greetingsRow = document.createElement('div');
    greetingsRow.className = 'portal-greetings-row';
    const quickGreetings = ['Bom dia!', 'Bom intervalo!', 'Tudo bem aí?', 'Parabéns!'];
    for (const phrase of quickGreetings) {
      const gBtn = document.createElement('button');
      gBtn.type = 'button';
      gBtn.className = 'greeting-chip-btn';
      gBtn.textContent = phrase;
      gBtn.addEventListener('click', () => {
        this.callbacks.onGreeting(phrase);
        this.setReactionsOpen(false);
      });
      this.reactionBtns.push(gBtn);
      greetingsRow.appendChild(gBtn);
    }

    this.reactionsBarEl.append(emojiRow, greetingsRow);

    // Dock inferior minimalista com botões circulares (padrão institucional SAEA CONNECT)
    const bar = document.createElement('div');
    bar.className = 'portal-hud-bar portal-hud-bar--dock';

    this.audioBtn = document.createElement('button');
    this.audioBtn.type = 'button';
    this.audioBtn.className = 'hud-circle-btn';
    this.audioBtn.title = 'Ligar / mutar microfone (M)';
    this.audioIconWrap = document.createElement('span');
    this.audioIconWrap.className = 'hud-circle-icon';
    this.audioIconWrap.innerHTML = ICONS.micOff;
    this.audioCountdownEl = document.createElement('span');
    this.audioCountdownEl.className = 'hud-circle-badge';
    this.audioCountdownEl.hidden = true;
    this.audioBtn.append(this.audioIconWrap, this.audioCountdownEl);
    this.audioBtn.addEventListener('click', () => this.callbacks.onToggleAudio());

    this.reactionToggleBtn = document.createElement('button');
    this.reactionToggleBtn.type = 'button';
    this.reactionToggleBtn.className = 'hud-circle-btn';
    this.reactionToggleBtn.title = 'Enviar reação ou saudação para as outras escolas';
    this.reactionToggleBtn.innerHTML = `<span class="hud-circle-icon">${ICONS.smile}</span>`;
    this.reactionToggleBtn.addEventListener('click', () => {
      this.setReactionsOpen(!this.reactionsOpen);
    });

    this.drawBtn = document.createElement('button');
    this.drawBtn.type = 'button';
    this.drawBtn.className = 'hud-circle-btn';
    this.drawBtn.title = 'Desenhar na tela (B)';
    this.drawBtn.innerHTML = `<span class="hud-circle-icon">${ICONS.pen}</span>`;
    this.drawBtn.addEventListener('click', () => {
      this.setReactionsOpen(false);
      this.callbacks.onToggleDraw();
    });

    this.privacyBtn = document.createElement('button');
    this.privacyBtn.type = 'button';
    this.privacyBtn.className = 'hud-circle-btn';
    this.privacyBtn.title = 'Pausar câmera e áudio por privacidade (X)';
    this.privacyBtn.innerHTML = `<span class="hud-circle-icon">${ICONS.camera}</span>`;
    this.privacyBtn.addEventListener('click', () => this.callbacks.onTogglePrivacy());

    this.setupBtn = document.createElement('button');
    this.setupBtn.type = 'button';
    this.setupBtn.className = 'hud-circle-btn';
    this.setupBtn.title = 'Ajustes de câmera e qualidade (C)';
    this.setupBtn.innerHTML = `<span class="hud-circle-icon">${ICONS.sliders}</span>`;
    this.setupBtn.addEventListener('click', () => this.setDrawerOpen(!this.drawerOpen));

    const audioItem = this.wrapDockItem(this.audioBtn, 'Falar');
    this.audioLabelEl = audioItem.labelEl;
    const reactionItem = this.wrapDockItem(this.reactionToggleBtn, 'Reagir');
    const drawItem = this.wrapDockItem(this.drawBtn, 'Desenhar');
    this.drawLabelEl = drawItem.labelEl;
    const privacyItem = this.wrapDockItem(this.privacyBtn, 'Pausar');
    this.privacyLabelEl = privacyItem.labelEl;
    const setupItem = this.wrapDockItem(this.setupBtn, 'Ajustes');

    bar.append(
      audioItem.el,
      reactionItem.el,
      drawItem.el,
      privacyItem.el,
      setupItem.el,
    );

    // Botão touch "Segure para falar" (opcional)
    this.pttHoldBtn = document.createElement('button');
    this.pttHoldBtn.type = 'button';
    this.pttHoldBtn.className = this.pttMode
      ? 'portal-ptt-btn is-visible'
      : 'portal-ptt-btn';
    this.pttHoldBtn.innerHTML = `${ICONS.micOn}<span>Segure para falar</span>`;

    const releasePtt = () => {
      if (!this.pttHoldBtn.classList.contains('is-pressing')) {
        return;
      }
      this.pttHoldBtn.classList.remove('is-pressing');
      this.callbacks.onPttRelease();
    };
    this.pttHoldBtn.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      this.pttHoldBtn.classList.add('is-pressing');
      try {
        this.pttHoldBtn.setPointerCapture(event.pointerId);
      } catch {
        // Ignore
      }
      this.callbacks.onPttPress();
    });
    this.pttHoldBtn.addEventListener('pointerup', releasePtt);
    this.pttHoldBtn.addEventListener('pointercancel', releasePtt);
    this.pttHoldBtn.addEventListener('lostpointercapture', releasePtt);

    this.hudEl.append(this.drawerEl, this.reactionsBarEl, bar);
    this.root.append(this.pttHoldBtn, this.hudEl);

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
      if (!this.drawerOpen && !this.reactionsOpen) {
        this.root.classList.add('is-idle');
      }
    }, 5500);
  }

  startWaveCooldown(_seconds = 10): void {
    // Mantido por compatibilidade com PortalView
  }

  setReactionsOpen(open: boolean): void {
    this.reactionsOpen = open;
    this.reactionsBarEl.classList.toggle('is-open', open);
    this.reactionToggleBtn.classList.toggle('is-active', open);
    this.hudEl.classList.toggle('is-pinned', this.drawerOpen || open);
    if (open) {
      this.setDrawerOpen(false);
      this.wakeUp();
    }
  }

  setDrawerOpen(open: boolean): void {
    this.drawerOpen = open;
    this.drawerEl.classList.toggle('is-open', open);
    this.setupBtn.classList.toggle('is-active', open);
    this.hudEl.classList.toggle('is-pinned', open || this.reactionsOpen);
    if (open) {
      this.reactionsOpen = false;
      this.reactionsBarEl.classList.remove('is-open');
      this.reactionToggleBtn.classList.remove('is-active');
      this.wakeUp();
      this.callbacks.onDrawerOpen?.();
    }
  }

  setCameraStatus(label: string, isFallback: boolean, detail?: string | null): void {
    this.cameraStatusEl.classList.toggle('is-warning', isFallback);
    if (isFallback && detail) {
      this.cameraStatusEl.textContent = detail;
    } else if (isFallback) {
      this.cameraStatusEl.textContent = `${label} — toque no botão ao lado para tentar detectar`;
    } else {
      this.cameraStatusEl.textContent = `Ativa: ${label}`;
    }
  }

  toggleDrawer(): boolean {
    this.setDrawerOpen(!this.drawerOpen);
    return this.drawerOpen;
  }

  setAudioState(enabled: boolean, remainingSeconds?: number): void {
    this.audioLive = enabled;
    this.audioBtn.classList.toggle('is-audio-live', enabled);
    if (this.micPolicy === 'user') {
      this.audioIconWrap.innerHTML = enabled ? ICONS.micOn : ICONS.micOff;
      this.audioLabelEl.textContent = enabled ? 'No ar' : 'Falar';
    } else if (this.micPolicy === 'locked_open') {
      this.audioIconWrap.innerHTML = ICONS.micOn;
      this.audioLabelEl.textContent = enabled ? 'No ar · Fixo' : 'Liberar som';
    } else {
      this.audioIconWrap.innerHTML = ICONS.lock;
      this.audioLabelEl.textContent = 'Bloqueado';
    }
    if (enabled && remainingSeconds && remainingSeconds > 0 && this.micPolicy !== 'locked_open') {
      this.audioCountdownEl.textContent = `${remainingSeconds}s`;
      this.audioCountdownEl.hidden = false;
    } else {
      this.audioCountdownEl.textContent = '';
      this.audioCountdownEl.hidden = true;
    }
  }

  setMicPolicy(policy: MicPolicyMode): void {
    this.micPolicy = policy;
    this.audioBtn.classList.toggle('is-mic-locked-open', policy === 'locked_open');
    this.audioBtn.classList.toggle('is-mic-locked-closed', policy === 'locked_closed');

    if (policy === 'locked_open') {
      this.audioBtn.title = 'Microfone travado aberto pelo administrador';
      this.audioCountdownEl.textContent = '';
      this.audioCountdownEl.hidden = true;
      this.pttHoldBtn.classList.remove('is-visible');
      this.pttChipBtn.disabled = true;
    } else if (policy === 'locked_closed') {
      this.audioBtn.classList.remove('is-audio-live');
      this.audioBtn.title = 'Microfone bloqueado pelo administrador';
      this.audioCountdownEl.textContent = '';
      this.audioCountdownEl.hidden = true;
      this.pttHoldBtn.classList.remove('is-visible');
      this.pttChipBtn.disabled = true;
    } else {
      this.audioBtn.title = 'Ligar / mutar microfone (M)';
      this.pttHoldBtn.classList.toggle('is-visible', this.pttMode);
      this.pttChipBtn.disabled = false;
    }

    this.setAudioState(this.audioLive);
  }

  setDiagnosticsActive(active: boolean): void {
    this.diagChipBtn.classList.toggle('is-active', active);
  }

  setFullscreenState(isFullscreen: boolean): void {
    this.fullscreenChipBtn.classList.toggle('is-active', isFullscreen);
    this.fullscreenChipBtn.textContent = isFullscreen ? 'Sair tela cheia' : 'Tela cheia';
  }

  setPipState(visible: boolean): void {
    this.pipBtn.classList.toggle('is-active', visible);
  }

  setCinemaState(enabled: boolean): void {
    this.cinemaBtn.classList.toggle('is-active', enabled);
  }

  setPrivacyState(paused: boolean): void {
    this.privacyBtn.classList.toggle('is-privacy-paused', paused);
    this.privacyLabelEl.textContent = paused ? 'Pausado' : 'Pausar';
  }

  setDrawState(active: boolean): void {
    this.drawBtn.classList.toggle('is-draw-active', active);
    this.drawLabelEl.textContent = active ? 'Sair' : 'Desenhar';
  }

  setPttMode(enabled: boolean): void {
    this.pttMode = enabled;
    this.pttChipBtn.classList.toggle('is-active', enabled);
    this.pttHoldBtn.classList.toggle('is-visible', enabled && this.micPolicy === 'user');
  }

  startReactionCooldown(ms = 3000): void {
    if (this.reactionCooldownTimer !== null) {
      window.clearTimeout(this.reactionCooldownTimer);
    }
    for (const btn of this.reactionBtns) {
      btn.disabled = true;
    }
    this.reactionCooldownTimer = window.setTimeout(() => {
      this.reactionCooldownTimer = null;
      for (const btn of this.reactionBtns) {
        btn.disabled = false;
      }
    }, ms);
  }

  setFitState(fit: FitMode): void {
    this.fitCoverBtn.classList.toggle('is-active', fit === 'cover');
    this.fitContainBtn.classList.toggle('is-active', fit === 'contain');
  }

  private setQualityState(quality: QualityPresetId): void {
    for (const [id, chip] of this.qualityChips.entries()) {
      chip.classList.toggle('is-active', id === quality);
    }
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
      opt.textContent = 'Nenhuma câmera detectada';
      this.cameraSelect.appendChild(opt);
    } else {
      for (const cam of params.cameras) {
        const opt = document.createElement('option');
        opt.value = cam.deviceId;
        opt.textContent = isHorionSpecificLabel(cam.label)
          ? `${cam.label} (Horion)`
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
    if (this.reactionCooldownTimer !== null) {
      window.clearTimeout(this.reactionCooldownTimer);
      this.reactionCooldownTimer = null;
    }
    window.removeEventListener('pointermove', this.onActivity);
    window.removeEventListener('pointerdown', this.onActivity);
    window.removeEventListener('touchstart', this.onActivity);
    window.removeEventListener('keydown', this.onActivity);
    this.pttHoldBtn.remove();
    this.hudEl.remove();
  }

  private wrapDockItem(
    button: HTMLButtonElement,
    labelText: string,
  ): { el: HTMLElement; labelEl: HTMLSpanElement } {
    const item = document.createElement('div');
    item.className = 'hud-dock-item';
    const labelEl = document.createElement('span');
    labelEl.className = 'hud-dock-label';
    labelEl.textContent = labelText;
    item.append(button, labelEl);
    return { el: item, labelEl };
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
