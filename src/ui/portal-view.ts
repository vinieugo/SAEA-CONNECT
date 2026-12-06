import { fetchChannelDirectory, formatUnitLabel, resolveRoomName } from '../config/channels';
import { getQualityPreset } from '../config/presets';
import { buildPortalUrl } from '../config/url-params';
import { LocalMediaManager } from '../media/local-media';
import { ReconnectBackoff } from '../resilience/backoff';
import { WakeLockManager } from '../resilience/wake-lock';
import { PortalWatchdog } from '../resilience/watchdog';
import {
  createPortalTransport,
  fetchServerConfig,
  resolveTransportKind,
} from '../transport/factory';
import type { PortalTransport } from '../transport/types';
import type {
  ConnectionStatus,
  DiagnosticsSnapshot,
  FitMode,
  PortalConfig,
  PortalMode,
  QualityPresetId,
  RemotePeerFeed,
  ServerPublicConfig,
} from '../types/portal';
import { ControlsHud } from './controls-hud';
import { DiagnosticsPanel } from './diagnostics-panel';
import { ICONS } from './icons';

interface TileEntry {
  tile: HTMLElement;
  video: HTMLVideoElement;
  label: HTMLElement;
  trackSignature: string;
}

export class PortalView {
  private readonly host: HTMLElement;
  private readonly config: PortalConfig;
  private readonly wakeLock = new WakeLockManager();
  private readonly backoff = new ReconnectBackoff(1000, 30_000, 2);
  private readonly tiles = new Map<string, TileEntry>();

  private rootEl!: HTMLElement;
  private stageEl!: HTMLElement;
  private gridEl!: HTMLElement;
  private standbyEl!: HTMLElement;
  private standbyTitleEl!: HTMLElement;
  private standbySubEl!: HTMLElement;
  private standbyClockEl!: HTMLElement;
  private standbyRetryBtn!: HTMLButtonElement;
  private badgeDotEl!: HTMLElement;
  private badgeTextEl!: HTMLElement;
  private badgeClockEl!: HTMLElement;
  private statusPillEl!: HTMLElement;
  private progressWrapEl!: HTMLElement;
  private progressBarEl!: HTMLElement;
  private pipEl!: HTMLElement;
  private pipVideoEl!: HTMLVideoElement;

  private hud!: ControlsHud;
  private diagnostics!: DiagnosticsPanel;
  private localMedia!: LocalMediaManager;
  private watchdog!: PortalWatchdog;
  private serverConfig: ServerPublicConfig | null = null;
  private transport: PortalTransport | null = null;

  private roomName = '';
  private status: ConnectionStatus = 'initializing';
  private peers: RemotePeerFeed[] = [];
  private audioEnabled = false;
  private pipVisible = false;
  private cinemaMode = false;
  private reconnectCount = 0;

  private spotlightIndex = 0;
  private carouselElapsedMs = 0;
  private autoMuteRemaining = 0;

