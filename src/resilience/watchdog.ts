import type { ConnectionStatus } from '../types/portal';

export interface WatchdogCallbacks {
  onNetworkOffline: () => void;
  onNetworkOnline: () => void;
  onStallDetected: () => void;
}

export interface PeerPlaybackSample {
  id: string;
  hasRemoteVideo: boolean;
  isPlaying: boolean;
  totalVideoFrames: number;
}

interface PeerPlaybackState {
  lastFrames: number;
  lastProgressAt: number;
  observedFrames: boolean;
}

export class PortalWatchdog {
  private readonly callbacks: WatchdogCallbacks;
  private readonly peerStates = new Map<string, PeerPlaybackState>();
  private stallTriggered = false;
  private consecutiveStalls = 0;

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
    this.peerStates.clear();
    this.stallTriggered = false;
    if (resetCooldown) {
      this.consecutiveStalls = 0;
    }
  }

  reportPlaybackSample(params: {
    status: ConnectionStatus;
    peers: PeerPlaybackSample[];
  }): void {
    const { status, peers } = params;

    if (status !== 'connected' || !navigator.onLine) {
      this.resetStall(false);
      return;
    }

    const activePeers = peers.filter((p) => p.hasRemoteVideo);
    if (activePeers.length === 0) {
      this.resetStall(false);
      return;
    }

    const activeIds = new Set(activePeers.map((p) => p.id));
    for (const key of this.peerStates.keys()) {
      if (!activeIds.has(key)) {
        this.peerStates.delete(key);
      }
    }

    const now = Date.now();
    let anyStalled = false;
    let allProgressed = true;

    for (const peer of activePeers) {
      let state = this.peerStates.get(peer.id);
      if (!state) {
        state = {
          lastFrames: peer.totalVideoFrames,
          lastProgressAt: now,
          observedFrames: peer.totalVideoFrames > 0,
        };
        this.peerStates.set(peer.id, state);
        allProgressed = false;
        continue;
      }

      if (peer.isPlaying && peer.totalVideoFrames > state.lastFrames) {
        if (peer.totalVideoFrames > 0) {
          state.observedFrames = true;
        }
        state.lastFrames = peer.totalVideoFrames;
        state.lastProgressAt = now;
        continue;
      }

      allProgressed = false;
      const baseMs = state.observedFrames ? 45_000 : 35_000;
      const thresholdMs = Math.min(120_000, baseMs + this.consecutiveStalls * 25_000);
      if (now - state.lastProgressAt > thresholdMs) {
        anyStalled = true;
      }
    }

    if (allProgressed) {
      this.stallTriggered = false;
      this.consecutiveStalls = 0;
      return;
    }

    if (anyStalled && !this.stallTriggered) {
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
