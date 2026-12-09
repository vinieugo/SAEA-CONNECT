export interface PresenceDetectorOptions {
  /** Intervalo de amostragem em ms (padrão: 1000ms) */
  sampleIntervalMs?: number;
  /** Limiar de variação de luminância por zona (0-255) para considerar movimento */
  motionThreshold?: number;
  /** Quantas amostras seguidas acima do limiar para acordar (evita falso positivo) */
  triggerSamples?: number;
  /** Tempo sem movimento/presença (ms) para retornar ao modo ambiente econômico */
  idleTimeoutMs?: number;
  onPresenceChange: (present: boolean, activity: number) => void;
}

/**
 * Detector inteligente de presença e atividade de pessoas em câmera local.
 * - Amostra 80x45px a 1 Hz (<1.5% de CPU).
 * - Compensa variações globais de iluminação (nuvens, auto-exposição) antes de medir movimento.
 * - Divide a cena em grade espacial 8x5 (40 zonas) com peso maior nas zonas centrais,
 *   permitindo detectar uma única pessoa ocupando uma fração do corredor.
 * - Mantém modelo lento de fundo (`bgLuma`) para manter presença ativa mesmo quando
 *   alguém está parado interagindo com a tela.
 */
export class PresenceDetector {
  private readonly sampleIntervalMs: number;
  private readonly motionThreshold: number;
  private readonly triggerSamples: number;
  private readonly idleTimeoutMs: number;
  private readonly onPresenceChange: (present: boolean, activity: number) => void;

  private readonly width = 80;
  private readonly height = 45;
  private readonly cols = 8;
  private readonly rows = 5;
  private readonly maxStaticHoldMs = 180_000;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly video: HTMLVideoElement;

  private prevLuma: Uint8Array | null = null;
  private bgLuma: Float32Array | null = null;
  private timer: number | null = null;
  private consecutiveMotion = 0;
  private lastMotionAt = Date.now();
  private lastPresenceHoldAt = Date.now();
  private lastEmittedActivity = 100;
  private lastActivityEmitAt = 0;
  private activity = 100;
  private present = true;
  private paused = false;
  private destroyed = false;

  constructor(options: PresenceDetectorOptions) {
    this.sampleIntervalMs = options.sampleIntervalMs ?? 1000;
    this.motionThreshold = options.motionThreshold ?? 10.5;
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
    this.bgLuma = null;
    this.consecutiveMotion = 0;

    if (!track || isSimulated) {
      this.video.srcObject = null;
      this.activity = 100;
      this.setPresentState(true, 100);
      return;
    }

    this.video.srcObject = new MediaStream([track]);
    void this.video.play().catch(() => {});
    const now = Date.now();
    this.lastMotionAt = now;
    this.lastPresenceHoldAt = now;
    this.activity = 85;
    this.setPresentState(true, 85);

    if (!this.paused) {
      this.startTimer();
    }
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    if (paused) {
      this.stopTimer();
      this.prevLuma = null;
      this.bgLuma = null;
      this.consecutiveMotion = 0;
    } else if (!this.destroyed && this.video.srcObject) {
      const now = Date.now();
      this.lastMotionAt = now;
      this.lastPresenceHoldAt = now;
      this.startTimer();
    }
  }

  isPresent(): boolean {
    return this.present;
  }

  getActivity(): number {
    return this.activity;
  }

