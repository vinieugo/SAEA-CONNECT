import { AUDIO_CONSTRAINTS, type QualityPreset } from '../config/presets';
import {
  enumerateMediaDevices,
  pickPreferredCamera,
  pickPreferredMicrophone,
  saveDevicePreference,
  type MediaDeviceOption,
} from './devices';

export interface LocalMediaCallbacks {
  onVideoTrackChange?: (track: MediaStreamTrack) => void;
  onDevicesChange?: (devices: {
    cameras: MediaDeviceOption[];
    microphones: MediaDeviceOption[];
    activeCameraId: string | null;
    activeMicId: string | null;
  }) => void;
  onNotice?: (message: string) => void;
}

export class LocalMediaManager {
  private readonly unit: string;
  private readonly unitName: string;
  private readonly demoCamera: boolean;
  private readonly callbacks: LocalMediaCallbacks;

  private preset: QualityPreset;
  private cameraQuery?: string;

  private videoTrack: MediaStreamTrack | null = null;
  private audioTrack: MediaStreamTrack | null = null;
  private activeCameraId: string | null = null;
  private activeCameraLabel = 'Inicializando câmera...';
  private activeMicId: string | null = null;
  private isSimulatedCamera = false;
  private lastMediaError: string | null = null;

  private cameras: MediaDeviceOption[] = [];
  private microphones: MediaDeviceOption[] = [];

  private canvasTimer: number | null = null;
  private deviceChangeTimer: number | null = null;
  private recoveryTimer: number | null = null;
  private destroyed = false;

  private readonly handleDeviceChangeBound = () => {
    if (this.deviceChangeTimer !== null) {
      window.clearTimeout(this.deviceChangeTimer);
    }
    this.deviceChangeTimer = window.setTimeout(() => {
      void this.handleDeviceChange();
    }, 800);
  };

  constructor(options: {
    unit: string;
    unitName: string;
    preset: QualityPreset;
    cameraQuery?: string;
    demoCamera?: boolean;
    callbacks?: LocalMediaCallbacks;
  }) {
    this.unit = options.unit;
    this.unitName = options.unitName;
    this.preset = options.preset;
    this.cameraQuery = options.cameraQuery;
    this.demoCamera = Boolean(options.demoCamera);
    this.callbacks = options.callbacks ?? {};
  }

  async start(): Promise<MediaStreamTrack> {
    if (navigator.mediaDevices?.addEventListener) {
      navigator.mediaDevices.addEventListener('devicechange', this.handleDeviceChangeBound);
    }

    if (this.demoCamera) {
      await this.refreshDeviceList();
      const track = this.startStandbyCanvas('Modo demonstração (?demo=1)');
      return track;
    }

    await this.refreshDeviceList();
    const preferred = pickPreferredCamera(this.cameras, this.unit, this.cameraQuery);
    let track = await this.acquireCameraTrack(preferred?.deviceId || undefined, false, true);

    // Após a permissão inicial ser concedida, os rótulos e deviceIds ficam visíveis:
    // reavalie caso haja uma câmera melhor (ex.: Horion) diferente da capturada inicialmente.
    if (!this.isSimulatedCamera && this.cameras.length > 1) {
      const bestAfterPermission = pickPreferredCamera(
        this.cameras,
        this.unit,
        this.cameraQuery,
      );
      if (
        bestAfterPermission &&
        bestAfterPermission.deviceId &&
        bestAfterPermission.deviceId !== this.activeCameraId
      ) {
        track = await this.acquireCameraTrack(
          bestAfterPermission.deviceId,
          false,
          false,
        );
      }
    }

    return track;
  }

  getVideoTrack(): MediaStreamTrack | null {
    return this.videoTrack;
  }

  getAudioTrack(): MediaStreamTrack | null {
    return this.audioTrack;
  }

  getActiveCameraLabel(): string {
    return this.activeCameraLabel;
  }

  getActiveCameraId(): string | null {
    return this.activeCameraId;
  }

  getActiveMicId(): string | null {
    return this.activeMicId;
  }

  getIsSimulatedCamera(): boolean {
    return this.isSimulatedCamera;
  }

  getLastMediaError(): string | null {
    return this.lastMediaError;
  }

  async refreshDevices(): Promise<void> {
    await this.refreshDeviceList();
  }

  async retryCamera(): Promise<MediaStreamTrack> {
    await this.refreshDeviceList();
    const preferred = pickPreferredCamera(this.cameras, this.unit, this.cameraQuery);
    return this.acquireCameraTrack(preferred?.deviceId || undefined, true, true);
  }

