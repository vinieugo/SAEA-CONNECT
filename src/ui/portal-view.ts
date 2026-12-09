import {
  fetchChannelDirectory,
  formatUnitLabel,
  resolveRoomName,
  type SchoolUnit,
} from '../config/channels';
import { DEFAULT_TRAFFIC_SETTINGS, getQualityPreset } from '../config/presets';
import {
  buildPortalUrl,
  clearSessionAccessKey,
  storeSessionAccessKey,
} from '../config/url-params';
import { LocalMediaManager } from '../media/local-media';
import { PresenceDetector } from '../media/presence-detector';
import { ReconnectBackoff } from '../resilience/backoff';
import { WakeLockManager } from '../resilience/wake-lock';
import { PortalWatchdog, type PeerPlaybackSample } from '../resilience/watchdog';
import {
  createPortalTransport,
  fetchServerConfig,
  resolveTransportKind,
} from '../transport/factory';
import { IncomingSignalRateLimiter } from '../transport/signal-sanitizer';
import type { PortalTransport } from '../transport/types';
import type {
  ConnectionStatus,
  DiagnosticsSnapshot,
  DrawSegment,
  FitMode,
  MicPolicyMode,
  PortalConfig,
  PortalMode,
  PortalSignal,
  QualityPresetId,
  ReactionEmoji,
  RemotePeerFeed,
  ServerPublicConfig,
} from '../types/portal';
import { ControlsHud } from './controls-hud';
import { DiagnosticsPanel } from './diagnostics-panel';
import { ICONS, renderBrandLockup } from './icons';
import { SharedCanvasOverlay, TileDrawOverlay } from './shared-canvas';
import { fetchUnitWeather } from './weather-badge';

interface TileEntry {
  tile: HTMLElement;
  video: HTMLVideoElement;
  audio: HTMLAudioElement;
  label: HTMLElement;
  labelText: HTMLElement;
  presenceBadge: HTMLElement;
  placeholderTitle: HTMLElement;
  reactionsLayer: HTMLElement;
  drawOverlay: TileDrawOverlay;
  videoTrackId: string;
  audioTrackId: string;
  ready: boolean;
  usesManagedAttachment: boolean;
  readyFallbackTimer: number | null;
}

const BURN_IN_OFFSETS = [
  'translate(0px, 0px)',
  'translate(4px, -3px)',
  'translate(-3px, -4px)',
  'translate(-4px, 3px)',
  'translate(3px, 4px)',
];

export class PortalView {
  private readonly host: HTMLElement;
  private readonly config: PortalConfig;
  private readonly wakeLock = new WakeLockManager();
  private readonly backoff = new ReconnectBackoff(1000, 30_000, 2);
  private readonly signalRateLimiter = new IncomingSignalRateLimiter();
  private readonly tiles = new Map<string, TileEntry>();

  private rootEl!: HTMLElement;
  private topbarEl!: HTMLElement;
  private topbarStatusTextEl!: HTMLElement;
  private topbarCountEl!: HTMLElement;
  private backAllBtn!: HTMLButtonElement;
  private stageEl!: HTMLElement;
  private gridEl!: HTMLElement;
  private emptySlotEl!: HTMLElement;
  private slotClockEl!: HTMLElement;
  private slotDateEl!: HTMLElement;
  private slotNoticeEl!: HTMLElement;
  private standbyEl!: HTMLElement;
  private standbyTitleEl!: HTMLElement;
  private standbySubEl!: HTMLElement;
  private standbyClockEl!: HTMLElement;
  private standbyRetryBtn!: HTMLButtonElement;
  private waveOverlayEl!: HTMLElement;
  private badgeEl!: HTMLElement;
  private badgeDotEl!: HTMLElement;
  private badgeWeatherEl!: HTMLElement;
  private badgeClockEl!: HTMLElement;
  private reactionsLayerEl!: HTMLElement;
  private statusPillEl!: HTMLElement;
  private progressWrapEl!: HTMLElement;
  private progressBarEl!: HTMLElement;
  private pipEl!: HTMLElement;
  private pipVideoEl!: HTMLVideoElement;
  private authOverlayEl!: HTMLElement;
  private authInputEl!: HTMLInputElement;
  private authErrorEl!: HTMLElement;
  private privacyOverlayEl!: HTMLElement;

  private hud!: ControlsHud;
  private diagnostics!: DiagnosticsPanel;
  private sharedCanvas: SharedCanvasOverlay | null = null;
  private localMedia!: LocalMediaManager;
  private presenceDetector: PresenceDetector | null = null;
  private watchdog!: PortalWatchdog;
  private serverConfig: ServerPublicConfig | null = null;
  private transport: PortalTransport | null = null;

  private roomName = '';
  private status: ConnectionStatus = 'initializing';
  private peers: RemotePeerFeed[] = [];
  private audioEnabled = false;
  private focusedAudioPeerId: string | null = null;
  private expandedPeerId: string | null = null;
  private expandedAutoReturnTimer: number | null = null;
  private pipVisible = false;
  private currentPipTrack: MediaStreamTrack | null = null;
  private cinemaMode = false;
  private reconnectCount = 0;
  private reconnectingSince: number | null = null;
  private isSleeping = false;
  private sleptAt: number | null = null;
  private isPrivacyPaused = false;
  private localPresent = true;
  private localActivity = 100;
  private readonly remotePresence = new Map<
    string,
    {
      present: boolean;
      activity: number;
      name: string;
      lastActiveAt: number;
      lastNoticeAt: number;
    }
  >();
  private readonly lastInteractionByUnit = new Map<string, number>();
  private currentOrderIds: string[] = [];
  private lastReorderAt = 0;
  private lastPeerCountForSync = 0;
  private lastPresenceSyncAt = 0;
  private lastWaveInviteAt = 0;
  private statusPillAction: (() => void) | null = null;
  private lastWaveSentAt = 0;
  private lastReactionSentAt = 0;
  private directoryUnits: SchoolUnit[] = [];
  private activeTimezone: string | undefined;
  private lastClockMinuteKey = '';
  private pttReleaseTimer: number | null = null;

  private spotlightIndex = 0;
  private carouselElapsedMs = 0;
  private telemetryTicks = 0;
  private burnInStep = 0;
  private autoMuteRemaining = 0;

  private telemetryTimer: number | null = null;
  private reconnectTimer: number | null = null;
  private countdownTimer: number | null = null;
  private autoMuteTimer: number | null = null;
  private noticeTimer: number | null = null;
  private waveOverlayTimer: number | null = null;
  private isConnecting = false;
  private pendingReconnect = false;
  private statusChangedAt = Date.now();
  private healthProbeInFlight = false;
  private micPolicy: MicPolicyMode = 'user';
  private pendingMicUnlockHandler: (() => void) | null = null;
  private pendingAudioPlaybackUnlock: (() => void) | null = null;
  private pttHeld = false;
  private audioOpSeq = 0;
  private micRecoveryTimer: number | null = null;
  private micRecoveryAttempts = 0;
  private destroyed = false;

  private readonly handleKeyDown = (event: KeyboardEvent) => {
    const target = event.target as HTMLElement | null;
    const isFormControl =
      target?.tagName === 'SELECT' ||
      target?.tagName === 'INPUT' ||
      target?.tagName === 'TEXTAREA';

    if (event.key === 'Escape') {
      this.hud.setDrawerOpen(false);
      this.diagnostics.setOpen(false);
      this.hud.setDiagnosticsActive(false);
      if (this.sharedCanvas?.isActive()) {
        this.sharedCanvas.setActive(false);
      }
      return;
    }

    if (isFormControl || event.ctrlKey || event.metaKey || event.altKey) {
      return;
    }

    const key = event.key.toLowerCase();
    if (key === 'm') {
      event.preventDefault();
      void this.toggleAudio();
    } else if (key === 'b') {
      event.preventDefault();
      this.sharedCanvas?.toggle();
    } else if (key === 'f') {
      event.preventDefault();
      void this.toggleFullscreen();
    } else if (key === 'd') {
      event.preventDefault();
      this.toggleDiagnostics();
    } else if (key === 'c') {
      event.preventDefault();
      this.hud.toggleDrawer();
    } else if (key === 'p') {
      event.preventDefault();
      this.togglePip();
    } else if (key === 'h') {
      event.preventDefault();
      this.toggleCinema();
    } else if (key === 'r') {
      event.preventDefault();
      void this.triggerManualReconnect();
    } else if (key === 'x') {
      event.preventDefault();
      void this.togglePrivacyPause();
    }
  };

  private readonly handleFullscreenChange = () => {
    this.hud?.setFullscreenState(Boolean(document.fullscreenElement));
  };

  private readonly handleBeforeUnload = () => {
    this.destroy();
  };

  private readonly handleVisibilityChange = () => {
    if (
      document.visibilityState === 'visible' &&
      !this.destroyed &&
      !this.isSleeping &&
      !this.authOverlayEl?.classList.contains('is-open') &&
      this.status !== 'connected' &&
      !this.isConnecting &&
      this.reconnectTimer === null
    ) {
      void this.triggerManualReconnect();
    }
  };

  constructor(host: HTMLElement, config: PortalConfig) {
    this.host = host;
    this.config = { ...config };
  }

  async mount(): Promise<void> {
    this.roomName = resolveRoomName(this.config);

    // Fase 5.1: armazena accessKey em sessionStorage e remove ?key= da URL visível
    if (this.config.accessKey) {
      storeSessionAccessKey(this.config.accessKey);
      this.syncUrlSilently();
    }

    this.buildDom();

    document.addEventListener('keydown', this.handleKeyDown);
    document.addEventListener('fullscreenchange', this.handleFullscreenChange);
    document.addEventListener('visibilitychange', this.handleVisibilityChange);
    window.addEventListener('beforeunload', this.handleBeforeUnload);

    void this.wakeLock.start();

    this.watchdog = new PortalWatchdog({
      onNetworkOffline: () => {
        if (this.isSleeping) {
          return;
        }
        this.clearReconnectTimers();
        this.setStatus('offline', 'Sem conexão de rede');
        this.showStatusPill('Sem conexão com a rede — aguardando retorno...', 'warn');
      },
      onNetworkOnline: () => {
        if (this.isSleeping) {
          return;
        }
        this.backoff.reset();
        this.hideStatusPill();
        void this.triggerManualReconnect();
      },
      onStallDetected: () => {
        if (this.isSleeping) {
          return;
        }
        this.showStatusPill('Fluxo de vídeo congelado — restabelecendo conexão...', 'warn');
        void this.triggerManualReconnect();
      },
    });
    this.watchdog.start();

    this.startTelemetryLoop();

    // Carrega catálogo opcional e configuração pública em paralelo
    let [serverCfg, directory] = await Promise.all([
      fetchServerConfig(),
      fetchChannelDirectory({
        deviceId: this.config.deviceId,
        deviceToken: this.config.deviceToken,
        accessKey: this.config.accessKey,
      }),
    ]);
    if (this.destroyed) {
      return;
    }

    if (serverCfg.fromFallback && this.config.deviceId && this.config.deviceToken) {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        await new Promise<void>((resolve) => window.setTimeout(resolve, 2000));
        if (this.destroyed) {
          return;
        }
        const retryCfg = await fetchServerConfig();
        if (!retryCfg.fromFallback) {
          serverCfg = retryCfg;
          break;
        }
      }
    }
    if (this.destroyed) {
      return;
    }

    this.serverConfig = serverCfg;
    this.directoryUnits = directory.units;

    if (!new URLSearchParams(window.location.search).has('name')) {
      this.config.unitName = formatUnitLabel(this.config.unit, directory.units);
    }
    if (this.config.peer) {
      this.config.peerName = formatUnitLabel(this.config.peer, directory.units);
    }
    if (
      !new URLSearchParams(window.location.search).has('quality') &&
      serverCfg.defaultQuality
    ) {
      this.config.quality = serverCfg.defaultQuality;
    }

    this.updateStandbyCopy();
    this.updateIdentityBadge();
    void this.refreshWeatherBadge();

    const resolvedKind = resolveTransportKind(this.config, serverCfg);
    if (
      resolvedKind !== 'local' &&
      serverCfg.requiresAccessKey &&
      !this.config.accessKey &&
      !(this.config.deviceId && this.config.deviceToken)
    ) {
      this.showAuthGate('Digite a chave de acesso da escola para conectar ao portal.');
      return;
    }

