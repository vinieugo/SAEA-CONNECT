export class WakeLockManager {
  private sentinel: WakeLockSentinel | null = null;
  private active = false;

  private readonly handleVisibilityChange = () => {
    if (this.active && document.visibilityState === 'visible' && !this.sentinel) {
      void this.acquire();
    }
  };

  async start(): Promise<void> {
    this.active = true;
    document.addEventListener('visibilitychange', this.handleVisibilityChange);
    await this.acquire();
  }

  private async acquire(): Promise<void> {
    if (!this.active || !('wakeLock' in navigator) || !navigator.wakeLock?.request) {
      return;
    }

    try {
      this.sentinel = await navigator.wakeLock.request('screen');
      this.sentinel.addEventListener('release', () => {
        this.sentinel = null;
      });
    } catch {
      // Alguns dispositivos/políticas negam WakeLock sem interação; falha silenciosamente.
      this.sentinel = null;
    }
  }

  async destroy(): Promise<void> {
    this.active = false;
    document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    if (this.sentinel) {
      try {
        await this.sentinel.release();
      } catch {
        // Ignore
      }
      this.sentinel = null;
    }
  }
}