  getAvailableDevices(): {
    cameras: MediaDeviceOption[];
    microphones: MediaDeviceOption[];
  } {
    return {
      cameras: this.cameras,
      microphones: this.microphones,
    };
  }

  getCaptureInfo(): { resolution: string; fps: number } {
    if (!this.videoTrack) {
      return { resolution: `${this.preset.width}×${this.preset.height}`, fps: this.preset.frameRate };
    }
    const settings = this.videoTrack.getSettings();
    const width = settings.width ?? this.preset.width;
    const height = settings.height ?? this.preset.height;
    const fps = Math.round(settings.frameRate ?? this.preset.frameRate);
    return {
      resolution: `${width}×${height}`,
      fps,
    };
  }

  async switchCamera(deviceId: string): Promise<MediaStreamTrack> {
    const track = await this.acquireCameraTrack(deviceId, true);
    const chosen = this.cameras.find((cam) => cam.deviceId === deviceId);
    if (chosen) {
      saveDevicePreference('cam', this.unit, chosen.deviceId, chosen.label);
    }
    return track;
  }

  async applyQualityPreset(nextPreset: QualityPreset): Promise<void> {
    this.preset = nextPreset;

    if (this.isSimulatedCamera) {
      const track = this.startStandbyCanvas(this.activeCameraLabel);
      this.callbacks.onVideoTrackChange?.(track);
      return;
    }

    if (this.videoTrack && this.videoTrack.readyState === 'live') {
      try {
        await this.videoTrack.applyConstraints({
          width: { ideal: nextPreset.width },
          height: { ideal: nextPreset.height },
          frameRate: { ideal: nextPreset.frameRate, max: Math.max(nextPreset.frameRate, 30) },
        });
        return;
      } catch {
        // Fallback: reabre câmera com o novo preset caso o driver UVC não aceite applyConstraints.
      }
    }

    await this.acquireCameraTrack(this.activeCameraId ?? undefined, true);
  }

  async enableAudio(preferredMicId?: string): Promise<MediaStreamTrack> {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('Captura de áudio não suportada neste navegador.');
    }

    this.disableAudio();
    await this.refreshDeviceList();

    const targetMic =
      (preferredMicId
        ? this.microphones.find((m) => m.deviceId === preferredMicId)
        : null) ?? pickPreferredMicrophone(this.microphones, this.unit, this.cameraQuery);

    const audioConstraints: MediaTrackConstraints = {
      ...AUDIO_CONSTRAINTS,
      ...(targetMic?.deviceId ? { deviceId: { ideal: targetMic.deviceId } } : {}),
    };

    const stream = await navigator.mediaDevices.getUserMedia({
      video: false,
      audio: audioConstraints,
    });

    const [track] = stream.getAudioTracks();
    if (!track) {
      throw new Error('Nenhum microfone ativo encontrado.');
    }

    this.audioTrack = track;
    const settings = track.getSettings();
    this.activeMicId = settings.deviceId ?? targetMic?.deviceId ?? null;

    if (this.activeMicId) {
      saveDevicePreference('mic', this.unit, this.activeMicId, track.label || 'Microfone');
    }

