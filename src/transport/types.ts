import type { QualityPreset } from '../config/presets';
import type {
  ConnectionStatus,
  DiagnosticsSnapshot,
  PortalConfig,
  RemotePeerFeed,
  ResolvedTransport,
} from '../types/portal';

export interface TransportEvents {
  onStatusChange: (status: ConnectionStatus, detail?: string) => void;
  onPeersChange: (peers: RemotePeerFeed[]) => void;
  onError: (message: string) => void;
}

export interface TransportConnectInput {
  config: PortalConfig;
  roomName: string;
  videoTrack: MediaStreamTrack;
  audioTrack: MediaStreamTrack | null;
  preset: QualityPreset;
}

export interface PortalTransport {
  readonly kind: ResolvedTransport;
  connect(input: TransportConnectInput): Promise<void>;
  disconnect(): Promise<void>;
  publishVideoTrack(track: MediaStreamTrack, preset: QualityPreset): Promise<void>;
  setAudioTrack(track: MediaStreamTrack | null): Promise<void>;
  collectStats(): Promise<Partial<DiagnosticsSnapshot>>;
  getPeers(): RemotePeerFeed[];
}