  destroy(): void {
    this.destroyed = true;
    this.stopTimer();
    this.prevLuma = null;
    this.bgLuma = null;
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

      const pixelCount = this.width * this.height;
      const current = new Uint8Array(pixelCount);

      for (let i = 0; i < pixelCount; i += 1) {
        const px = i * 4;
        current[i] = (data[px] * 77 + data[px + 1] * 150 + data[px + 2] * 29) >> 8;
      }

      if (!this.prevLuma || !this.bgLuma) {
        this.prevLuma = current;
        this.bgLuma = new Float32Array(current);
        return;
      }

      // 1. Compensação global de iluminação (evita falso positivo por nuvens ou auto-exposição)
      let frameShiftSum = 0;
      let bgShiftSum = 0;
      for (let i = 0; i < pixelCount; i += 1) {
        frameShiftSum += current[i] - this.prevLuma[i];
        bgShiftSum += current[i] - this.bgLuma[i];
      }
      const meanFrameShift = frameShiftSum / pixelCount;
      const meanBgShift = bgShiftSum / pixelCount;

      // 2. Grade espacial 8x5 (40 zonas) com peso maior nas zonas centrais
      const zoneW = this.width / this.cols;
      const zoneH = this.height / this.rows;
      let activeMotionZones = 0;
      let activeForegroundZones = 0;
      let weightedMotionScore = 0;
      let weightTotal = 0;

      for (let zr = 0; zr < this.rows; zr += 1) {
        const y0 = Math.floor(zr * zoneH);
        const y1 = Math.floor((zr + 1) * zoneH);
        const isCenterRow = zr >= 1 && zr <= 3;

        for (let zc = 0; zc < this.cols; zc += 1) {
          const x0 = Math.floor(zc * zoneW);
          const x1 = Math.floor((zc + 1) * zoneW);
          const isCenterCol = zc >= 1 && zc <= 6;
          const weight = isCenterRow && isCenterCol ? 1.4 : 0.85;

          let zoneMotionSum = 0;
          let zoneFgSum = 0;
          let zoneCount = 0;

          for (let y = y0; y < y1; y += 1) {
            const rowOffset = y * this.width;
            for (let x = x0; x < x1; x += 1) {
              const idx = rowOffset + x;
              zoneMotionSum += Math.abs(
                current[idx] - this.prevLuma[idx] - meanFrameShift,
              );
              zoneFgSum += Math.abs(
                current[idx] - this.bgLuma[idx] - meanBgShift,
              );
              zoneCount += 1;
            }
          }

          if (zoneCount === 0) {
            continue;
          }
          const avgZoneMotion = zoneMotionSum / zoneCount;
          const avgZoneFg = zoneFgSum / zoneCount;

          if (avgZoneMotion >= this.motionThreshold) {
            activeMotionZones += 1;
          }
          if (avgZoneFg >= 16) {
            activeForegroundZones += 1;
          }
          weightedMotionScore += avgZoneMotion * weight;
          weightTotal += weight;
        }
      }

      const now = Date.now();
      const normalizedMotion = weightTotal > 0 ? weightedMotionScore / weightTotal : 0;
      const hasMotion = activeMotionZones >= 3 || normalizedMotion >= this.motionThreshold;
      const hasForegroundPerson =
        this.present &&
        activeForegroundZones >= 4 &&
        now - this.lastMotionAt < this.maxStaticHoldMs;

      // 3. Atualiza modelo adaptativo lento de fundo
      const staticElapsed = now - this.lastMotionAt;
      const bgAlpha = !this.present
        ? 0.045
        : staticElapsed > this.maxStaticHoldMs
          ? 0.08
          : 0.004;
      for (let i = 0; i < pixelCount; i += 1) {
        this.bgLuma[i] = this.bgLuma[i] * (1 - bgAlpha) + current[i] * bgAlpha;
      }
      this.prevLuma = current;

      // 4. Score contínuo de atividade (0-100) suavizado
      const motionRatio = Math.min(1, activeMotionZones / 16);
      const fgRatio = this.present ? Math.min(0.45, activeForegroundZones / 24) : 0;
      const rawActivity = Math.round(
        Math.min(100, Math.max(motionRatio * 100, fgRatio * 100)),
      );
      this.activity = Math.round(this.activity * 0.55 + rawActivity * 0.45);

      if (hasMotion) {
        this.lastMotionAt = now;
        this.lastPresenceHoldAt = now;
        this.consecutiveMotion += 1;
        if (!this.present && this.consecutiveMotion >= this.triggerSamples) {
          this.setPresentState(true, Math.max(45, this.activity));
          return;
        }
      } else {
        this.consecutiveMotion = 0;
        if (hasForegroundPerson) {
          this.lastPresenceHoldAt = now;
        }
        if (this.present && now - this.lastPresenceHoldAt >= this.idleTimeoutMs) {
          this.activity = Math.min(this.activity, 10);
          this.setPresentState(false, 0);
          return;
        }
      }

      if (
        this.present &&
        now - this.lastActivityEmitAt >= 4000 &&
        Math.abs(this.activity - this.lastEmittedActivity) >= 18
      ) {
        this.lastEmittedActivity = this.activity;
        this.lastActivityEmitAt = now;
        this.onPresenceChange(true, this.activity);
      }
    } catch {
      // Ignore transient frame read errors
    }
  }

  private setPresentState(next: boolean, activity: number): void {
    const cleanActivity = Math.max(0, Math.min(100, Math.round(activity)));
    if (this.present === next) {
      return;
    }
    this.present = next;
    this.lastEmittedActivity = cleanActivity;
    this.lastActivityEmitAt = Date.now();
    this.onPresenceChange(next, cleanActivity);
  }
}