  private telemetryTimer: number | null = null;
  private reconnectTimer: number | null = null;
  private countdownTimer: number | null = null;
  private autoMuteTimer: number | null = null;
  private noticeTimer: number | null = null;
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
      return;
    }

    if (isFormControl || event.ctrlKey || event.metaKey || event.altKey) {
      return;
    }

    const key = event.key.toLowerCase();
    if (key === 'm') {
      event.preventDefault();
      void this.toggleAudio();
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
    }
  };

  private readonly handleFullscreenChange = () => {
    this.hud?.setFullscreenState(Boolean(document.fullscreenElement));
  };

  private readonly handleBeforeUnload = () => {
    this.destroy();
  };

  constructor(host: HTMLElement, config: PortalConfig) {
    this.host = host;
    this.config = { ...config };
  }

  async mount(): Promise<void> {
    this.roomName = resolveRoomName(this.config);
    this.buildDom();

    document.addEventListener('keydown', this.handleKeyDown);
    document.addEventListener('fullscreenchange', this.handleFullscreenChange);
    window.addEventListener('beforeunload', this.handleBeforeUnload);

    void this.wakeLock.start();

    this.watchdog = new PortalWatchdog({
      onNetworkOffline: () => {
        this.clearReconnectTimers();
        this.setStatus('offline', 'Sem conexão de rede');
        this.showStatusPill('Sem conexão com a rede — aguardando retorno...', 'warn');
      },
      onNetworkOnline: () => {
        this.backoff.reset();
        this.hideStatusPill();
        void this.triggerManualReconnect();
      },
      onStallDetected: () => {
        this.showStatusPill('Fluxo de vídeo congelado — restabelecendo conexão...', 'warn');
        void this.triggerManualReconnect();
      },
    });
    this.watchdog.start();

    this.startTelemetryLoop();

    // Carrega catálogo opcional e configuração pública em paralelo
    const [serverCfg, directory] = await Promise.all([
      fetchServerConfig(),
      fetchChannelDirectory(),
    ]);
    if (this.destroyed) {
      return;
    }

    this.serverConfig = serverCfg;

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

    const preset = getQualityPreset(this.config.quality);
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
          void this.transport?.publishVideoTrack(track, getQualityPreset(this.config.quality));
        },
        onDevicesChange: (devices) => {
          this.hud.updateDevices(devices);
        },
        onNotice: (msg) => {
          this.showStatusPill(msg, 'info', 4500);
        },
      },
    });

    this.setStatus('initializing', 'Inicializando câmera local...');
    const videoTrack = await this.localMedia.start();
    if (this.destroyed) {
      return;
    }

    this.updatePipPreview(videoTrack);
    this.syncCameraStatusUi();
    await this.connectTransport();
  }

  destroy(): void {
    if (this.destroyed) {
      return;
    }
    this.destroyed = true;

    this.clearReconnectTimers();
    this.stopAutoMuteTimer();

    if (this.telemetryTimer !== null) {
      window.clearInterval(this.telemetryTimer);
      this.telemetryTimer = null;
    }
    if (this.noticeTimer !== null) {
      window.clearTimeout(this.noticeTimer);
      this.noticeTimer = null;
    }

    document.removeEventListener('keydown', this.handleKeyDown);
    document.removeEventListener('fullscreenchange', this.handleFullscreenChange);
    window.removeEventListener('beforeunload', this.handleBeforeUnload);

    this.watchdog?.destroy();
    void this.wakeLock.destroy();
    void this.transport?.disconnect();
    this.localMedia?.destroy();
    this.hud?.destroy();
    this.diagnostics?.destroy();
    this.tiles.clear();
  }

  private buildDom(): void {
    this.host.innerHTML = '';

    this.rootEl = document.createElement('main');
    this.rootEl.className = 'portal-root';

    this.stageEl = document.createElement('section');
    this.stageEl.className = 'portal-stage';
    this.stageEl.dataset.fit = this.config.fitMode;

    this.gridEl = document.createElement('div');
    this.gridEl.className = 'portal-grid';
    this.gridEl.dataset.count = '0';

    // Tela Standby minimalista (estilo portal visual contínuo)
    this.standbyEl = document.createElement('div');
    this.standbyEl.className = 'portal-standby';

    const ringWrap = document.createElement('div');
    ringWrap.className = 'portal-ring-wrap';
    const ringInner = document.createElement('div');
    ringInner.className = 'portal-ring';
    const ringOuter = document.createElement('div');
    ringOuter.className = 'portal-ring portal-ring--outer';
    const ringCore = document.createElement('div');
    ringCore.className = 'portal-ring-core';
    ringWrap.append(ringOuter, ringInner, ringCore);

    const eyebrow = document.createElement('div');
    eyebrow.className = 'portal-standby-eyebrow';
    eyebrow.textContent = 'Portal Escolar Vivo';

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
      ringWrap,
      eyebrow,
      this.standbyTitleEl,
      this.standbySubEl,
      this.standbyClockEl,
      this.standbyRetryBtn,
    );

    // Barra de progresso discreta do rodízio
    this.progressWrapEl = document.createElement('div');
    this.progressWrapEl.className = 'portal-carousel-progress';
    this.progressBarEl = document.createElement('div');
    this.progressBarEl.className = 'portal-carousel-progress-bar';
    this.progressWrapEl.appendChild(this.progressBarEl);

    // Badge discreta no canto inferior esquerdo
    const badge = document.createElement('div');
    badge.className = 'portal-identity-badge';
    this.badgeDotEl = document.createElement('span');
    this.badgeDotEl.className = 'portal-live-dot';
    this.badgeDotEl.dataset.state = 'waiting';
    this.badgeTextEl = document.createElement('span');
    this.badgeClockEl = document.createElement('span');
    this.badgeClockEl.className = 'portal-badge-clock';
    badge.append(this.badgeDotEl, this.badgeTextEl, this.badgeClockEl);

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

    this.stageEl.append(this.gridEl, this.standbyEl, this.progressWrapEl);
    this.rootEl.append(
      this.stageEl,
      badge,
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
      callbacks: {
        onToggleAudio: () => {
          void this.toggleAudio();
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
    this.updateStandbyCopy();
    this.updateIdentityBadge();
    this.updateClockDisplay();
  }

  private async connectTransport(): Promise<void> {
    if (this.destroyed || !this.serverConfig) {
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

    if (this.transport) {
      try {
        await this.transport.disconnect();
      } catch {
        // Ignore
      }
      this.transport = null;
    }

    const transport = createPortalTransport(this.config, this.serverConfig, {
      onStatusChange: (nextStatus, detail) => {
        if (this.destroyed) {
          return;
        }
        this.setStatus(nextStatus, detail);
        if (nextStatus === 'connected') {
          this.backoff.reset();
          this.hideStatusPill();
          this.gridEl.classList.remove('is-reconnecting');
        } else if (nextStatus === 'reconnecting') {
          this.gridEl.classList.add('is-reconnecting');
          this.showStatusPill(detail || 'Reconectando ao portal...', 'warn');
        } else if (nextStatus === 'error') {
          this.showStatusPill(detail || 'Falha na conexão do portal', 'error');
        }
      },
      onPeersChange: (nextPeers) => {
        if (this.destroyed) {
          return;
        }
        this.peers = nextPeers;
        this.renderPeers();
      },
      onError: (msg) => {
        if (!this.destroyed) {
          this.scheduleReconnect(msg);
        }
      },
    });

    this.transport = transport;
    this.setStatus('connecting', 'Conectando ao portal...');

    try {
      await transport.connect({
        config: this.config,
        roomName: this.roomName,
        videoTrack,
        audioTrack: this.audioEnabled ? this.localMedia.getAudioTrack() : null,
        preset: getQualityPreset(this.config.quality),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erro ao conectar ao portal.';
      this.scheduleReconnect(msg);
    }
  }

  private scheduleReconnect(reason?: string): void {
    if (this.destroyed || this.reconnectTimer !== null) {
      return;
    }
    if (!navigator.onLine) {
      this.setStatus('offline', 'Sem conexão de rede');
      return;
    }

    this.reconnectCount += 1;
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
    this.clearReconnectTimers();
    this.backoff.reset();
    this.reconnectCount += 1;
    this.watchdog.resetStall();
    await this.connectTransport();
  }

  private renderPeers(): void {
    const activeIds = new Set(this.peers.map((p) => p.id));

    for (const [peerId, entry] of this.tiles.entries()) {
      if (!activeIds.has(peerId)) {
        entry.video.srcObject = null;
        entry.tile.remove();
        this.tiles.delete(peerId);
      }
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
        video.muted = !this.audioEnabled;

        const label = document.createElement('span');
        label.className = 'portal-tile-label';

        tile.append(video, label);
        this.gridEl.appendChild(tile);

        entry = { tile, video, label, trackSignature: '' };
        this.tiles.set(peer.id, entry);
      }

      entry.label.textContent = peer.name;
      entry.video.muted = !this.audioEnabled;

      const sig = `${peer.videoTrack?.id ?? 'none'}:${peer.audioTrack?.id ?? 'none'}`;
      if (entry.trackSignature !== sig) {
        entry.trackSignature = sig;
        entry.video.srcObject = peer.stream;
        void entry.video.play().catch(() => {
          // Navegador pode exigir interação se desmutado antes da hora; como inicia mudo, autoplay funciona.
        });
      }
    }

    const count = Math.min(this.peers.length, 6);
    this.gridEl.dataset.count = String(count);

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
      for (const entry of this.tiles.values()) {
        entry.tile.classList.remove('is-spotlight');
      }
      this.progressBarEl.style.width = '0%';
    }

    const hasRemoteStream = this.peers.some((p) => p.hasVideo || p.stream !== null);
    this.standbyEl.classList.toggle('is-hidden', hasRemoteStream);

    this.updateStandbyCopy();
    this.updateIdentityBadge();
  }

  private applyCarouselSpotlight(): void {
    const activePeer = this.peers[this.spotlightIndex];
    for (const [peerId, entry] of this.tiles.entries()) {
      entry.tile.classList.toggle('is-spotlight', Boolean(activePeer && peerId === activePeer.id));
    }
    this.updateIdentityBadge();
  }

  private updateStandbyCopy(): void {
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
    } else if (this.peers.length > 0) {
      dotState = 'live';
    }

    this.badgeDotEl.dataset.state = dotState;

    if (this.peers.length === 1) {
      this.badgeTextEl.textContent = this.peers[0].name;
    } else if (this.peers.length > 1) {
      const activePeer = this.peers[this.spotlightIndex] ?? this.peers[0];
      if (this.config.mode === 'grid' && this.config.rotateSeconds > 0) {
        this.badgeTextEl.textContent = `${activePeer.name} (${this.spotlightIndex + 1}/${this.peers.length})`;
      } else {
        this.badgeTextEl.textContent = `${this.peers.length} unidades conectadas`;
      }
    } else if (this.config.peerName) {
      this.badgeTextEl.textContent = `${this.config.unitName} ↔ ${this.config.peerName}`;
    } else {
      this.badgeTextEl.textContent = this.config.unitName;
    }
  }

  private setStatus(status: ConnectionStatus, detail?: string): void {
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
  ): void {
    if (this.noticeTimer !== null) {
      window.clearTimeout(this.noticeTimer);
      this.noticeTimer = null;
    }
    this.statusPillEl.textContent = message;
    this.statusPillEl.dataset.tone = tone;
    this.statusPillEl.classList.add('is-visible');

    if (autoHideMs > 0) {
      this.noticeTimer = window.setTimeout(() => {
        this.hideStatusPill();
      }, autoHideMs);
    }
  }

  private hideStatusPill(): void {
    this.statusPillEl.classList.remove('is-visible');
  }

  private updatePipPreview(track: MediaStreamTrack): void {
    this.pipVideoEl.srcObject = new MediaStream([track]);
    void this.pipVideoEl.play().catch(() => {});
  }

  private async toggleAudio(): Promise<void> {
    if (!this.audioEnabled) {
      try {
        const micTrack = await this.localMedia.enableAudio();
        await this.transport?.setAudioTrack(micTrack);
        this.audioEnabled = true;

        for (const entry of this.tiles.values()) {
          entry.video.muted = false;
          void entry.video.play().catch(() => {});
        }

        if (this.config.autoMuteSeconds > 0) {
          this.startAutoMuteTimer(this.config.autoMuteSeconds);
        } else {
          this.hud.setAudioState(true);
        }
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : 'Não foi possível ativar o microfone.';
        this.showStatusPill(msg, 'error', 4000);
      }
      return;
    }

    this.disablePortalAudio();
  }

  private disablePortalAudio(): void {
    this.stopAutoMuteTimer();
    this.audioEnabled = false;
    this.localMedia.disableAudio();
    void this.transport?.setAudioTrack(null);

    for (const entry of this.tiles.values()) {
      entry.video.muted = true;
    }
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
  }

  private toggleCinema(): void {
    this.cinemaMode = !this.cinemaMode;
    this.rootEl.classList.toggle('is-cinema', this.cinemaMode);
    this.hud.setCinemaState(this.cinemaMode);
  }

  private async handleCameraSwitch(deviceId: string): Promise<void> {
    try {
      const nextTrack = await this.localMedia.switchCamera(deviceId);
      this.updatePipPreview(nextTrack);
      this.syncCameraStatusUi();
      await this.transport?.publishVideoTrack(nextTrack, getQualityPreset(this.config.quality));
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
    await this.transport?.publishVideoTrack(nextTrack, getQualityPreset(this.config.quality));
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
    this.standbyRetryBtn.hidden = !(isFallback && !this.config.demoCamera);
  }

  private async handleMicSwitch(deviceId: string): Promise<void> {
    if (!this.audioEnabled) {
      return;
    }
    try {
      const nextMic = await this.localMedia.enableAudio(deviceId);
      await this.transport?.setAudioTrack(nextMic);
    } catch {
      this.showStatusPill('Falha ao alternar microfone.', 'error', 3500);
    }
  }

  private async handleQualityChange(quality: QualityPresetId): Promise<void> {
    this.config.quality = quality;
    const preset = getQualityPreset(quality);
    await this.localMedia.applyQualityPreset(preset);
    const track = this.localMedia.getVideoTrack();
    if (track) {
      await this.transport?.publishVideoTrack(track, preset);
    }
    this.syncUrlSilently();
  }

  private handleModeChange(mode: PortalMode, rotateSeconds: number): void {
    this.config.mode = mode;
    this.config.rotateSeconds = rotateSeconds;
    this.carouselElapsedMs = 0;
    this.spotlightIndex = 0;
    this.renderPeers();
    this.syncUrlSilently();
  }

  private handleFitChange(fit: FitMode): void {
    this.config.fitMode = fit;
    this.stageEl.dataset.fit = fit;
    this.syncUrlSilently();
  }

  private syncUrlSilently(): void {
    try {
      const nextUrl = buildPortalUrl(window.location.origin, this.config);
      window.history.replaceState(null, '', nextUrl);
    } catch {
      // Ignore in restricted history contexts
    }
  }

  private startTelemetryLoop(): void {
    this.telemetryTimer = window.setInterval(() => {
      if (this.destroyed) {
        return;
      }

      this.updateClockDisplay();

      // Atualiza rotação automática do modo rodízio
      if (
        this.config.mode === 'grid' &&
        this.config.rotateSeconds > 0 &&
        this.peers.length > 1
      ) {
        this.carouselElapsedMs += 1000;
        const durationMs = this.config.rotateSeconds * 1000;
        const pct = Math.min(100, (this.carouselElapsedMs / durationMs) * 100);
        this.progressBarEl.style.width = `${pct}%`;

        if (this.carouselElapsedMs >= durationMs) {
          this.carouselElapsedMs = 0;
          this.spotlightIndex = (this.spotlightIndex + 1) % this.peers.length;
          this.applyCarouselSpotlight();
        }
      }

      // Monitora congelamento de vídeo remoto para recuperação automática
      let totalFrames = 0;
      let hasRemoteVideo = false;
      for (const entry of this.tiles.values()) {
        if (entry.video.srcObject) {
          hasRemoteVideo = true;
          const q = entry.video.getVideoPlaybackQuality?.();
          if (q) {
            totalFrames += q.totalVideoFrames;
          }
        }
      }
      this.watchdog.reportPlaybackSample({
        status: this.status,
        hasRemoteVideo,
        totalVideoFrames: totalFrames,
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
      updatedAt: Date.now(),
    };

    this.diagnostics.update(snapshot);
  }

  private updateClockDisplay(): void {
    const nowText = new Date().toLocaleTimeString('pt-BR', {
      hour: '2-digit',
      minute: '2-digit',
    });
    this.badgeClockEl.textContent = nowText;
    this.standbyClockEl.textContent = nowText;
  }
}
