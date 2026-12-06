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

  resetStall(): void {
    this.lastDecodedFrames = -1;
    this.lastProgressAt = Date.now();
    this.stallTriggered = false;
  }

  reportPlaybackSample(params: {
    status: ConnectionStatus;
    hasRemoteVideo: boolean;
    totalVideoFrames: number;
  }): void {
    const { status, hasRemoteVideo, totalVideoFrames } = params;

    if (status !== 'connected' || !hasRemoteVideo || !navigator.onLine) {
      this.resetStall();
      return;
    }

    const now = Date.now();
    if (totalVideoFrames > this.lastDecodedFrames) {
      this.lastDecodedFrames = totalVideoFrames;
      this.lastProgressAt = now;
      this.stallTriggered = false;
      return;
    }

    if (!this.stallTriggered && now - this.lastProgressAt > 15_000) {
      this.stallTriggered = true;
      this.callbacks.onStallDetected();
    }
  }

  destroy(): void {
    window.removeEventListener('online', this.handleOnline);
    window.removeEventListener('offline', this.handleOffline);
  }
}