    await this.initializeMediaAndConnect();
  }

  private async initializeMediaAndConnect(): Promise<void> {
    if (this.destroyed || !this.serverConfig) {
      return;
    }

    const preset = getQualityPreset(this.config.quality);
    if (!this.localMedia) {
      this.localMedia = new LocalMediaManager({
        unit: this.config.unit,
        unitName: this.config.unitName,
        preset,
        cameraQuery: this.config.cameraQuery,
        demoCamera: this.config.demoCamera,
        callbacks: {
          onVideoTrackChange: (track) => {
            this.updatePipPreview(track);
            this.syncCameraStatusUi();
            this.presenceDetector?.setTrack(track, this.localMedia.getIsSimulatedCamera());
            if (!this.isSleeping && !this.isPrivacyPaused) {
              void this.transport?.publishVideoTrack(
                track,
                getQualityPreset(this.config.quality),
                { isSimulated: this.localMedia.getIsSimulatedCamera() },
              );
            }
          },
          onAudioTrackEnded: () => {
            this.handleLocalAudioEnded();
          },
          onDevicesChange: (devices) => {
            this.hud.updateDevices(devices);
          },
          onNotice: (msg) => {
            this.showStatusPill(msg, 'info', 4500);
          },
        },
      });
    }

    if (this.config.presenceAdaptive !== false && !this.presenceDetector) {
      this.presenceDetector = new PresenceDetector({
        onPresenceChange: (present, activity) => {
          this.handleLocalPresenceChange(present, activity);
        },
      });
    }

    const scheduleState = this.evaluateActiveHours();
    if (!scheduleState.active) {
      await this.enterSleepMode(scheduleState.nextStart);
      return;
    }

    this.setStatus('initializing', 'Inicializando câmera local...');
    const videoTrack = await this.localMedia.start();
    if (this.destroyed) {
      return;
    }

    this.updatePipPreview(videoTrack);
    this.syncCameraStatusUi();
    this.presenceDetector?.setTrack(videoTrack, this.localMedia.getIsSimulatedCamera());
    await this.connectTransport();
  }

  destroy(): void {
    if (this.destroyed) {
      return;
    }
    this.destroyed = true;
    this.pendingReconnect = false;
    this.pttHeld = false;
    this.audioOpSeq += 1;

    this.clearReconnectTimers();
    this.clearMicRecoveryTimer();
    this.stopAutoMuteTimer();
    this.clearPendingMicUnlock();
    this.clearPendingAudioPlaybackUnlock();

    if (this.telemetryTimer !== null) {
      window.clearInterval(this.telemetryTimer);
      this.telemetryTimer = null;
    }
    if (this.noticeTimer !== null) {
      window.clearTimeout(this.noticeTimer);
      this.noticeTimer = null;
    }
    if (this.waveOverlayTimer !== null) {
      window.clearTimeout(this.waveOverlayTimer);
      this.waveOverlayTimer = null;
    }
    if (this.pttReleaseTimer !== null) {
      window.clearTimeout(this.pttReleaseTimer);
      this.pttReleaseTimer = null;
    }
    if (this.expandedAutoReturnTimer !== null) {
      window.clearTimeout(this.expandedAutoReturnTimer);
      this.expandedAutoReturnTimer = null;
    }

    document.removeEventListener('keydown', this.handleKeyDown);
    document.removeEventListener('fullscreenchange', this.handleFullscreenChange);
    document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    window.removeEventListener('beforeunload', this.handleBeforeUnload);

    for (const [peerId, entry] of this.tiles.entries()) {
      this.cleanupTileEntry(peerId, entry);
    }
    this.tiles.clear();

    this.watchdog?.destroy();
    this.presenceDetector?.destroy();
    this.presenceDetector = null;
    void this.wakeLock.destroy();
    void this.transport?.disconnect();
    this.updatePipPreview(null);
    this.localMedia?.destroy();
    this.sharedCanvas?.destroy();
    this.sharedCanvas = null;
    this.hud?.destroy();
    this.diagnostics?.destroy();
  }

  private buildDom(): void {
    this.host.innerHTML = '';

    this.rootEl = document.createElement('main');
    this.rootEl.className = 'portal-root';

    // Barra superior institucional limpa (SAEA CONNECT + status Conectado)
    this.topbarEl = document.createElement('header');
    this.topbarEl.className = 'portal-topbar';

    const topbarBrand = document.createElement('div');
    topbarBrand.className = 'portal-topbar-brand';
    topbarBrand.innerHTML = renderBrandLockup({ variant: 'topbar' });

    this.backAllBtn = document.createElement('button');
    this.backAllBtn.type = 'button';
    this.backAllBtn.className = 'portal-back-all-btn';
    this.backAllBtn.hidden = true;
    this.backAllBtn.textContent = '← Ver todas as unidades';
    this.backAllBtn.addEventListener('click', () => {
      this.clearExpandedPeer();
    });

    const topbarRight = document.createElement('div');
    topbarRight.className = 'portal-topbar-right';
    this.topbarCountEl = document.createElement('span');
    this.topbarCountEl.className = 'portal-topbar-count';
    this.badgeDotEl = document.createElement('span');
    this.badgeDotEl.className = 'portal-live-dot';
    this.badgeDotEl.dataset.state = 'waiting';
    this.topbarStatusTextEl = document.createElement('span');
    this.topbarStatusTextEl.className = 'portal-topbar-status';
    this.topbarStatusTextEl.textContent = 'Conectando';
    this.badgeWeatherEl = document.createElement('span');
    this.badgeWeatherEl.className = 'portal-badge-weather';
    this.badgeClockEl = document.createElement('span');
    this.badgeClockEl.className = 'portal-badge-clock';

    // Badge wrapper preservado para anti-burn-in e compatibilidade
    this.badgeEl = document.createElement('div');
    this.badgeEl.className = 'portal-identity-badge';
    this.badgeEl.append(
      this.badgeDotEl,
      this.topbarStatusTextEl,
      this.topbarCountEl,
      this.badgeWeatherEl,
      this.badgeClockEl,
    );
    topbarRight.appendChild(this.badgeEl);

    this.topbarEl.append(topbarBrand, topbarRight);

    this.stageEl = document.createElement('section');
    this.stageEl.className = 'portal-stage';
    this.stageEl.dataset.fit = this.config.fitMode;

    this.gridEl = document.createElement('div');
    this.gridEl.className = 'portal-grid';
    this.gridEl.dataset.count = '0';

    // Slot institucional com Mural do Dia (mantém grade 2x2 simétrica com 3 ou 5 telas)
    this.emptySlotEl = document.createElement('div');
    this.emptySlotEl.className = 'portal-slot-empty';
    this.emptySlotEl.hidden = true;

    const slotWatermark = document.createElement('div');
    slotWatermark.className = 'portal-slot-watermark';
    slotWatermark.innerHTML = ICONS.slotWatermark;

    const slotContent = document.createElement('div');
    slotContent.className = 'portal-slot-content';

    this.slotClockEl = document.createElement('div');
    this.slotClockEl.className = 'portal-slot-clock';

    this.slotDateEl = document.createElement('div');
    this.slotDateEl.className = 'portal-slot-date';

    this.slotNoticeEl = document.createElement('div');
    this.slotNoticeEl.className = 'portal-slot-notice';
    const configuredNotice = this.config.traffic?.dailyNotice?.trim();
    this.slotNoticeEl.textContent = configuredNotice || 'Aguardando próxima unidade...';
    this.slotNoticeEl.classList.toggle('has-notice', Boolean(configuredNotice));

    const slotBrand = document.createElement('div');
    slotBrand.className = 'portal-slot-brand';
    slotBrand.innerHTML =
      '<span class="saea-wordmark-saea">SAEA</span> <span class="saea-wordmark-connect">Connect</span>';

    slotContent.append(this.slotClockEl, this.slotDateEl, this.slotNoticeEl, slotBrand);
    this.emptySlotEl.append(slotWatermark, slotContent);
    this.gridEl.appendChild(this.emptySlotEl);

    // Tela Standby minimalista (estilo portal visual contínuo)
    this.standbyEl = document.createElement('div');
    this.standbyEl.className = 'portal-standby';

    const emblem = document.createElement('div');
    emblem.className = 'portal-standby-emblem';
    emblem.innerHTML = ICONS.saeaMark;

    const standbyBrand = document.createElement('div');
    standbyBrand.className = 'portal-standby-brand';
    standbyBrand.innerHTML =
      '<span class="saea-wordmark"><span class="saea-wordmark-saea">SAEA</span><span class="saea-wordmark-connect">Connect</span></span>';

    const eyebrow = document.createElement('div');
    eyebrow.className = 'portal-standby-eyebrow';
    eyebrow.textContent = 'Portal Escolar Vivo · Câmera ao vivo sem gravação';

    this.standbyTitleEl = document.createElement('h1');
    this.standbyTitleEl.className = 'portal-standby-title';

    this.standbySubEl = document.createElement('p');
    this.standbySubEl.className = 'portal-standby-subtitle';

    this.standbyClockEl = document.createElement('div');
    this.standbyClockEl.className = 'portal-standby-clock';

    this.standbyRetryBtn = document.createElement('button');
    this.standbyRetryBtn.type = 'button';
    this.standbyRetryBtn.className = 'portal-standby-retry';
    this.standbyRetryBtn.hidden = true;
    this.standbyRetryBtn.innerHTML = `${ICONS.camera}<span>Tentar detectar câmera</span>`;
    this.standbyRetryBtn.addEventListener('click', () => {
      void this.handleRetryCamera();
    });

    this.standbyEl.append(
      emblem,
      standbyBrand,
      eyebrow,
      this.standbyTitleEl,
      this.standbySubEl,
      this.standbyClockEl,
      this.standbyRetryBtn,
    );

    // Pulso visual nas bordas ao receber um aceno ("Wave")
    this.waveOverlayEl = document.createElement('div');
    this.waveOverlayEl.className = 'portal-wave-overlay';

    // Barra de progresso discreta do rodízio
    this.progressWrapEl = document.createElement('div');
    this.progressWrapEl.className = 'portal-carousel-progress';
    this.progressBarEl = document.createElement('div');
    this.progressBarEl.className = 'portal-carousel-progress-bar';
    this.progressWrapEl.appendChild(this.progressBarEl);

    // Camada de reações local (eco discreto para quem enviou)
    this.reactionsLayerEl = document.createElement('div');
    this.reactionsLayerEl.className = 'portal-reactions-layer';

    // Pílula de status / reconexão
    this.statusPillEl = document.createElement('div');
    this.statusPillEl.className = 'portal-status-pill';

    // Mini prévia local (PiP) opcional
    this.pipEl = document.createElement('div');
    this.pipEl.className = this.config.mirrorSelf
      ? 'portal-pip is-mirrored'
      : 'portal-pip';
    this.pipVideoEl = document.createElement('video');
    this.pipVideoEl.autoplay = true;
    this.pipVideoEl.playsInline = true;
    this.pipVideoEl.muted = true;
    const pipTag = document.createElement('span');
    pipTag.className = 'portal-pip-tag';
    pipTag.textContent = 'Câmera local';
    this.pipEl.append(this.pipVideoEl, pipTag);

    // Overlay de privacidade (LGPD — pausa rápida pelo professor)
    this.privacyOverlayEl = document.createElement('div');
    this.privacyOverlayEl.className = 'portal-privacy-overlay';
    const privCard = document.createElement('div');
    privCard.className = 'portal-modal-card';
    privCard.innerHTML = `<div class="portal-modal-icon">${ICONS.shield}</div><h2>Portal pausado por privacidade</h2><p>Câmera e microfone locais estão pausados. Nenhuma imagem está sendo enviada.</p>`;
    const resumeBtn = document.createElement('button');
    resumeBtn.type = 'button';
    resumeBtn.className = 'btn btn-primary';
    resumeBtn.textContent = 'Retomar transmissão (X)';
    resumeBtn.addEventListener('click', () => {
      void this.togglePrivacyPause();
    });
    privCard.appendChild(resumeBtn);
    this.privacyOverlayEl.appendChild(privCard);

    // Gate de chave de acesso (quando PORTAL_ACCESS_KEY está ativa no servidor)
    this.authOverlayEl = document.createElement('div');
    this.authOverlayEl.className = 'portal-auth-overlay';
    const authForm = document.createElement('form');
    authForm.className = 'portal-modal-card';
    authForm.innerHTML = `<div class="portal-modal-icon">${ICONS.lock}</div><h2>Acesso protegido do Portal</h2><p>Informe a chave de acesso exclusiva desta unidade (ou a chave mestra) para conectar com segurança.</p>`;
    this.authInputEl = document.createElement('input');
    this.authInputEl.type = 'password';
    this.authInputEl.className = 'portal-auth-input';
    this.authInputEl.placeholder = 'Chave de acesso da escola';
    this.authInputEl.autocomplete = 'off';
    this.authErrorEl = document.createElement('div');
    this.authErrorEl.className = 'portal-auth-error';
    const authSubmitBtn = document.createElement('button');
    authSubmitBtn.type = 'submit';
    authSubmitBtn.className = 'btn btn-primary';
    authSubmitBtn.textContent = 'Desbloquear e conectar';
    authForm.append(this.authInputEl, this.authErrorEl, authSubmitBtn);
    authForm.addEventListener('submit', (event) => {
      event.preventDefault();
      void this.handleAuthSubmit();
    });
    this.authOverlayEl.appendChild(authForm);

    this.stageEl.append(this.gridEl, this.standbyEl, this.progressWrapEl);

    this.sharedCanvas = new SharedCanvasOverlay({
      host: this.stageEl,
      onSendSegments: (segments) => {
        if (this.isSleeping || this.isPrivacyPaused) {
          return;
        }
        void this.transport?.sendSignal?.({
          type: 'draw',
          segments,
          fromUnit: this.config.unit,
          fromName: this.config.unitName,
          sentAt: Date.now(),
        });
      },
      onActiveChange: (active) => {
        this.hud?.setDrawState(active);
      },
    });
    this.rootEl.append(
      this.topbarEl,
      this.stageEl,
      this.backAllBtn,
      this.waveOverlayEl,
      this.reactionsLayerEl,
      this.privacyOverlayEl,
      this.authOverlayEl,
      this.statusPillEl,
      this.pipEl,
    );

    this.diagnostics = new DiagnosticsPanel(this.rootEl, () => {
      this.hud.setDiagnosticsActive(false);
    });

    this.hud = new ControlsHud({
      root: this.rootEl,
      kiosk: this.config.kiosk,
      initialQuality: this.config.quality,
      initialMode: this.config.mode,
      initialRotateSeconds: this.config.rotateSeconds,
      initialFit: this.config.fitMode,
      initialPttMode: Boolean(this.config.pushToTalk),
      callbacks: {
        onToggleAudio: () => {
          void this.toggleAudio();
        },
        onWave: () => {
          void this.handleSendWave();
        },
        onReaction: (emoji) => {
          void this.handleSendReaction(emoji);
        },
        onGreeting: (text) => {
          void this.handleSendGreeting(text);
        },
        onToggleDraw: () => {
          this.sharedCanvas?.toggle();
        },
        onTogglePttMode: (enabled) => {
          this.config.pushToTalk = enabled;
          if (enabled && this.audioEnabled) {
            this.disablePortalAudio();
          }
          this.syncUrlSilently();
        },
        onPttPress: () => {
          void this.handlePttPress();
        },
        onPttRelease: () => {
          this.handlePttRelease();
        },
        onTogglePrivacy: () => {
          void this.togglePrivacyPause();
        },
        onToggleFullscreen: () => {
          void this.toggleFullscreen();
        },
        onToggleDiagnostics: () => {
          this.toggleDiagnostics();
        },
        onTogglePip: () => {
          this.togglePip();
        },
        onToggleCinema: () => {
          this.toggleCinema();
        },
        onManualReconnect: () => {
          void this.triggerManualReconnect();
        },
        onRetryCamera: () => {
          void this.handleRetryCamera();
        },
        onDrawerOpen: () => {
          void this.localMedia?.refreshDevices();
        },
        onSelectCamera: (deviceId) => {
          void this.handleCameraSwitch(deviceId);
        },
        onSelectMic: (deviceId) => {
          void this.handleMicSwitch(deviceId);
        },
        onSelectQuality: (quality) => {
          void this.handleQualityChange(quality);
        },
        onSelectMode: (mode, rotateSeconds) => {
          this.handleModeChange(mode, rotateSeconds);
        },
        onSelectFit: (fit) => {
          this.handleFitChange(fit);
        },
      },
    });

    this.host.appendChild(this.rootEl);
    this.micPolicy = this.config.traffic?.micPolicy ?? 'user';
    this.hud.setMicPolicy(this.micPolicy);
    this.updateStandbyCopy();
    this.updateIdentityBadge();
    this.updateClockDisplay();
  }

  private async connectTransport(): Promise<void> {
    if (this.destroyed || !this.serverConfig || this.isSleeping) {
      return;
    }
    if (this.isConnecting) {
      this.pendingReconnect = true;
      return;
    }

    this.clearReconnectTimers();

    if (!navigator.onLine) {
      this.setStatus('offline', 'Sem conexão de rede');
      this.showStatusPill('Sem conexão com a rede — aguardando retorno...', 'warn');
      return;
    }

    const videoTrack = this.localMedia.getVideoTrack();
    if (!videoTrack) {
      return;
    }

    this.isConnecting = true;
    try {
      const isPairedScreen = Boolean(this.config.deviceId && this.config.deviceToken);
      if (
        this.serverConfig.fromFallback &&
        (isPairedScreen || this.config.transport !== 'local')
      ) {
        const freshCfg = await fetchServerConfig();
        if (this.destroyed || this.isSleeping) {
          return;
        }
        if (!freshCfg.fromFallback) {
          this.serverConfig = freshCfg;
        } else if (isPairedScreen) {
          this.scheduleReconnect('Aguardando configuração do servidor (/api/config)...');
          return;
        }
      }

      if (this.transport) {
        for (const [peerId, entry] of this.tiles.entries()) {
          this.transport.detachPeerMedia?.(peerId, entry.video, entry.audio);
          entry.videoTrackId = '';
          entry.audioTrackId = '';
        }
        try {
          await this.transport.disconnect();
        } catch {
          // Ignore
        }
        this.transport = null;
      }

      const transport = await createPortalTransport(this.config, this.serverConfig, {
        onStatusChange: (nextStatus, detail) => {
          if (this.destroyed || this.isSleeping) {
            return;
          }
          this.setStatus(nextStatus, detail);
          if (nextStatus === 'connected') {
            this.backoff.reset();
            this.reconnectingSince = null;
            this.hideStatusPill();
            this.gridEl.classList.remove('is-reconnecting');
            this.updateStandbyVisibility();
          } else if (nextStatus === 'reconnecting') {
            if (this.reconnectingSince === null) {
              this.reconnectingSince = Date.now();
            }
            this.gridEl.classList.add('is-reconnecting');
            this.showStatusPill(detail || 'Reconectando ao portal...', 'warn');
          } else if (nextStatus === 'error') {
            this.showStatusPill(detail || 'Falha na conexão do portal', 'error');
          }
        },
        onPeersChange: (nextPeers) => {
          if (this.destroyed || this.isSleeping) {
            return;
          }
          this.peers = nextPeers;
          this.renderPeers();
        },
        onError: (msg) => {
          if (!this.destroyed && !this.isSleeping) {
            this.scheduleReconnect(msg);
          }
        },
        onSignal: (signal) => {
          if (!this.destroyed && !this.isSleeping) {
            this.handleIncomingSignal(signal);
          }
        },
      });

      if (this.destroyed || this.isSleeping) {
        await transport.disconnect();
        return;
      }

      this.transport = transport;
      this.setStatus('connecting', 'Conectando ao portal...');

      try {
        await transport.connect({
          config: this.config,
          roomName: this.roomName,
          videoTrack,
          audioTrack: this.audioEnabled ? this.localMedia.getAudioTrack() : null,
          preset: getQualityPreset(this.config.quality),
          isSimulatedCamera: this.localMedia.getIsSimulatedCamera(),
        });
        if (this.isPrivacyPaused) {
          await transport.setPrivacyPaused?.(true);
        }
        if (this.audioEnabled && !this.isPrivacyPaused) {
          const liveMic = this.localMedia.getAudioTrack();
          if (liveMic) {
            await transport.setAudioTrack(liveMic);
          } else {
            await this.enablePortalAudio({
              ignoreAutoMute: this.micPolicy === 'locked_open',
              silentError: true,
            });
          }
        }
        void this.enforceMicPolicy(false);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Erro ao conectar ao portal.';
        const isPairedScreen = Boolean(this.config.deviceId && this.config.deviceToken);
        if (
          !isPairedScreen &&
          (msg.toLowerCase().includes('chave de acesso') ||
            msg.toLowerCase().includes('unauthorized'))
        ) {
          this.config.accessKey = undefined;
          clearSessionAccessKey();
          this.showAuthGate('Chave de acesso inválida ou ausente. Digite a chave correta da escola.');
          return;
        }
        this.scheduleReconnect(msg);
      }
    } finally {
      this.isConnecting = false;
      if (this.pendingReconnect && !this.destroyed && !this.isSleeping) {
        this.pendingReconnect = false;
        void this.connectTransport();
      }
    }
  }

  private scheduleReconnect(reason?: string): void {
    if (this.destroyed || this.isSleeping || this.reconnectTimer !== null) {
      return;
    }
    if (!navigator.onLine) {
      this.setStatus('offline', 'Sem conexão de rede');
      return;
    }

    this.reconnectCount += 1;
    if (this.reconnectingSince === null) {
      this.reconnectingSince = Date.now();
    }
    const delayMs = this.backoff.nextDelayMs();
    let remainingSec = Math.max(1, Math.ceil(delayMs / 1000));

    this.setStatus('reconnecting', reason || 'Reconectando...');
    this.gridEl.classList.add('is-reconnecting');

    const updateCountdown = () => {
      const prefix = reason ? `${reason} · ` : '';
      this.showStatusPill(`${prefix}Reconectando em ${remainingSec}s...`, 'warn');
    };
    updateCountdown();

    this.countdownTimer = window.setInterval(() => {
      remainingSec = Math.max(1, remainingSec - 1);
      updateCountdown();
    }, 1000);

    this.reconnectTimer = window.setTimeout(() => {
      this.clearReconnectTimers();
      void this.connectTransport();
    }, delayMs);
  }

  private clearReconnectTimers(): void {
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.countdownTimer !== null) {
      window.clearInterval(this.countdownTimer);
      this.countdownTimer = null;
    }
  }

  private async triggerManualReconnect(): Promise<void> {
    if (this.isSleeping) {
      return;
    }
    this.clearReconnectTimers();
    this.backoff.reset();
    this.reconnectCount += 1;
    this.watchdog.resetStall();
    await this.connectTransport();
  }

  private renderPeers(): void {
    const activeIds = new Set(this.peers.map((p) => p.id));

    // Durante reconexão breve (<8s), preserva último frame visível em vez de limpar imediatamente
    const preserveFrameBriefly =
      this.peers.length === 0 &&
      this.status === 'reconnecting' &&
      this.reconnectingSince !== null &&
      Date.now() - this.reconnectingSince < 8000 &&
      this.tiles.size > 0;

    if (!preserveFrameBriefly) {
      for (const [peerId, entry] of this.tiles.entries()) {
        if (!activeIds.has(peerId)) {
          this.cleanupTileEntry(peerId, entry);
          this.tiles.delete(peerId);
        }
      }
    }

    if (this.focusedAudioPeerId && !activeIds.has(this.focusedAudioPeerId)) {
      this.focusedAudioPeerId = null;
    }
    if (this.expandedPeerId && !activeIds.has(this.expandedPeerId)) {
      this.clearExpandedPeer();
    }

    for (const peer of this.peers) {
      let entry = this.tiles.get(peer.id);
      if (!entry) {
        const tile = document.createElement('div');
        tile.className = 'portal-tile';

        const video = document.createElement('video');
        video.className = 'portal-video';
        video.autoplay = true;
        video.playsInline = true;
        video.muted = true;

        const audio = document.createElement('audio');
        audio.autoplay = true;
        audio.muted = true;

        const placeholder = document.createElement('div');
        placeholder.className = 'portal-tile-placeholder';
        const placeholderRing = document.createElement('div');
        placeholderRing.className = 'portal-tile-placeholder-dot';
        const placeholderTitle = document.createElement('strong');
        const placeholderSub = document.createElement('span');
        placeholderSub.textContent = 'Conectada · Câmera indisponível';
        placeholder.append(placeholderRing, placeholderTitle, placeholderSub);

        const reactionsLayer = document.createElement('div');
        reactionsLayer.className = 'portal-tile-reactions';

        const presenceBadge = document.createElement('span');
        presenceBadge.className = 'portal-tile-presence';
        presenceBadge.textContent = 'Pessoas na tela';

        const label = document.createElement('span');
        label.className = 'portal-tile-label';
        const liveDot = document.createElement('span');
        liveDot.className = 'portal-tile-live-dot';
        const audioDot = document.createElement('span');
        audioDot.className = 'portal-tile-audio-dot';
        const labelText = document.createElement('span');
        label.append(liveDot, labelText, audioDot);

        tile.append(video, audio, placeholder, reactionsLayer, presenceBadge, label);
        tile.classList.add('is-entering');
        window.setTimeout(() => {
          tile.classList.remove('is-entering');
        }, 420);
        tile.addEventListener('click', (event) => {
          this.spawnTileRipple(tile, event);
          this.handleTileTap(peer.id);
        });
        this.gridEl.insertBefore(tile, this.emptySlotEl);

        const drawOverlay = new TileDrawOverlay(tile);

        entry = {
          tile,
          video,
          audio,
          label,
          labelText,
          presenceBadge,
          placeholderTitle,
          reactionsLayer,
          drawOverlay,
          videoTrackId: '',
          audioTrackId: '',
          ready: false,
          usesManagedAttachment: false,
          readyFallbackTimer: null,
        };
        this.tiles.set(peer.id, entry);
      }

      entry.labelText.textContent = peer.name.toUpperCase();
      entry.placeholderTitle.textContent = peer.name;
      entry.tile.classList.toggle('is-camera-offline', !peer.hasVideo);
      entry.tile.classList.toggle('is-speaking', Boolean(peer.isSpeaking));
      entry.tile.classList.toggle('is-expanded', this.expandedPeerId === peer.id);
      const peerUnitKey = peer.id.split('#')[0].toLowerCase();
      const remotePres = this.remotePresence.get(peerUnitKey);
      const isRemotePresent = Boolean(remotePres?.present);
      entry.tile.classList.toggle('is-remote-present', isRemotePresent);
      if (peer.isSpeaking) {
        entry.presenceBadge.textContent = 'Falando agora';
      } else if (isRemotePresent) {
        entry.presenceBadge.textContent =
          (remotePres?.activity ?? 0) >= 55 ? 'Movimento na tela' : 'Pessoas na tela';
      } else {
        entry.presenceBadge.textContent = 'Pessoas na tela';
      }
      entry.tile.classList.toggle(
        'has-remote-audio',
        Boolean(peer.hasAudio && !peer.audioMuted),
      );
      entry.tile.classList.toggle(
        'is-audio-focus',
        this.config.mode === 'grid' &&
          this.peers.length > 1 &&
          this.focusedAudioPeerId === peer.id,
      );

      const nextVideoId = peer.videoTrack?.id ?? 'none';
      const nextAudioId = peer.audioTrack?.id ?? 'none';
      const videoChanged = entry.videoTrackId !== nextVideoId;
      const audioChanged = entry.audioTrackId !== nextAudioId;

      if (videoChanged || audioChanged) {
        entry.videoTrackId = nextVideoId;
        entry.audioTrackId = nextAudioId;

        const attached =
          this.transport?.attachPeerMedia?.(peer.id, entry.video, entry.audio) ?? false;
        entry.usesManagedAttachment = attached;

        if (attached) {
          entry.video.muted = true;
          if (videoChanged) {
            void entry.video.play().catch(() => {});
          }
        } else {
          entry.audio.srcObject = null;
          entry.audio.muted = true;
          if (videoChanged || !entry.video.srcObject) {
            entry.video.srcObject = peer.stream;
            void entry.video.play().catch(() => {});
          }
        }

        if (videoChanged) {
          this.resetTileReadyGate(entry, Boolean(peer.hasVideo));
        }
      }

      if (!peer.hasVideo && !entry.ready) {
        entry.ready = true;
        entry.tile.classList.add('is-ready');
      }
    }

    this.updateTileAudioState();

    const count = Math.min(Math.max(this.peers.length, preserveFrameBriefly ? this.tiles.size : 0), 12);
    this.gridEl.dataset.count = String(count);

    const showEmptySlot =
      !this.expandedPeerId &&
      (count === 3 || count === 5 || count === 8 || count === 11);
    this.emptySlotEl.hidden = !showEmptySlot;
    this.gridEl.classList.toggle('has-expanded', Boolean(this.expandedPeerId));
    if (this.expandedPeerId) {
      this.gridEl.style.setProperty(
        '--expanded-rail-rows',
        String(Math.max(1, this.tiles.size - 1)),
      );
    } else {
      this.gridEl.style.removeProperty('--expanded-rail-rows');
    }
    this.backAllBtn.hidden = !this.expandedPeerId;

    const isCarousel =
      this.config.mode === 'grid' &&
      this.config.rotateSeconds > 0 &&
      this.peers.length > 1;

    this.gridEl.classList.toggle('is-carousel', isCarousel);
    this.progressWrapEl.classList.toggle('is-visible', isCarousel);

    if (isCarousel) {
      if (this.spotlightIndex >= this.peers.length) {
        this.spotlightIndex = 0;
      }
      this.applyCarouselSpotlight();
    } else {
      this.applyActivityTileOrdering();
      this.refreshAllTileQualities();
      this.progressBarEl.style.width = '0%';
    }

    if (
      this.peers.length > this.lastPeerCountForSync &&
      !this.isSleeping &&
      !this.isPrivacyPaused
    ) {
      const now = Date.now();
      if (now - this.lastPresenceSyncAt > 3000) {
        this.lastPresenceSyncAt = now;
        void this.transport?.sendSignal?.({
          type: 'presence',
          fromUnit: this.config.unit,
          fromName: this.config.unitName,
          present: this.localPresent,
          activity: this.localActivity,
          sentAt: now,
        });
      }
    }
    this.lastPeerCountForSync = this.peers.length;

    this.updateStandbyVisibility();
    this.updateStandbyCopy();
    this.updateIdentityBadge();
    void this.refreshWeatherBadge();
  }

  private resetTileReadyGate(entry: TileEntry, hasStream: boolean): void {
    if (entry.readyFallbackTimer !== null) {
      window.clearTimeout(entry.readyFallbackTimer);
      entry.readyFallbackTimer = null;
    }
    entry.ready = false;
    entry.tile.classList.remove('is-ready');

    if (!hasStream) {
      return;
    }

    const markReady = () => {
      if (this.destroyed || entry.ready) {
        return;
      }
      entry.ready = true;
      entry.tile.classList.add('is-ready');
      if (entry.readyFallbackTimer !== null) {
        window.clearTimeout(entry.readyFallbackTimer);
        entry.readyFallbackTimer = null;
      }
      this.updateStandbyVisibility();
    };

    if (entry.video.readyState >= 2 && entry.video.videoWidth > 0) {
      markReady();
      return;
    }

    const onFrameReady = () => {
      if (entry.video.readyState >= 2 && entry.video.videoWidth > 0) {
        entry.video.removeEventListener('loadeddata', onFrameReady);
        entry.video.removeEventListener('playing', onFrameReady);
        markReady();
      }
    };

    entry.video.addEventListener('loadeddata', onFrameReady);
    entry.video.addEventListener('playing', onFrameReady);
    entry.readyFallbackTimer = window.setTimeout(() => {
      entry.video.removeEventListener('loadeddata', onFrameReady);
      entry.video.removeEventListener('playing', onFrameReady);
      markReady();
    }, 2500);
  }

  private updateStandbyVisibility(): void {
    if (this.isSleeping) {
      this.standbyEl.classList.remove('is-hidden');
      return;
    }

    const longReconnectOutage =
      this.status === 'reconnecting' &&
      this.peers.length === 0 &&
      this.reconnectingSince !== null &&
      Date.now() - this.reconnectingSince >= 8000;

    if (longReconnectOutage) {
      this.standbyEl.classList.remove('is-hidden');
      return;
    }

    let hasReadyTile = false;
    for (const entry of this.tiles.values()) {
      if (entry.ready) {
        hasReadyTile = true;
        break;
      }
    }
    this.standbyEl.classList.toggle('is-hidden', hasReadyTile);
  }

  private cleanupTileEntry(peerId: string, entry: TileEntry): void {
    if (entry.readyFallbackTimer !== null) {
      window.clearTimeout(entry.readyFallbackTimer);
      entry.readyFallbackTimer = null;
    }
    this.transport?.detachPeerMedia?.(peerId, entry.video, entry.audio);
    entry.drawOverlay.destroy();
    entry.video.srcObject = null;
    entry.audio.srcObject = null;
    entry.tile.remove();
  }

  private shouldHearPeer(peerId: string): boolean {
    if (this.isSleeping || this.isPrivacyPaused) {
      return false;
    }
    if (
      this.config.mode === 'grid' &&
      this.peers.length > 1 &&
      this.focusedAudioPeerId
    ) {
      return peerId === this.focusedAudioPeerId;
    }
    return true;
  }

  private updateTileAudioState(): void {
    for (const [peerId, entry] of this.tiles.entries()) {
      const peer = this.peers.find((p) => p.id === peerId);
      const hasUnmutedRemoteAudio = Boolean(peer?.hasAudio && !peer.audioMuted);
      const shouldPlayAudio = this.shouldHearPeer(peerId) && hasUnmutedRemoteAudio;

      if (entry.usesManagedAttachment) {
        entry.video.muted = true;
        entry.audio.muted = !shouldPlayAudio;
        if (shouldPlayAudio) {
          void entry.audio.play().catch((err: unknown) => {
            if (err instanceof DOMException && err.name === 'NotAllowedError') {
              this.requestAudioPlaybackUnlock();
            }
          });
        }
      } else {
        entry.audio.muted = true;
        entry.video.muted = !shouldPlayAudio;
        if (shouldPlayAudio) {
          void entry.video.play().catch((err: unknown) => {
            if (err instanceof DOMException && err.name === 'NotAllowedError') {
              entry.video.muted = true;
              void entry.video.play().catch(() => {});
              this.requestAudioPlaybackUnlock();
            }
          });
        }
      }
    }
  }

  private requestAudioPlaybackUnlock(): void {
    if (this.destroyed || this.pendingAudioPlaybackUnlock) {
      return;
    }
    const unlock = () => {
      this.clearPendingAudioPlaybackUnlock();
      if (!this.destroyed) {
        this.updateTileAudioState();
      }
    };
    this.pendingAudioPlaybackUnlock = unlock;
    window.addEventListener('pointerdown', unlock, { once: true });
    window.addEventListener('keydown', unlock, { once: true });
    this.showStatusPill(
      'Áudio de outra escola ativo — toque na tela para liberar o som',
      'info',
      8000,
      unlock,
    );
  }

  private clearPendingAudioPlaybackUnlock(): void {
    if (this.pendingAudioPlaybackUnlock) {
      window.removeEventListener('pointerdown', this.pendingAudioPlaybackUnlock);
      window.removeEventListener('keydown', this.pendingAudioPlaybackUnlock);
      this.pendingAudioPlaybackUnlock = null;
    }
  }

  private handleTileTap(peerId: string): void {
    if (this.peers.length <= 1) {
      return;
    }

    if (this.expandedPeerId === peerId) {
      this.clearExpandedPeer();
      return;
    }

    this.expandedPeerId = peerId;
    this.focusedAudioPeerId = peerId;
    this.gridEl.classList.add('has-expanded');
    this.gridEl.style.setProperty(
      '--expanded-rail-rows',
      String(Math.max(1, this.tiles.size - 1)),
    );
    this.backAllBtn.hidden = false;

    for (const [id, entry] of this.tiles.entries()) {
      const selected = id === peerId;
      entry.tile.classList.toggle('is-expanded', selected);
      entry.tile.classList.toggle('is-audio-focus', selected);
      entry.tile.classList.remove('is-returning');
      if (selected) {
        entry.tile.classList.remove('is-expanding');
        void entry.tile.offsetWidth;
        entry.tile.classList.add('is-expanding');
        window.setTimeout(() => {
          entry.tile.classList.remove('is-expanding');
        }, 380);
      }
      this.transport?.setPeerVideoVisible?.(id, true, this.getDesiredTileQuality(id));
    }
    this.emptySlotEl.hidden = true;
    this.updateTileAudioState();
    void this.refreshWeatherBadge();

    if (this.expandedAutoReturnTimer !== null) {
      window.clearTimeout(this.expandedAutoReturnTimer);
    }
    // Auto-retorna para o mural completo após 90s para a tela nunca ficar presa em 1 unidade
    this.expandedAutoReturnTimer = window.setTimeout(() => {
      this.clearExpandedPeer();
    }, 90_000);
  }

  private clearExpandedPeer(): void {
    const wasExpanded = Boolean(this.expandedPeerId);
    if (this.expandedAutoReturnTimer !== null) {
      window.clearTimeout(this.expandedAutoReturnTimer);
      this.expandedAutoReturnTimer = null;
    }
    this.expandedPeerId = null;
    this.focusedAudioPeerId = null;
    this.gridEl.classList.remove('has-expanded');
    this.gridEl.style.removeProperty('--expanded-rail-rows');
    this.backAllBtn.hidden = true;

    let idx = 0;
    for (const [id, entry] of this.tiles.entries()) {
      entry.tile.classList.remove('is-expanded', 'is-audio-focus', 'is-expanding');
      if (wasExpanded) {
        const delayMs = idx * 45;
        entry.tile.style.setProperty('--stagger-delay', `${delayMs}ms`);
        entry.tile.classList.remove('is-returning');
        void entry.tile.offsetWidth;
        entry.tile.classList.add('is-returning');
        window.setTimeout(() => {
          entry.tile.classList.remove('is-returning');
        }, 420 + delayMs);
      }
      this.transport?.setPeerVideoVisible?.(id, true, this.getDesiredTileQuality(id));
      idx += 1;
    }
    const count = Math.min(this.peers.length, 12);
    this.emptySlotEl.hidden = !(count === 3 || count === 5 || count === 8 || count === 11);
    this.updateTileAudioState();
    void this.refreshWeatherBadge();
  }

  private spawnTileRipple(tile: HTMLElement, event: MouseEvent): void {
    if (this.destroyed) {
      return;
    }
    const rect = tile.getBoundingClientRect();
    const x = event.clientX > 0 ? event.clientX - rect.left : rect.width / 2;
    const y = event.clientY > 0 ? event.clientY - rect.top : rect.height / 2;
    const ripple = document.createElement('span');
    ripple.className = 'portal-tile-ripple';
    ripple.style.left = `${x.toFixed(1)}px`;
    ripple.style.top = `${y.toFixed(1)}px`;
    const cleanup = () => ripple.remove();
    ripple.addEventListener('animationend', cleanup, { once: true });
    window.setTimeout(cleanup, 600);
    tile.appendChild(ripple);
  }

  private applyCarouselSpotlight(): void {
    const activePeer = this.peers[this.spotlightIndex];
    for (const [peerId, entry] of this.tiles.entries()) {
      const isSpotlight = Boolean(activePeer && peerId === activePeer.id);
      entry.tile.classList.toggle('is-spotlight', isSpotlight);
      this.transport?.setPeerVideoVisible?.(
        peerId,
        isSpotlight,
        isSpotlight ? 'high' : 'low',
      );
    }
    this.updateIdentityBadge();
  }

  private getPeerActivityScore(peer: RemotePeerFeed, now = Date.now()): number {
    const unitKey = peer.id.split('#')[0].toLowerCase();
    const pres = this.remotePresence.get(unitKey);
    const lastInteraction = this.lastInteractionByUnit.get(unitKey) ?? 0;

    let score = peer.hasVideo ? 10 : 0;
    if (peer.isSpeaking) {
      score += 100;
    }
    if (now - lastInteraction < 12_000) {
      score += 70;
    }
    if (pres?.present) {
      score += 40 + Math.round((pres.activity ?? 50) * 0.3);
    }
    return score;
  }

  private isPeerActive(peerId: string, now = Date.now()): boolean {
    const peer = this.peers.find((p) => p.id === peerId);
    if (!peer) {
      return false;
    }
    if (peer.isSpeaking) {
      return true;
    }
    const unitKey = peerId.split('#')[0].toLowerCase();
    if (this.remotePresence.get(unitKey)?.present) {
      return true;
    }
    const lastInteraction = this.lastInteractionByUnit.get(unitKey) ?? 0;
    return now - lastInteraction < 12_000;
  }

  private refreshAllTileQualities(): void {
    for (const [peerId, entry] of this.tiles.entries()) {
      entry.tile.classList.remove('is-spotlight');
      this.transport?.setPeerVideoVisible?.(
        peerId,
        true,
        this.getDesiredTileQuality(peerId),
      );
    }
  }

  private applyActivityTileOrdering(): void {
    if (
      this.peers.length <= 1 ||
      this.expandedPeerId ||
      this.sharedCanvas?.isActive()
    ) {
      for (const entry of this.tiles.values()) {
        entry.tile.style.removeProperty('order');
      }
      this.currentOrderIds = this.peers.map((p) => p.id);
      return;
    }

    const now = Date.now();
    const scored = this.peers.map((peer) => ({
      peer,
      score: this.getPeerActivityScore(peer, now),
    }));

    scored.sort((a, b) => {
      if (b.score !== a.score) {
        return b.score - a.score;
      }
      return a.peer.name.localeCompare(b.peer.name, 'pt-BR');
    });

    const nextIds = scored.map((s) => s.peer.id);
    const samePeerSet =
      nextIds.length === this.currentOrderIds.length &&
      nextIds.every((id) => this.currentOrderIds.includes(id));

    if (samePeerSet && this.currentOrderIds.length > 0) {
      const orderUnchanged = nextIds.every((id, idx) => id === this.currentOrderIds[idx]);
      if (orderUnchanged) {
        return;
      }

      if (now - this.lastReorderAt < 6000) {
        return;
      }

      const prevTopId = this.currentOrderIds[0];
      const prevTopPeer = this.peers.find((p) => p.id === prevTopId);
      const prevTopScore = prevTopPeer ? this.getPeerActivityScore(prevTopPeer, now) : -1;
      const newTopScore = scored[0]?.score ?? 0;
      if (newTopScore - prevTopScore < 15) {
        return;
      }
    }

    const prevTop = this.currentOrderIds[0];
    this.currentOrderIds = nextIds;
    this.lastReorderAt = now;

    nextIds.forEach((peerId, index) => {
      const entry = this.tiles.get(peerId);
      if (!entry) {
        return;
      }
      entry.tile.style.order = String(index);
      if (
        samePeerSet &&
        index === 0 &&
        peerId !== prevTop &&
        scored[0].score >= 40
      ) {
        entry.tile.classList.remove('is-promoted');
        void entry.tile.offsetWidth;
        entry.tile.classList.add('is-promoted');
        window.setTimeout(() => {
          entry.tile.classList.remove('is-promoted');
        }, 1800);
      }
    });
  }

  private getDesiredTileQuality(peerId: string): 'low' | 'medium' | 'high' | 'auto' {
    // 1 unidade em tela cheia nunca é degradada para miniatura
    if (this.peers.length <= 1) {
      return 'high';
    }
    if (this.expandedPeerId) {
      return peerId === this.expandedPeerId ? 'high' : 'low';
    }

    const active = this.isPeerActive(peerId);
    const gridResolution = this.config.traffic?.gridResolution ?? '180p';

    // 2 unidades lado a lado em tela grande: no mínimo médio, alto se houver pessoas/fala
    if (this.peers.length === 2) {
      if (gridResolution === '720p' || active) {
        return 'high';
      }
      return 'medium';
    }

    // 3+ unidades na grade: eleva automaticamente 1 nível para quem tem movimento/pessoas/fala
    if (gridResolution === '720p') {
      return 'high';
    }
    if (gridResolution === '360p') {
      return active ? 'high' : 'medium';
    }
    return active ? 'medium' : 'low';
  }

  updateDailyNotice(notice: string): void {
    const trimmed = notice.trim();
    this.config.traffic = {
      ...(this.config.traffic ?? DEFAULT_TRAFFIC_SETTINGS),
      dailyNotice: trimmed,
    };
    if (this.slotNoticeEl) {
      this.slotNoticeEl.textContent = trimmed || 'Aguardando próxima unidade...';
      this.slotNoticeEl.classList.toggle('has-notice', Boolean(trimmed));
    }
  }

  private updateStandbyCopy(): void {
    if (this.isSleeping) {
      return;
    }
    if (this.config.mode === 'mirror' && this.config.peerName) {
      this.standbyTitleEl.textContent = this.config.peerName;
      this.standbySubEl.textContent = `Canal pronto em ${this.config.unitName}. Aguardando conexão da escola par...`;
      return;
    }

    this.standbyTitleEl.textContent = this.config.channel
      ? formatUnitLabel(this.config.channel)
      : this.config.unitName;
    this.standbySubEl.textContent =
      'Portal conectado e pronto. Aguardando outras unidades entrarem neste canal...';
  }

  private updateIdentityBadge(): void {
    let dotState: 'live' | 'waiting' | 'reconnecting' | 'error' = 'waiting';
    if (this.status === 'reconnecting' || this.status === 'offline') {
      dotState = 'reconnecting';
    } else if (this.status === 'error') {
      dotState = 'error';
    } else if (this.peers.length > 0 && !this.isSleeping) {
      dotState = 'live';
    }

    this.badgeDotEl.dataset.state = dotState;

    if (this.isSleeping) {
      this.topbarStatusTextEl.textContent = 'Repouso';
      this.topbarCountEl.textContent = '';
      return;
    }

    if (this.status === 'reconnecting') {
      this.topbarStatusTextEl.textContent = 'Reconectando';
    } else if (this.status === 'offline') {
      this.topbarStatusTextEl.textContent = 'Sem rede';
    } else if (this.status === 'error') {
      this.topbarStatusTextEl.textContent = 'Atenção';
    } else if (this.status === 'connected') {
      this.topbarStatusTextEl.textContent = 'Conectado';
    } else {
      this.topbarStatusTextEl.textContent = 'Conectando';
    }

    if (this.peers.length > 0) {
      if (this.peers.length === 1) {
        this.topbarCountEl.textContent = '1 unidade online';
      } else {
        const activeUnits = this.peers.filter((p) => {
          const unitKey = p.id.split('#')[0].toLowerCase();
          return Boolean(p.isSpeaking || this.remotePresence.get(unitKey)?.present);
        }).length;
        this.topbarCountEl.textContent =
          activeUnits > 0
            ? `${this.peers.length} unidades · ${activeUnits} com movimento`
            : `${this.peers.length} unidades online`;
      }
    } else {
      this.topbarCountEl.textContent = '';
    }
  }

  private setStatus(status: ConnectionStatus, detail?: string): void {
    if (this.status !== status) {
      this.statusChangedAt = Date.now();
    }
    this.status = status;
    if (detail && this.peers.length === 0 && (status === 'connecting' || status === 'reconnecting')) {
      this.standbySubEl.textContent = detail;
    } else if (this.peers.length === 0 && status === 'connected') {
      this.updateStandbyCopy();
    }
    this.updateIdentityBadge();
  }

  private showStatusPill(
    message: string,
    tone: 'warn' | 'info' | 'error' = 'warn',
    autoHideMs = 0,
    onAction?: () => void,
  ): void {
    if (this.noticeTimer !== null) {
      window.clearTimeout(this.noticeTimer);
      this.noticeTimer = null;
    }
    if (this.statusPillAction) {
      this.statusPillEl.removeEventListener('click', this.statusPillAction);
      this.statusPillAction = null;
    }
    this.statusPillEl.textContent = message;
    this.statusPillEl.dataset.tone = tone;
    this.statusPillEl.classList.toggle('is-actionable', Boolean(onAction));
    if (onAction) {
      this.statusPillAction = () => {
        this.hideStatusPill();
        onAction();
      };
      this.statusPillEl.addEventListener('click', this.statusPillAction);
    }
    this.statusPillEl.classList.add('is-visible');

    if (autoHideMs > 0) {
      this.noticeTimer = window.setTimeout(() => {
        this.hideStatusPill();
      }, autoHideMs);
    }
  }

  private hideStatusPill(): void {
    if (this.statusPillAction) {
      this.statusPillEl.removeEventListener('click', this.statusPillAction);
      this.statusPillAction = null;
    }
    this.statusPillEl.classList.remove('is-visible', 'is-actionable');
  }

  private async handleSendWave(): Promise<void> {
    const now = Date.now();
    if (now - this.lastWaveSentAt < 10_000 || this.isSleeping) {
      return;
    }
    this.lastWaveSentAt = now;
    this.hud.startWaveCooldown(10);

    try {
      await this.transport?.sendSignal?.({
        type: 'wave',
        fromUnit: this.config.unit,
        fromName: this.config.unitName,
        sentAt: now,
      });
      this.showStatusPill('Aceno enviado para a outra unidade!', 'info', 2500);
    } catch {
      this.showStatusPill('Não foi possível enviar aceno agora.', 'warn', 2500);
    }
  }

  private handleLocalPresenceChange(present: boolean, activity = present ? 75 : 0): void {
    const justArrived = present && !this.localPresent;
    this.localPresent = present;
    this.localActivity = activity;
    if (this.destroyed || this.isSleeping || this.isPrivacyPaused) {
      return;
    }
    if (justArrived) {
      this.hud.wakeUp();
      this.maybeShowMutualPresenceInvite();
    }
    void this.transport?.setAmbientMode?.(
      !present,
      getQualityPreset(this.config.quality),
    );
    void this.transport?.sendSignal?.({
      type: 'presence',
      fromUnit: this.config.unit,
      fromName: this.config.unitName,
      present,
      activity,
      sentAt: Date.now(),
    });
  }

  private maybeShowMutualPresenceInvite(preferredUnitName?: string): void {
    const now = Date.now();
    if (!this.localPresent || now - this.lastWaveInviteAt < 60_000 || this.peers.length === 0) {
      return;
    }
    let remoteName = preferredUnitName;
    if (!remoteName) {
      for (const peer of this.peers) {
        const unitKey = peer.id.split('#')[0].toLowerCase();
        const info = this.remotePresence.get(unitKey);
        if (info?.present) {
          remoteName = info.name || peer.name;
          break;
        }
      }
    }
    if (!remoteName) {
      return;
    }
    this.lastWaveInviteAt = now;
    this.showStatusPill(
      `Alguém em ${remoteName} está na tela — toque aqui para acenar 👋`,
      'info',
      6500,
      () => {
        void this.handleSendWave();
      },
    );
  }

  private handleIncomingSignal(signal: PortalSignal): void {
    if (!this.signalRateLimiter.allow(signal)) {
      return;
    }
    if (signal.type === 'presence') {
      const unitKey = signal.fromUnit.trim().toLowerCase();
      const prev = this.remotePresence.get(unitKey);
      const now = Date.now();
      const activity = signal.activity ?? (signal.present ? 70 : 0);
      const becamePresent = signal.present && !prev?.present;
      const shouldNotify = becamePresent && now - (prev?.lastNoticeAt ?? 0) > 30_000;

      this.remotePresence.set(unitKey, {
        present: signal.present,
        activity,
        name: signal.fromName,
        lastActiveAt: signal.present ? now : (prev?.lastActiveAt ?? 0),
        lastNoticeAt: shouldNotify ? now : (prev?.lastNoticeAt ?? 0),
      });

      for (const [peerId, entry] of this.tiles.entries()) {
        if (peerId.split('#')[0].toLowerCase() === unitKey) {
          entry.tile.classList.toggle('is-remote-present', signal.present);
          const peer = this.peers.find((p) => p.id === peerId);
          if (peer?.isSpeaking) {
            entry.presenceBadge.textContent = 'Falando agora';
          } else if (signal.present) {
            entry.presenceBadge.textContent =
              activity >= 55 ? 'Movimento na tela' : 'Pessoas na tela';
          } else {
            entry.presenceBadge.textContent = 'Pessoas na tela';
          }
        }
      }

      if (this.config.rotateSeconds <= 0) {
        this.applyActivityTileOrdering();
        this.refreshAllTileQualities();
      }
      this.updateIdentityBadge();

      if (shouldNotify) {
        if (this.localPresent) {
          this.maybeShowMutualPresenceInvite(signal.fromName);
        } else {
          this.showStatusPill(
            `Alguém está em frente ao portal de ${signal.fromName} agora`,
            'info',
            4000,
          );
        }
      }
      return;
    }

    const senderUnitKey = signal.fromUnit.trim().toLowerCase();
    this.lastInteractionByUnit.set(senderUnitKey, Date.now());
    if (this.config.rotateSeconds <= 0) {
      this.applyActivityTileOrdering();
      this.refreshAllTileQualities();
    }

    if (signal.type === 'reaction') {
      this.spawnReactionOnUnit(signal.fromUnit, signal.emoji, 3);
      return;
    }

    if (signal.type === 'greeting') {
      this.spawnGreetingOnUnit(signal.fromUnit, signal.fromName, signal.text);
      return;
    }

    if (signal.type === 'draw') {
      this.drawSegmentsOnUnit(signal.fromUnit, signal.segments);
      return;
    }

    if (signal.type !== 'wave') {
      return;
    }
    this.rootEl.classList.remove('is-waving');
    void this.rootEl.offsetWidth;
    this.rootEl.classList.add('is-waving');

    if (this.waveOverlayTimer !== null) {
      window.clearTimeout(this.waveOverlayTimer);
    }
    this.waveOverlayTimer = window.setTimeout(() => {
      this.rootEl.classList.remove('is-waving');
      this.waveOverlayTimer = null;
    }, 4200);

    this.showStatusPill(
      `${signal.fromName} está acenando`,
      'info',
      4500,
    );
    this.spawnReactionOnUnit(signal.fromUnit, '👋', 3);
  }

  private async handleSendReaction(emoji: ReactionEmoji): Promise<void> {
    const now = Date.now();
    if (now - this.lastReactionSentAt < 3000 || this.isSleeping || this.isPrivacyPaused) {
      return;
    }
    this.lastReactionSentAt = now;
    this.hud.startReactionCooldown(3000);
    // Eco discreto local para confirmar envio
    this.spawnFloatingReaction(emoji, 1, this.reactionsLayerEl);

    try {
      await this.transport?.sendSignal?.({
        type: 'reaction',
        emoji,
        fromUnit: this.config.unit,
        fromName: this.config.unitName,
        sentAt: now,
      });
    } catch {
      // Ignore transient data packet failure
    }
  }

  private async handleSendGreeting(text: string): Promise<void> {
    const now = Date.now();
    if (now - this.lastReactionSentAt < 3000 || this.isSleeping || this.isPrivacyPaused) {
      return;
    }
    this.lastReactionSentAt = now;
    this.hud.startReactionCooldown(3000);
    this.spawnGreetingBubble(text, this.config.unitName, this.reactionsLayerEl);

    try {
      await this.transport?.sendSignal?.({
        type: 'greeting',
        text,
        fromUnit: this.config.unit,
        fromName: this.config.unitName,
        sentAt: now,
      });
    } catch {
      // Ignore transient data packet failure
    }
  }

  private spawnGreetingOnUnit(fromUnit: string, fromName: string, text: string): void {
    const targetUnit = fromUnit.trim().toLowerCase();
    let matchedAny = false;

    for (const [peerId, entry] of this.tiles.entries()) {
      if (peerId.split('#')[0].toLowerCase() === targetUnit) {
        matchedAny = true;
        this.spawnGreetingBubble(text, fromName, entry.reactionsLayer);
        entry.tile.classList.remove('is-reacting');
        void entry.tile.offsetWidth;
        entry.tile.classList.add('is-reacting');
        window.setTimeout(() => {
          entry.tile.classList.remove('is-reacting');
        }, 1400);
      }
    }

    if (!matchedAny) {
      this.spawnGreetingBubble(text, fromName, this.reactionsLayerEl);
    }
  }

  private drawSegmentsOnUnit(fromUnit: string, segments: DrawSegment[]): void {
    const targetUnit = fromUnit.trim().toLowerCase();
    for (const [peerId, entry] of this.tiles.entries()) {
      if (peerId.split('#')[0].toLowerCase() === targetUnit) {
        entry.drawOverlay.addSegments(segments);
      }
    }
  }

  private spawnGreetingBubble(
    text: string,
    fromName: string,
    container: HTMLElement = this.reactionsLayerEl,
  ): void {
    if (!container || this.destroyed) {
      return;
    }
    const bubble = document.createElement('div');
    bubble.className = 'portal-tile-greeting';
    const senderEl = document.createElement('span');
    senderEl.className = 'portal-tile-greeting-sender';
    senderEl.textContent = fromName.toUpperCase();
    const msgEl = document.createElement('strong');
    msgEl.textContent = text;
    bubble.append(senderEl, msgEl);

    const cleanup = () => bubble.remove();
    bubble.addEventListener('animationend', cleanup, { once: true });
    window.setTimeout(cleanup, 5200);
    container.appendChild(bubble);
  }

  private spawnReactionOnUnit(
    fromUnit: string,
    emoji: ReactionEmoji,
    count = 3,
  ): void {
    const targetUnit = fromUnit.trim().toLowerCase();
    let matchedAny = false;

    for (const [peerId, entry] of this.tiles.entries()) {
      if (peerId.split('#')[0].toLowerCase() === targetUnit) {
        matchedAny = true;
        this.spawnFloatingReaction(emoji, count, entry.reactionsLayer);
        entry.tile.classList.remove('is-reacting');
        void entry.tile.offsetWidth;
        entry.tile.classList.add('is-reacting');
        window.setTimeout(() => {
          entry.tile.classList.remove('is-reacting');
        }, 1400);
      }
    }

    if (!matchedAny) {
      this.spawnFloatingReaction(emoji, count, this.reactionsLayerEl);
    }
  }

  private spawnFloatingReaction(
    emoji: ReactionEmoji,
    count = 2,
    container: HTMLElement = this.reactionsLayerEl,
  ): void {
    if (!container || this.destroyed) {
      return;
    }
    for (let i = 0; i < count; i += 1) {
      const el = document.createElement('span');
      el.className = 'portal-reaction-float';
      el.textContent = emoji;
      const leftPct = 20 + Math.random() * 60;
      const delayMs = i * 150;
      el.style.left = `${leftPct.toFixed(1)}%`;
      el.style.animationDelay = `${delayMs}ms`;

      const cleanup = () => el.remove();
      el.addEventListener('animationend', cleanup, { once: true });
      window.setTimeout(cleanup, 3200 + delayMs);
      container.appendChild(el);
    }
  }

  private async handlePttPress(): Promise<void> {
    if (this.isSleeping || this.isPrivacyPaused || this.micPolicy !== 'user') {
      return;
    }
    this.pttHeld = true;
    if (this.pttReleaseTimer !== null) {
      window.clearTimeout(this.pttReleaseTimer);
      this.pttReleaseTimer = null;
    }
    if (this.expandedAutoReturnTimer !== null) {
      window.clearTimeout(this.expandedAutoReturnTimer);
      this.expandedAutoReturnTimer = null;
    }
    if (!this.audioEnabled) {
      await this.toggleAudio();
      if (!this.pttHeld && this.config.pushToTalk && this.audioEnabled) {
        this.disablePortalAudio();
      }
    }
  }

  private handlePttRelease(): void {
    this.pttHeld = false;
    if (this.micPolicy !== 'user') {
      return;
    }
    if (this.expandedPeerId && this.expandedAutoReturnTimer === null) {
      this.expandedAutoReturnTimer = window.setTimeout(() => {
        this.clearExpandedPeer();
      }, 90_000);
    }
    if (this.pttReleaseTimer !== null) {
      window.clearTimeout(this.pttReleaseTimer);
    }
    this.pttReleaseTimer = window.setTimeout(() => {
      this.pttReleaseTimer = null;
      if (!this.pttHeld && this.audioEnabled && this.config.pushToTalk) {
        this.disablePortalAudio();
      }
    }, 300);
  }

  private async refreshWeatherBadge(): Promise<void> {
    if (this.destroyed || this.directoryUnits.length === 0) {
      return;
    }

    const activePeer =
      this.peers.length === 1
        ? this.peers[0]
        : this.peers.length > 1 && this.config.mode === 'grid' && this.config.rotateSeconds > 0
          ? this.peers[this.spotlightIndex]
          : null;

    const targetSlug = activePeer
      ? activePeer.id.split('#')[0].toLowerCase()
      : (this.config.peer?.toLowerCase() ?? this.config.unit.toLowerCase());

    const unitMeta = this.directoryUnits.find((u) => u.id.toLowerCase() === targetSlug);
    this.activeTimezone = unitMeta?.timezone;
    this.updateClockDisplay(true);

    const weather = await fetchUnitWeather(unitMeta);
    if (this.destroyed) {
      return;
    }

    if (weather) {
      this.badgeWeatherEl.textContent = weather.label;
      this.badgeWeatherEl.hidden = false;
    } else {
      this.badgeWeatherEl.textContent = '';
      this.badgeWeatherEl.hidden = true;
    }
  }

  private updatePipPreview(track: MediaStreamTrack | null): void {
    this.currentPipTrack = track;
    if (this.pipVisible && track) {
      this.pipVideoEl.srcObject = new MediaStream([track]);
      void this.pipVideoEl.play().catch(() => {});
      return;
    }
    this.pipVideoEl.pause();
    this.pipVideoEl.srcObject = null;
  }

  private clearPendingMicUnlock(): void {
    if (this.pendingMicUnlockHandler && this.rootEl) {
      this.rootEl.removeEventListener('pointerdown', this.pendingMicUnlockHandler);
    }
    this.pendingMicUnlockHandler = null;
  }

  private clearMicRecoveryTimer(): void {
    if (this.micRecoveryTimer !== null) {
      window.clearTimeout(this.micRecoveryTimer);
      this.micRecoveryTimer = null;
    }
  }

  private handleLocalAudioEnded(): void {
    if (this.destroyed || this.isSleeping || this.isPrivacyPaused || !this.audioEnabled) {
      return;
    }
    void this.transport?.setAudioTrack(null);
    this.micRecoveryAttempts = 0;
    this.scheduleMicRecovery();
  }

  private scheduleMicRecovery(): void {
    if (
      this.destroyed ||
      this.isSleeping ||
      this.isPrivacyPaused ||
      !this.audioEnabled ||
      this.micRecoveryTimer !== null
    ) {
      return;
    }
    this.micRecoveryTimer = window.setTimeout(async () => {
      this.micRecoveryTimer = null;
      if (this.destroyed || this.isSleeping || this.isPrivacyPaused || !this.audioEnabled) {
        return;
      }
      this.micRecoveryAttempts += 1;
      const recovered = await this.enablePortalAudio({
        ignoreAutoMute: this.micPolicy === 'locked_open',
        silentError: true,
      });
      if (recovered) {
        this.showStatusPill('Microfone reconectado.', 'info', 2500);
        return;
      }
      if (this.micRecoveryAttempts < 3) {
        this.scheduleMicRecovery();
        return;
      }
      this.audioEnabled = false;
      this.stopAutoMuteTimer();
      this.hud.setAudioState(false);
      this.updateTileAudioState();
      this.showStatusPill(
        'Microfone desconectado. Verifique o cabo ou toque em Falar novamente.',
        'warn',
        5000,
      );
    }, 1500);
  }

  private async enablePortalAudio(options?: {
    ignoreAutoMute?: boolean;
    silentError?: boolean;
  }): Promise<boolean> {
    const opId = ++this.audioOpSeq;
    try {
      const micTrack = await this.localMedia.enableAudio();
      if (
        this.destroyed ||
        this.isSleeping ||
        this.isPrivacyPaused ||
        opId !== this.audioOpSeq
      ) {
        this.localMedia.disableAudio();
        return false;
      }
      await this.transport?.setAudioTrack(micTrack);
      if (
        this.destroyed ||
        this.isSleeping ||
        this.isPrivacyPaused ||
        opId !== this.audioOpSeq
      ) {
        this.localMedia.disableAudio();
        void this.transport?.setAudioTrack(null);
        return false;
      }
      this.audioEnabled = true;
      this.micRecoveryAttempts = 0;
      this.clearMicRecoveryTimer();
      this.clearPendingMicUnlock();
      this.updateTileAudioState();

      const useAutoMute =
        !options?.ignoreAutoMute &&
        this.micPolicy !== 'locked_open' &&
        this.config.autoMuteSeconds > 0;
      if (useAutoMute) {
        this.startAutoMuteTimer(this.config.autoMuteSeconds);
      } else {
        this.stopAutoMuteTimer();
        this.hud.setAudioState(true);
      }
      return true;
    } catch (err) {
      if (!this.audioEnabled) {
        this.localMedia?.disableAudio();
      }
      if (!options?.silentError) {
        const msg =
          err instanceof Error ? err.message : 'Não foi possível ativar o microfone.';
        this.showStatusPill(msg, 'error', 4000);
      }
      return false;
    }
  }

  async applyMicPolicy(policy: MicPolicyMode): Promise<void> {
    if (this.destroyed || this.micPolicy === policy) {
      return;
    }
    this.micPolicy = policy;
    this.config.traffic = {
      ...(this.config.traffic ?? DEFAULT_TRAFFIC_SETTINGS),
      micPolicy: policy,
    };
    this.clearPendingMicUnlock();
    this.hud.setMicPolicy(policy);
    await this.enforceMicPolicy(true);
  }

  private async enforceMicPolicy(announce = false): Promise<void> {
    if (this.destroyed) {
      return;
    }

    if (this.micPolicy === 'locked_closed') {
      this.clearPendingMicUnlock();
      this.disablePortalAudio();
      this.hud.setMicPolicy('locked_closed');
      if (announce && !this.isSleeping) {
        this.showStatusPill('Microfones bloqueados pelo administrador.', 'warn', 3500);
      }
      return;
    }

    if (this.micPolicy === 'locked_open') {
      if (this.isSleeping || this.isPrivacyPaused) {
        return;
      }
      if (this.audioEnabled) {
        this.stopAutoMuteTimer();
        this.hud.setAudioState(true);
        this.hud.setMicPolicy('locked_open');
        if (announce) {
          this.showStatusPill(
            'Microfones habilitados e travados abertos pelo administrador.',
            'info',
            3500,
          );
        }
        return;
      }

      const enabled = await this.enablePortalAudio({ ignoreAutoMute: true, silentError: true });
      this.hud.setMicPolicy('locked_open');
      if (enabled) {
        if (announce) {
          this.showStatusPill(
            'Microfones habilitados e travados abertos pelo administrador.',
            'info',
            3500,
          );
        }
        return;
      }

      this.showStatusPill(
        'Áudio aberto pelo administrador — toque na tela para liberar o microfone.',
        'warn',
        5000,
      );
      if (!this.pendingMicUnlockHandler && this.rootEl) {
        this.pendingMicUnlockHandler = () => {
          this.clearPendingMicUnlock();
          if (!this.destroyed && this.micPolicy === 'locked_open' && !this.audioEnabled) {
            void this.enablePortalAudio({ ignoreAutoMute: true });
          }
        };
        this.rootEl.addEventListener('pointerdown', this.pendingMicUnlockHandler, { once: true });
      }
      return;
    }

    this.clearPendingMicUnlock();
    this.hud.setMicPolicy('user');
    if (announce && !this.isSleeping) {
      this.showStatusPill('Controle de microfone liberado na tela.', 'info', 3000);
    }
  }

  private async toggleAudio(): Promise<void> {
    if (this.isSleeping) {
      return;
    }
    if (this.isPrivacyPaused) {
      this.showStatusPill('Retome a transmissão (X) para usar o microfone.', 'info', 2500);
      return;
    }
    if (this.micPolicy === 'locked_closed') {
      this.showStatusPill('Microfone bloqueado pelo administrador.', 'warn', 3000);
      return;
    }
    if (this.micPolicy === 'locked_open') {
      if (!this.audioEnabled) {
        await this.enablePortalAudio({ ignoreAutoMute: true });
        this.hud.setMicPolicy('locked_open');
      } else {
        this.showStatusPill('Microfone travado aberto pelo administrador.', 'info', 3000);
      }
      return;
    }
    if (!this.audioEnabled) {
      await this.enablePortalAudio();
      return;
    }

    this.disablePortalAudio();
  }

  private disablePortalAudio(): void {
    this.audioOpSeq += 1;
    this.clearMicRecoveryTimer();
    this.micRecoveryAttempts = 0;
    this.stopAutoMuteTimer();
    this.audioEnabled = false;
    this.localMedia?.disableAudio();
    void this.transport?.setAudioTrack(null);
    this.updateTileAudioState();
    this.hud.setAudioState(false);
  }

  private startAutoMuteTimer(seconds: number): void {
    this.stopAutoMuteTimer();
    this.autoMuteRemaining = seconds;
    this.hud.setAudioState(true, this.autoMuteRemaining);

    this.autoMuteTimer = window.setInterval(() => {
      this.autoMuteRemaining -= 1;
      if (this.autoMuteRemaining <= 0) {
        this.disablePortalAudio();
      } else {
        this.hud.setAudioState(true, this.autoMuteRemaining);
      }
    }, 1000);
  }

  private stopAutoMuteTimer(): void {
    if (this.autoMuteTimer !== null) {
      window.clearInterval(this.autoMuteTimer);
      this.autoMuteTimer = null;
    }
    this.autoMuteRemaining = 0;
  }

  private async toggleFullscreen(): Promise<void> {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      this.showStatusPill('Navegador bloqueou alternância de tela cheia.', 'info', 3000);
    }
  }

  private toggleDiagnostics(): void {
    const isOpen = this.diagnostics.toggle();
    this.hud.setDiagnosticsActive(isOpen);
    if (isOpen) {
      void this.refreshDiagnostics();
    }
  }

  private togglePip(): void {
    this.pipVisible = !this.pipVisible;
    this.pipEl.classList.toggle('is-visible', this.pipVisible);
    this.hud.setPipState(this.pipVisible);
    this.updatePipPreview(this.currentPipTrack);
  }

  private toggleCinema(): void {
    this.cinemaMode = !this.cinemaMode;
    this.rootEl.classList.toggle('is-cinema', this.cinemaMode);
    this.hud.setCinemaState(this.cinemaMode);
  }

  private async togglePrivacyPause(): Promise<void> {
    if (this.isSleeping) {
      return;
    }
    this.isPrivacyPaused = !this.isPrivacyPaused;
    this.privacyOverlayEl.classList.toggle('is-open', this.isPrivacyPaused);
    this.hud.setPrivacyState(this.isPrivacyPaused);

    if (this.isPrivacyPaused) {
      this.disablePortalAudio();
      this.updateTileAudioState();
      this.presenceDetector?.setPaused(true);
      await this.transport?.setPrivacyPaused?.(true);
      this.showStatusPill('Portal pausado por privacidade', 'info', 3000);
    } else {
      this.presenceDetector?.setPaused(false);
      await this.transport?.setPrivacyPaused?.(false);
      this.updateTileAudioState();
      this.showStatusPill('Transmissão retomada', 'info', 2500);
      void this.enforceMicPolicy(false);
    }
  }

  private showAuthGate(message?: string): void {
    this.clearReconnectTimers();
    this.authErrorEl.textContent = message ?? '';
    this.authOverlayEl.classList.add('is-open');
    window.setTimeout(() => this.authInputEl.focus(), 50);
  }

  private async handleAuthSubmit(): Promise<void> {
    const key = this.authInputEl.value.trim();
    if (!key) {
      this.authErrorEl.textContent = 'Informe a chave de acesso.';
      return;
    }
    this.config.accessKey = key;
    storeSessionAccessKey(key);
    this.authOverlayEl.classList.remove('is-open');
    this.authErrorEl.textContent = '';
    this.authInputEl.value = '';
    this.syncUrlSilently();

    const directory = await fetchChannelDirectory({
      deviceId: this.config.deviceId,
      deviceToken: this.config.deviceToken,
      accessKey: this.config.accessKey,
    });
    if (!this.destroyed) {
      this.directoryUnits = directory.units;
      if (!new URLSearchParams(window.location.search).has('name')) {
        this.config.unitName = formatUnitLabel(this.config.unit, directory.units);
      }
      if (this.config.peer) {
        this.config.peerName = formatUnitLabel(this.config.peer, directory.units);
      }
      this.updateStandbyCopy();
      void this.refreshWeatherBadge();
    }

    if (!this.localMedia) {
      await this.initializeMediaAndConnect();
    } else {
      await this.connectTransport();
    }
  }

  private async handleCameraSwitch(deviceId: string): Promise<void> {
    try {
      const nextTrack = await this.localMedia.switchCamera(deviceId);
      this.updatePipPreview(nextTrack);
      this.syncCameraStatusUi();
      this.presenceDetector?.setTrack(nextTrack, this.localMedia.getIsSimulatedCamera());
    } catch {
      this.showStatusPill('Falha ao alternar câmera selecionada.', 'error', 3500);
    }
  }

  private async handleRetryCamera(): Promise<void> {
    if (!this.localMedia) {
      return;
    }
    const nextTrack = await this.localMedia.retryCamera();
    this.updatePipPreview(nextTrack);
    this.syncCameraStatusUi();
    this.presenceDetector?.setTrack(nextTrack, this.localMedia.getIsSimulatedCamera());
    if (!this.localMedia.getIsSimulatedCamera()) {
      this.showStatusPill(`Câmera conectada: ${this.localMedia.getActiveCameraLabel()}`, 'info', 3000);
    }
  }

  private syncCameraStatusUi(): void {
    if (!this.localMedia) {
      return;
    }
    const isFallback = this.localMedia.getIsSimulatedCamera();
    this.hud.setCameraStatus(
      this.localMedia.getActiveCameraLabel(),
      isFallback,
      this.localMedia.getLastMediaError(),
    );
    this.standbyRetryBtn.hidden = !(isFallback && !this.config.demoCamera && !this.isSleeping);
  }

  private async handleMicSwitch(deviceId: string): Promise<void> {
    if (!this.audioEnabled) {
      this.localMedia?.selectPreferredMicrophone(deviceId);
      this.showStatusPill('Microfone selecionado salvo para a próxima fala.', 'info', 2500);
      return;
    }
    try {
      const nextMic = await this.localMedia.enableAudio(deviceId);
      await this.transport?.setAudioTrack(nextMic);
    } catch {
      if (!this.localMedia.getAudioTrack()) {
        this.disablePortalAudio();
      }
      this.showStatusPill('Falha ao alternar microfone.', 'error', 3500);
    }
  }

  private async handleQualityChange(quality: QualityPresetId): Promise<void> {
    this.config.quality = quality;
    const preset = getQualityPreset(quality);
    const prevTrack = this.localMedia.getVideoTrack();
    await this.localMedia.applyQualityPreset(preset);
    const nextTrack = this.localMedia.getVideoTrack();
    if (
      nextTrack &&
      nextTrack === prevTrack &&
      !this.isSleeping &&
      !this.isPrivacyPaused
    ) {
      await this.transport?.publishVideoTrack(nextTrack, preset, {
        isSimulated: this.localMedia.getIsSimulatedCamera(),
      });
    }
    this.syncUrlSilently();
  }

  private handleModeChange(mode: PortalMode, rotateSeconds: number): void {
    this.config.mode = mode;
    this.config.rotateSeconds = rotateSeconds;
    this.carouselElapsedMs = 0;
    this.spotlightIndex = 0;
    this.focusedAudioPeerId = null;
    this.renderPeers();
    this.syncUrlSilently();
  }

  private handleFitChange(fit: FitMode): void {
    this.config.fitMode = fit;
    this.stageEl.dataset.fit = fit;
    this.syncUrlSilently();
  }

  private syncUrlSilently(): void {
    if (this.config.deviceId && this.config.deviceToken) {
      return;
    }
    try {
      const nextUrl = buildPortalUrl(window.location.origin, this.config, {
        includeAccessKey: false,
      });
      window.history.replaceState(null, '', nextUrl);
    } catch {
      // Ignore in restricted history contexts
    }
  }

  private evaluateActiveHours(now = new Date()): { active: boolean; nextStart: string } {
    const range = this.config.activeHours;
    if (!range) {
      return { active: true, nextStart: '' };
    }

    const [startStr, endStr] = range.split('-');
    const [sh, sm] = startStr.split(':').map((n) => Number.parseInt(n, 10));
    const [eh, em] = endStr.split(':').map((n) => Number.parseInt(n, 10));
    const startMin = sh * 60 + sm;
    const endMin = eh * 60 + em;
    const curMin = now.getHours() * 60 + now.getMinutes();

    if (startMin === endMin) {
      return { active: true, nextStart: startStr };
    }

    const active =
      startMin < endMin
        ? curMin >= startMin && curMin < endMin
        : curMin >= startMin || curMin < endMin;

    return { active, nextStart: startStr };
  }

  private async enterSleepMode(nextStart: string): Promise<void> {
    if (this.isSleeping) {
      return;
    }
    this.isSleeping = true;
    this.sleptAt = Date.now();
    this.pendingReconnect = false;
    this.pttHeld = false;
    this.clearReconnectTimers();
    this.clearMicRecoveryTimer();
    this.clearPendingMicUnlock();
    this.clearPendingAudioPlaybackUnlock();
    this.disablePortalAudio();
    this.reconnectingSince = null;

    if (this.transport) {
      for (const [peerId, entry] of this.tiles.entries()) {
        this.transport.detachPeerMedia?.(peerId, entry.video, entry.audio);
      }
      try {
        await this.transport.disconnect();
      } catch {
        // Ignore
      }
      this.transport = null;
    }

    for (const [peerId, entry] of this.tiles.entries()) {
      this.cleanupTileEntry(peerId, entry);
    }
    this.tiles.clear();
    this.peers = [];
    this.gridEl.dataset.count = '0';
    this.gridEl.classList.remove('is-reconnecting');
    this.presenceDetector?.setPaused(true);
    this.updatePipPreview(null);
    this.localMedia?.suspendForSleep();

    this.standbyEl.classList.add('is-sleeping');
    this.standbyEl.classList.remove('is-hidden');
    this.standbyRetryBtn.hidden = true;
    this.standbyTitleEl.textContent = this.config.unitName;
    this.standbySubEl.textContent = `Portal em repouso · Retorna às ${nextStart}`;
    this.setStatus('offline', `Portal em repouso · Retorna às ${nextStart}`);
    this.hideStatusPill();
  }

  private async isServerReachable(timeoutMs = 5000): Promise<boolean> {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), timeoutMs);
    try {
      const resp = await fetch('/api/health', {
        signal: controller.signal,
        cache: 'no-store',
      });
      return resp.ok;
    } catch {
      return false;
    } finally {
      window.clearTimeout(timer);
    }
  }

  private async exitSleepMode(): Promise<void> {
    if (!this.isSleeping || this.destroyed) {
      return;
    }
    if (this.sleptAt !== null && Date.now() - this.sleptAt >= 30 * 60_000 && navigator.onLine) {
      const reachable = await this.isServerReachable(5000);
      if (this.destroyed || !this.isSleeping) {
        return;
      }
      if (reachable) {
        window.location.reload();
        return;
      }
    }
    this.sleptAt = null;
    this.isSleeping = false;
    this.standbyEl.classList.remove('is-sleeping');
    this.updateStandbyCopy();
    this.setStatus('initializing', 'Retomando portal...');

    const track = await this.localMedia.retryCamera();
    if (this.destroyed || this.isSleeping) {
      return;
    }
    if (this.config.presenceAdaptive !== false && !this.presenceDetector) {
      this.presenceDetector = new PresenceDetector({
        onPresenceChange: (present, activity) => {
          this.handleLocalPresenceChange(present, activity);
        },
      });
    }
    this.updatePipPreview(track);
    this.syncCameraStatusUi();
    this.presenceDetector?.setPaused(false);
    this.presenceDetector?.setTrack(track, this.localMedia.getIsSimulatedCamera());
    await this.connectTransport();
  }

  private startTelemetryLoop(): void {
    this.telemetryTimer = window.setInterval(() => {
      if (this.destroyed) {
        return;
      }

      this.telemetryTicks += 1;
      this.updateClockDisplay();

      // Fase 2.2: deslocamento anti-burn-in suave a cada 5 minutos
      if (this.telemetryTicks % 300 === 0 && this.badgeEl) {
        this.burnInStep = (this.burnInStep + 1) % BURN_IN_OFFSETS.length;
        this.badgeEl.style.transform = BURN_IN_OFFSETS[this.burnInStep];
      }

      // Fase 4.4: checa janela de horário escolar a cada 15 segundos
      if (this.config.activeHours && this.telemetryTicks % 15 === 0) {
        const scheduleState = this.evaluateActiveHours();
        if (!scheduleState.active && !this.isSleeping) {
          void this.enterSleepMode(scheduleState.nextStart);
          return;
        }
        if (scheduleState.active && this.isSleeping) {
          void this.exitSleepMode();
          return;
        }
      }

      if (this.isSleeping) {
        return;
      }

      // Recuperação ativa: impede que a tela fique presa em offline/error/reconnecting indefinidamente
      if (
        this.telemetryTicks % 15 === 0 &&
        !this.authOverlayEl.classList.contains('is-open') &&
        !this.isConnecting &&
        this.reconnectTimer === null
      ) {
        if (this.status === 'offline' && !this.healthProbeInFlight) {
          this.healthProbeInFlight = true;
          void this.isServerReachable(4000)
            .then((reachable) => {
              if (
                reachable &&
                !this.destroyed &&
                !this.isSleeping &&
                this.status === 'offline' &&
                !this.isConnecting &&
                this.reconnectTimer === null
              ) {
                this.backoff.reset();
                void this.triggerManualReconnect();
              }
            })
            .finally(() => {
              this.healthProbeInFlight = false;
            });
        } else if (
          this.status === 'error' &&
          Date.now() - this.statusChangedAt >= 15_000
        ) {
          this.scheduleReconnect('Recuperando conexão automaticamente');
        } else if (
          this.status === 'reconnecting' &&
          this.reconnectingSince !== null &&
          Date.now() - this.reconnectingSince >= 90_000
        ) {
          void this.triggerManualReconnect();
        }
      }

      // Fase 2.3: após 8s em reconexão sem retorno, exibe standby normalmente
      if (
        this.status === 'reconnecting' &&
        this.peers.length === 0 &&
        this.reconnectingSince !== null &&
        Date.now() - this.reconnectingSince >= 8000
      ) {
        this.updateStandbyVisibility();
      }

      // Atualiza rotação automática do modo rodízio + pré-aquecimento 2s antes
      if (
        this.config.mode === 'grid' &&
        this.config.rotateSeconds > 0 &&
        this.peers.length > 1
      ) {
        this.carouselElapsedMs += 1000;
        const durationMs = this.config.rotateSeconds * 1000;
        const pct = Math.min(100, (this.carouselElapsedMs / durationMs) * 100);
        this.progressBarEl.style.width = `${pct}%`;

        const remainingMs = durationMs - this.carouselElapsedMs;
        if (remainingMs > 0 && remainingMs <= 2000) {
          const nextPeer = this.peers[(this.spotlightIndex + 1) % this.peers.length];
          if (nextPeer) {
            this.transport?.setPeerVideoVisible?.(nextPeer.id, true);
          }
        }

        if (this.carouselElapsedMs >= durationMs) {
          this.carouselElapsedMs = 0;
          this.spotlightIndex = (this.spotlightIndex + 1) % this.peers.length;
          this.applyCarouselSpotlight();
        }
      }

      // Monitora congelamento de vídeo remoto por unidade para recuperação automática
      const isCarouselActive =
        this.config.mode === 'grid' &&
        this.config.rotateSeconds > 0 &&
        this.peers.length > 1;
      const peerHasVideo = new Map<string, boolean>();
      for (const peer of this.peers) {
        peerHasVideo.set(peer.id, peer.hasVideo);
      }

      const peerSamples: PeerPlaybackSample[] = [];
      for (const [peerId, entry] of this.tiles.entries()) {
        const hasVideo = Boolean(peerHasVideo.get(peerId));
        if (!hasVideo) {
          continue;
        }
        if (isCarouselActive && !entry.tile.classList.contains('is-spotlight')) {
          continue;
        }
        if (
          this.status === 'connected' &&
          this.telemetryTicks % 5 === 0 &&
          entry.video.srcObject &&
          entry.video.paused
        ) {
          void entry.video.play().catch(() => {});
        }
        const q = entry.video.getVideoPlaybackQuality?.();
        peerSamples.push({
          id: peerId,
          hasRemoteVideo: Boolean(entry.video.srcObject) && hasVideo,
          isPlaying: !entry.video.paused && entry.video.readyState >= 2,
          totalVideoFrames: q?.totalVideoFrames ?? 0,
        });
      }
      this.watchdog.reportPlaybackSample({
        status: this.status,
        peers: peerSamples,
      });

      if (this.diagnostics.isOpen()) {
        void this.refreshDiagnostics();
      }
    }, 1000);
  }

  private async refreshDiagnostics(): Promise<void> {
    const capture = this.localMedia?.getCaptureInfo() ?? {
      resolution: '—',
      fps: 0,
    };
    const netStats = (await this.transport?.collectStats()) ?? {};

    const snapshot: DiagnosticsSnapshot = {
      status: this.status,
      transport:
        this.transport?.kind ??
        (this.serverConfig
          ? resolveTransportKind(this.config, this.serverConfig)
          : 'local'),
      room: this.roomName,
      reconnectCount: this.reconnectCount,
      activeCameraLabel: this.localMedia?.getActiveCameraLabel() ?? '—',
      captureResolution: capture.resolution,
      captureFps: capture.fps,
      inboundWidth: netStats.inboundWidth ?? 0,
      inboundHeight: netStats.inboundHeight ?? 0,
      inboundFps: netStats.inboundFps ?? 0,
      inboundKbps: netStats.inboundKbps ?? 0,
      outboundWidth: netStats.outboundWidth ?? 0,
      outboundHeight: netStats.outboundHeight ?? 0,
      outboundFps: netStats.outboundFps ?? 0,
      outboundKbps: netStats.outboundKbps ?? 0,
      rttMs: netStats.rttMs ?? null,
      packetLossPct: netStats.packetLossPct ?? null,
      codec: netStats.codec ?? 'VP8/Auto',
      audioEnabled: this.audioEnabled,
      peerCount: this.peers.length,
      presenceMode:
        this.config.presenceAdaptive === false
          ? 'off'
          : this.localPresent
            ? 'active'
            : 'ambient',
      presenceActivity: this.localActivity,
      securityLabel:
        this.config.deviceId && this.config.deviceToken
          ? 'Tela Pareada (Token)'
          : this.config.accessKey
            ? 'Protegido (Chave)'
            : resolveTransportKind(this.config, this.serverConfig!) === 'local'
              ? 'Local / Demo'
              : 'Sem chave',
      securityProtected:
        Boolean(this.config.deviceId && this.config.deviceToken) ||
        Boolean(this.config.accessKey) ||
        (this.serverConfig ? resolveTransportKind(this.config, this.serverConfig) === 'local' : false),
      updatedAt: Date.now(),
    };

    this.diagnostics.update(snapshot);
  }

  private updateClockDisplay(force = false): void {
    const now = new Date();
    const minuteKey = `${Math.floor(now.getTime() / 60_000)}:${this.activeTimezone ?? 'local'}`;
    if (!force && minuteKey === this.lastClockMinuteKey) {
      return;
    }
    this.lastClockMinuteKey = minuteKey;

    let nowText: string;
    try {
      nowText = now.toLocaleTimeString('pt-BR', {
        hour: '2-digit',
        minute: '2-digit',
        ...(this.activeTimezone ? { timeZone: this.activeTimezone } : {}),
      });
    } catch {
      nowText = now.toLocaleTimeString('pt-BR', {
        hour: '2-digit',
        minute: '2-digit',
      });
    }
    this.badgeClockEl.textContent = nowText;
    this.standbyClockEl.textContent = nowText;
    if (this.slotClockEl) {
      this.slotClockEl.textContent = nowText;
    }
    if (this.slotDateEl) {
      try {
        this.slotDateEl.textContent = now.toLocaleDateString('pt-BR', {
          weekday: 'long',
          day: 'numeric',
          month: 'long',
          ...(this.activeTimezone ? { timeZone: this.activeTimezone } : {}),
        });
      } catch {
        this.slotDateEl.textContent = now.toLocaleDateString('pt-BR', {
          weekday: 'long',
          day: 'numeric',
          month: 'long',
        });
      }
    }
  }

  isInSleepMode(): boolean {
    return this.isSleeping;
  }

  async sampleTrafficBytesDelta(elapsedSec: number): Promise<{
    rxBytes: number;
    txBytes: number;
    peerCount: number;
  }> {
    if (!this.transport || this.status !== 'connected') {
      return { rxBytes: 0, txBytes: 0, peerCount: this.peers.length };
    }
    if (this.transport.collectTrafficBytesDelta) {
      try {
        const delta = await this.transport.collectTrafficBytesDelta();
        return {
          rxBytes: Math.max(0, Math.round(delta.rxBytes)),
          txBytes: Math.max(0, Math.round(delta.txBytes)),
          peerCount: this.peers.length,
        };
      } catch {
        return { rxBytes: 0, txBytes: 0, peerCount: this.peers.length };
      }
    }
    const rates = await this.sampleTrafficRates();
    return {
      rxBytes: Math.round(((rates.inboundKbps * 1000) / 8) * elapsedSec),
      txBytes: Math.round(((rates.outboundKbps * 1000) / 8) * elapsedSec),
      peerCount: rates.peerCount,
    };
  }

  async sampleTrafficRates(): Promise<{
    inboundKbps: number;
    outboundKbps: number;
    peerCount: number;
  }> {
    if (!this.transport || this.status !== 'connected') {
      return { inboundKbps: 0, outboundKbps: 0, peerCount: this.peers.length };
    }
    try {
      const stats = await this.transport.collectStats();
      return {
        inboundKbps: Math.max(0, stats.inboundKbps ?? 0),
        outboundKbps: Math.max(0, stats.outboundKbps ?? 0),
        peerCount: this.peers.length,
      };
    } catch {
      return { inboundKbps: 0, outboundKbps: 0, peerCount: this.peers.length };
    }
  }
}
