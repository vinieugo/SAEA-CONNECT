import type { QualityPreset } from '../config/presets';
import type {
  ConnectionStatus,
  DiagnosticsSnapshot,
  PortalConfig,
  PortalSignal,
  RemotePeerFeed,
  ResolvedTransport,
} from '../types/portal';

export interface TransportEvents {
  onStatusChange: (status: ConnectionStatus, detail?: string) => void;
  onPeersChange: (peers: RemotePeerFeed[]) => void;
  onError: (message: string) => void;
  onSignal?: (signal: PortalSignal) => void;
}

export interface TransportConnectInput {
  config: PortalConfig;
  roomName: string;
  videoTrack: MediaStreamTrack | null;
  audioTrack: MediaStreamTrack | null;
  preset: QualityPreset;
  isSimulatedCamera?: boolean;
}

export interface PortalTransport {
  readonly kind: ResolvedTransport;
  connect(input: TransportConnectInput): Promise<void>;
  disconnect(): Promise<void>;
  publishVideoTrack(
    track: MediaStreamTrack | null,
    preset: QualityPreset,
    options?: { isSimulated?: boolean },
  ): Promise<void>;
  setAudioTrack(track: MediaStreamTrack | null): Promise<void>;
  collectStats(): Promise<Partial<DiagnosticsSnapshot>>;
  collectTrafficBytesDelta?(): Promise<{ rxBytes: number; txBytes: number }>;
  getPeers(): RemotePeerFeed[];
  attachPeerMedia?(
    peerId: string,
    videoEl: HTMLVideoElement,
    audioEl: HTMLAudioElement,
  ): boolean;
  detachPeerMedia?(
    peerId: string,
    videoEl: HTMLVideoElement,
    audioEl: HTMLAudioElement,
  ): void;
  setPeerVideoVisible?(
    peerId: string,
    visible: boolean,
    quality?: 'low' | 'medium' | 'high' | 'auto',
  ): void;
  setPrivacyPaused?(paused: boolean): Promise<void>;
  setAmbientMode?(ambient: boolean, preset: QualityPreset): Promise<void>;
  sendSignal?(signal: PortalSignal): Promise<void>;
}
