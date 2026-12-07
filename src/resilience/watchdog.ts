import type { ConnectionStatus } from '../types/portal';

export interface WatchdogCallbacks {
  onNetworkOffline: () => void;
  onNetworkOnline: () => void;
  onStallDetected: () => void;
}

export class PortalWatchdog {
  private readonly callbacks: WatchdogCallbacks;
  private lastDecodedFrames = -1;
  private lastProgressAt = Date.now();
  private stallTriggered = false;
  private consecutiveStalls = 0;
  private observedPlaybackFrames = false;

  private readonly handleOnline = () => {
    this.resetStall();
    this.callbacks.onNetworkOnline();
  };

  private readonly handleOffline = () => {
    this.resetStall();
    this.callbacks.onNetworkOffline();
  };

  constructor(callbacks: WatchdogCallbacks) {
    this.callbacks = callbacks;
  }

  start(): void {
    window.addEventListener('online', this.handleOnline);
    window.addEventListener('offline', this.handleOffline);
  }

  resetStall(resetCooldown = true): void {
    this.lastDecodedFrames = -1;
    this.lastProgressAt = Date.now();
    this.stallTriggered = false;
    if (resetCooldown) {
      this.consecutiveStalls = 0;
      this.observedPlaybackFrames = false;
    }
  }

  reportPlaybackSample(params: {
    status: ConnectionStatus;
    hasRemoteVideo: boolean;
    isPlaying: boolean;
    totalVideoFrames: number;
  }): void {
    const { status, hasRemoteVideo, isPlaying, totalVideoFrames } = params;

    if (status !== 'connected' || !hasRemoteVideo || !isPlaying || !navigator.onLine) {
      this.resetStall(false);
      return;
    }

    const now = Date.now();
    if (totalVideoFrames === 0 && !this.observedPlaybackFrames) {
      this.lastProgressAt = now;
      return;
    }

    if (totalVideoFrames > this.lastDecodedFrames) {
      if (totalVideoFrames > 0) {
        this.observedPlaybackFrames = true;
      }
      this.lastDecodedFrames = totalVideoFrames;
      this.lastProgressAt = now;
      this.stallTriggered = false;
      this.consecutiveStalls = 0;
      return;
    }

    const thresholdMs = Math.min(120_000, 45_000 + this.consecutiveStalls * 25_000);
    if (!this.stallTriggered && now - this.lastProgressAt > thresholdMs) {
      this.stallTriggered = true;
      this.consecutiveStalls += 1;
      this.callbacks.onStallDetected();
    }
  }

  destroy(): void {
    window.removeEventListener('online', this.handleOnline);
    window.removeEventListener('offline', this.handleOffline);
  }
}
