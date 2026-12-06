export type PortalMode = 'mirror' | 'grid';
export type QualityPresetId = 'eco' | 'balanced' | 'hd';
export type TransportMode = 'auto' | 'livekit' | 'cloudflare' | 'local';
export type ResolvedTransport = 'livekit' | 'cloudflare' | 'local';
export type FitMode = 'cover' | 'contain';
export type VideoCodecPreference = 'h264' | 'vp8' | 'vp9';
export type ReactionEmoji = '👋' | '❤️' | '⭐' | '😂';

export type PortalSignal =
  | {
      type: 'wave';
      fromUnit: string;
      fromName: string;
      sentAt: number;
    }
  | {
      type: 'presence';
      fromUnit: string;
      fromName: string;
      present: boolean;
      sentAt: number;
    }
  | {
      type: 'reaction';
      emoji: ReactionEmoji;
      fromUnit: string;
      fromName: string;
      sentAt: number;
    };

export type ConnectionStatus =
  | 'initializing'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'offline'
  | 'error';

export interface PortalConfig {
  unit: string;
  unitName: string;
  peer?: string;
  peerName?: string;
  channel?: string;
  mode: PortalMode;
  rotateSeconds: number;
  quality: QualityPresetId;
  transport: TransportMode;
  codec?: VideoCodecPreference;
  activeHours?: string;
  presenceAdaptive?: boolean;
  pushToTalk?: boolean;
  cameraQuery?: string;
  autoMuteSeconds: number;
  fitMode: FitMode;
  mirrorSelf: boolean;
  kiosk: boolean;
  accessKey?: string;
  deviceId?: string;
  deviceToken?: string;
  demoCamera: boolean;
}

export interface RemotePeerFeed {
  id: string;
  name: string;
  stream: MediaStream | null;
  videoTrack: MediaStreamTrack | null;
  audioTrack: MediaStreamTrack | null;
  hasVideo: boolean;
  hasAudio: boolean;
  audioMuted: boolean;
  isSpeaking?: boolean;
  connectionQuality: 'excellent' | 'good' | 'poor' | 'unknown';
  lastSeenAt: number;
}

export interface DiagnosticsSnapshot {
  status: ConnectionStatus;
  transport: ResolvedTransport;
  room: string;
  reconnectCount: number;
  activeCameraLabel: string;
  captureResolution: string;
  captureFps: number;
  inboundWidth: number;
  inboundHeight: number;
  inboundFps: number;
  inboundKbps: number;
  outboundWidth: number;
  outboundHeight: number;
  outboundFps: number;
  outboundKbps: number;
  rttMs: number | null;
  packetLossPct: number | null;
  codec: string;
  audioEnabled: boolean;
  peerCount: number;
  presenceMode?: 'active' | 'ambient' | 'off';
  corsRestricted?: boolean;
  accessKeyEnabled?: boolean;
  updatedAt: number;
}

export interface ServerPublicConfig {
  transport: ResolvedTransport;
  configuredTransport: TransportMode;
  livekitConfigured: boolean;
  cloudflareSfuConfigured: boolean;
  defaultQuality: QualityPresetId;
  requiresAccessKey: boolean;
  corsRestricted?: boolean;
  accessKeyEnabled?: boolean;
  iceServers: RTCIceServer[];
  cfSignalingWsUrl: string | null;
}

export type RouteMatch =
  | { view: 'portal'; config: PortalConfig }
  | { view: 'screen' }
  | { view: 'admin' };
