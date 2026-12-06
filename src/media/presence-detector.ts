export interface PresenceDetectorOptions {
  /** Intervalo de amostragem em ms (padrão: 1000ms) */
  sampleIntervalMs?: number;
  /** Limiar médio de variação de luminância (0-255) para considerar movimento */
  motionThreshold?: number;
  /** Quantas amostras seguidas acima do limiar para acordar (evita falso positivo) */
  triggerSamples?: number;
  /** Tempo sem movimento (ms) para retornar ao modo ambiente econômico */
  idleTimeoutMs?: number;
  onPresenceChange: (present: boolean) => void;
}

/**
 * Detector ultraleve de presença/movimento em câmera local.
 * Amostra 64x36px a 1Hz em canvas offscreen (~576 pixels/s), consumindo <1% de CPU.
 */
export class PresenceDetector {
  private readonly sampleIntervalMs: number;
  private readonly motionThreshold: number;
  private readonly triggerSamples: number;
  private readonly idleTimeoutMs: number;
  private readonly onPresenceChange: (present: boolean) => void;

  private readonly width = 64;
  private readonly height = 36;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly video: HTMLVideoElement;

  private prevLuma: Uint8Array | null = null;
  private timer: number | null = null;
  private consecutiveMotion = 0;
  private lastMotionAt = Date.now();
  private present = true;
  private paused = false;
  private destroyed = false;

  constructor(options: PresenceDetectorOptions) {
    this.sampleIntervalMs = options.sampleIntervalMs ?? 1000;
    this.motionThreshold = options.motionThreshold ?? 9.5;
    this.triggerSamples = options.triggerSamples ?? 2;
    this.idleTimeoutMs = options.idleTimeoutMs ?? 25_000;
    this.onPresenceChange = options.onPresenceChange;

    this.canvas = document.createElement('canvas');
    this.canvas.width = this.width;
    this.canvas.height = this.height;
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });

    this.video = document.createElement('video');
    this.video.muted = true;
    this.video.playsInline = true;
    this.video.autoplay = true;
  }

  setTrack(track: MediaStreamTrack | null, isSimulated = false): void {
    if (this.destroyed) {
      return;
    }

    this.stopTimer();
    this.prevLuma = null;
    this.consecutiveMotion = 0;

    if (!track || isSimulated) {
      this.video.srcObject = null;
      this.setPresentState(true);
      return;
    }

    this.video.srcObject = new MediaStream([track]);
    void this.video.play().catch(() => {});
    this.lastMotionAt = Date.now();
    this.setPresentState(true);

    if (!this.paused) {
      this.startTimer();
    }
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    if (paused) {
      this.stopTimer();
      this.prevLuma = null;
      this.consecutiveMotion = 0;
    } else if (!this.destroyed && this.video.srcObject) {
      this.lastMotionAt = Date.now();
      this.startTimer();
    }
  }

  isPresent(): boolean {
    return this.present;
  }

  destroy(): void {
    this.destroyed = true;
    this.stopTimer();
    this.prevLuma = null;
    this.video.srcObject = null;
  }

  private startTimer(): void {
    this.stopTimer();
    this.timer = window.setInterval(() => {
      this.sampleFrame();
    }, this.sampleIntervalMs);
  }

  private stopTimer(): void {
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
  }

  private sampleFrame(): void {
    if (
      this.destroyed ||
      this.paused ||
      !this.ctx ||
      document.visibilityState === 'hidden' ||
      this.video.readyState < 2 ||
      this.video.videoWidth === 0
    ) {
      return;
    }

    try {
      this.ctx.drawImage(this.video, 0, 0, this.width, this.height);
      const { data } = this.ctx.getImageData(0, 0, this.width, this.height);

      // Amostra 1 a cada 2 pixels para reduzir ainda mais o custo de CPU
      const sampleCount = Math.floor((this.width * this.height) / 2);
      const current = new Uint8Array(sampleCount);
      let diffSum = 0;

      for (let i = 0; i < sampleCount; i += 1) {
        const px = i * 8; // 2 pixels * 4 canais RGBA
        const luma = (data[px] * 77 + data[px + 1] * 150 + data[px + 2] * 29) >> 8;
        current[i] = luma;
        if (this.prevLuma) {
          diffSum += Math.abs(luma - this.prevLuma[i]);
        }
      }

      const hadPrev = this.prevLuma !== null;
      this.prevLuma = current;

      if (!hadPrev) {
        return;
      }

      const avgDelta = diffSum / sampleCount;
      const now = Date.now();

      if (avgDelta >= this.motionThreshold) {
        this.lastMotionAt = now;
        this.consecutiveMotion += 1;
        if (!this.present && this.consecutiveMotion >= this.triggerSamples) {
          this.setPresentState(true);
        }
      } else {
        this.consecutiveMotion = 0;
        if (this.present && now - this.lastMotionAt >= this.idleTimeoutMs) {
          this.setPresentState(false);
        }
      }
    } catch {
      // Ignore transient frame read errors
    }
  }

  private setPresentState(next: boolean): void {
    if (this.present === next) {
      return;
    }
    this.present = next;
    this.onPresenceChange(next);
  }
}