    await this.refreshDeviceList();
    return track;
  }

  disableAudio(): void {
    if (this.audioTrack) {
      try {
        this.audioTrack.stop();
      } catch {
        // Ignore stop errors
      }
      this.audioTrack = null;
    }
  }

  suspendForSleep(): void {
    if (this.recoveryTimer !== null) {
      window.clearTimeout(this.recoveryTimer);
      this.recoveryTimer = null;
    }
    this.stopCanvasLoop();
    this.disableAudio();
    if (this.videoTrack) {
      try {
        this.videoTrack.stop();
      } catch {
        // Ignore
      }
      this.videoTrack = null;
    }
  }

  destroy(): void {
    this.destroyed = true;

    if (this.deviceChangeTimer !== null) {
      window.clearTimeout(this.deviceChangeTimer);
      this.deviceChangeTimer = null;
    }
    if (this.recoveryTimer !== null) {
      window.clearTimeout(this.recoveryTimer);
      this.recoveryTimer = null;
    }

    if (navigator.mediaDevices?.removeEventListener) {
      navigator.mediaDevices.removeEventListener('devicechange', this.handleDeviceChangeBound);
    }

    this.stopCanvasLoop();
    this.disableAudio();

    if (this.videoTrack) {
      try {
        this.videoTrack.stop();
      } catch {
        // Ignore
      }
      this.videoTrack = null;
    }
  }

  private async handleDeviceChange(): Promise<void> {
    if (this.destroyed) {
      return;
    }

    await this.refreshDeviceList();

    // Se estava em câmera simulada por desconexão/ocupação e uma câmera real apareceu, tenta recuperar
    if (this.isSimulatedCamera && !this.demoCamera && this.cameras.length > 0) {
      const preferred = pickPreferredCamera(this.cameras, this.unit, this.cameraQuery);
      if (preferred) {
        await this.acquireCameraTrack(preferred.deviceId, true);
      }
    }
  }

  private async refreshDeviceList(): Promise<void> {
    const { cameras, microphones } = await enumerateMediaDevices();
    this.cameras = cameras;
    this.microphones = microphones;
    this.callbacks.onDevicesChange?.({
      cameras,
      microphones,
      activeCameraId: this.activeCameraId,
      activeMicId: this.activeMicId,
    });
  }

  private async acquireCameraTrack(
    deviceId?: string,
    notifyChange = false,
    allowFallbackToAny = true,
  ): Promise<MediaStreamTrack> {
    if (!window.isSecureContext) {
      const reason =
        'A câmera exige contexto seguro (acesse via http://localhost:5173 ou HTTPS).';
      this.lastMediaError = reason;
      console.warn('[SAEA Portal Media]', reason);
      this.callbacks.onNotice?.(reason);
      const fallback = this.startStandbyCanvas(reason);
      await this.refreshDeviceList();
      if (notifyChange) {
        this.callbacks.onVideoTrackChange?.(fallback);
      }
      return fallback;
    }

    if (!navigator.mediaDevices?.getUserMedia) {
      const reason = 'Sem suporte a getUserMedia neste ambiente';
      this.lastMediaError = reason;
      console.warn('[SAEA Portal Media]', reason);
      this.callbacks.onNotice?.(reason);
      const fallback = this.startStandbyCanvas(reason);
      await this.refreshDeviceList();
      if (notifyChange) {
        this.callbacks.onVideoTrackChange?.(fallback);
      }
      return fallback;
    }

    const baseVideo: MediaTrackConstraints = {
      width: { ideal: this.preset.width },
      height: { ideal: this.preset.height },
      frameRate: { ideal: this.preset.frameRate },
    };

    const attempts: Array<MediaTrackConstraints | boolean> = [];
    if (deviceId) {
      attempts.push({ ...baseVideo, deviceId: { exact: deviceId } });
      attempts.push({ deviceId: { exact: deviceId } });
    }
    if (allowFallbackToAny) {
      attempts.push(baseVideo);
      attempts.push(true);
      for (const cam of this.cameras) {
        if (cam.deviceId && cam.deviceId !== deviceId) {
          attempts.push({ deviceId: { exact: cam.deviceId } });
        }
      }
    }

    let stream: MediaStream | null = null;
    let lastError: unknown = null;

    for (const videoConstraint of attempts) {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: videoConstraint,
          audio: false,
        });
        break;
      } catch (err) {
        lastError = err;
        console.warn('[SAEA Portal Media] Tentativa de câmera falhou:', videoConstraint, err);
        const name = err instanceof DOMException ? err.name : '';
        if (name === 'NotAllowedError' || name === 'SecurityError') {
          break;
        }
      }
    }

    if (!stream || stream.getVideoTracks().length === 0) {
      const reason = this.describeMediaError(lastError);
      this.lastMediaError = reason;
      this.callbacks.onNotice?.(reason);
      const fallback = this.startStandbyCanvas(reason);
      await this.refreshDeviceList();
      if (notifyChange) {
        this.callbacks.onVideoTrackChange?.(fallback);
      }
      return fallback;
    }

    this.lastMediaError = null;
    this.stopCanvasLoop();
    const [newTrack] = stream.getVideoTracks();
    this.replaceActiveVideoTrack(newTrack, false);

    const settings = newTrack.getSettings();
    this.activeCameraId = settings.deviceId ?? deviceId ?? null;
    this.activeCameraLabel = newTrack.label || 'Câmera Horion / USB';
    this.isSimulatedCamera = false;

    newTrack.addEventListener('ended', () => {
      if (!this.destroyed && this.videoTrack === newTrack) {
        this.callbacks.onNotice?.('Câmera desconectada; tentando recuperar sinal...');
        this.scheduleCameraRecovery();
      }
    });

    await this.refreshDeviceList();

    if (notifyChange) {
      this.callbacks.onVideoTrackChange?.(newTrack);
    }

    return newTrack;
  }

  private scheduleCameraRecovery(): void {
    if (this.destroyed || this.recoveryTimer !== null) {
      return;
    }
    this.recoveryTimer = window.setTimeout(async () => {
      this.recoveryTimer = null;
      if (this.destroyed) {
        return;
      }
      await this.refreshDeviceList();
      const preferred = pickPreferredCamera(this.cameras, this.unit, this.cameraQuery);
      await this.acquireCameraTrack(preferred?.deviceId, true);
    }, 2000);
  }

  private replaceActiveVideoTrack(nextTrack: MediaStreamTrack, stopOnlyIfDifferent = true): void {
    const prev = this.videoTrack;
    this.videoTrack = nextTrack;

    if (prev && (!stopOnlyIfDifferent || prev !== nextTrack)) {
      try {
        prev.stop();
      } catch {
        // Ignore
      }
    }
  }

  private stopCanvasLoop(): void {
    if (this.canvasTimer !== null) {
      window.clearInterval(this.canvasTimer);
      this.canvasTimer = null;
    }
  }

  private startStandbyCanvas(reasonLabel: string): MediaStreamTrack {
    this.stopCanvasLoop();

    const width = Math.min(this.preset.width, 1280);
    const height = Math.min(this.preset.height, 720);
    const fps = Math.min(this.preset.frameRate, 12);

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;

    const ctx = canvas.getContext('2d');
    let phase = 0;

    const drawFrame = () => {
      if (!ctx) {
        return;
      }
      phase += 0.06;
      const cx = width / 2;
      const cy = height / 2;

      const grad = ctx.createRadialGradient(cx, cy, 40, cx, cy, width * 0.65);
      grad.addColorStop(0, '#0f1b2d');
      grad.addColorStop(1, '#05070a');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, width, height);

      const pulseRadius = Math.min(width, height) * (0.18 + Math.sin(phase) * 0.015);
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.55)';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(cx, cy - 16, pulseRadius, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = 'rgba(52, 211, 153, 0.32)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(cx, cy - 16, pulseRadius + 18, 0, Math.PI * 2);
      ctx.stroke();

      ctx.textAlign = 'center';
      ctx.fillStyle = '#f3f5f8';
      ctx.font = '600 32px system-ui, -apple-system, Segoe UI, sans-serif';
      ctx.fillText(this.unitName, cx, cy - 12);

      ctx.fillStyle = '#94a3b8';
      ctx.font = '400 17px system-ui, -apple-system, Segoe UI, sans-serif';
      ctx.fillText(reasonLabel, cx, cy + 26);

      const now = new Date();
      const timeText = now.toLocaleTimeString('pt-BR', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });
      ctx.fillStyle = 'rgba(148, 163, 184, 0.72)';
      ctx.font = '500 14px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillText(`PORTAL STANDBY · ${timeText}`, cx, height - 34);
    };

    drawFrame();
    this.canvasTimer = window.setInterval(drawFrame, Math.round(1000 / fps));

    const stream = canvas.captureStream(fps);
    const [track] = stream.getVideoTracks();

    this.replaceActiveVideoTrack(track, false);
    this.activeCameraId = null;
    this.activeCameraLabel = `Feed Simulado (${reasonLabel})`;
    this.isSimulatedCamera = true;

    return track;
  }

  private describeMediaError(err: unknown): string {
    if (err instanceof DOMException) {
      if (err.name === 'NotReadableError') {
        return 'Câmera em uso por outro aplicativo ou aba (NotReadableError)';
      }
      if (err.name === 'NotFoundError') {
        return 'Nenhuma câmera física encontrada pelo navegador (NotFoundError)';
      }
      if (err.name === 'NotAllowedError') {
        return 'Permissão de câmera bloqueada pelo navegador (NotAllowedError)';
      }
      if (err.name === 'OverconstrainedError') {
        return 'Resolução não suportada pela câmera (OverconstrainedError)';
      }
      if (err.name === 'SecurityError') {
        return 'Acesso à câmera bloqueado por contexto inseguro (SecurityError)';
      }
      return `Câmera indisponível (${err.name})`;
    }
    return 'Câmera indisponível (fallback ativo)';
  }
}
