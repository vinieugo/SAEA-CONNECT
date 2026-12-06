export class ReconnectBackoff {
  private readonly baseMs: number;
  private readonly maxMs: number;
  private readonly factor: number;
  private attemptCount = 0;

  constructor(baseMs = 1000, maxMs = 30_000, factor = 2) {
    this.baseMs = baseMs;
    this.maxMs = maxMs;
    this.factor = factor;
  }

  get attempts(): number {
    return this.attemptCount;
  }

  nextDelayMs(): number {
    const raw = Math.min(this.baseMs * Math.pow(this.factor, this.attemptCount), this.maxMs);
    this.attemptCount += 1;
    // Jitter de +/-20% para evitar rajadas simultâneas após queda de rede escolar
    const jitter = raw * 0.2 * (Math.random() * 2 - 1);
    return Math.max(500, Math.round(raw + jitter));
  }

  reset(): void {
    this.attemptCount = 0;
  }
}
