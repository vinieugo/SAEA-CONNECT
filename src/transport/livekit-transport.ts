import {
  ConnectionQuality,
  Room,
  RoomEvent,
  Track,
  VideoPresets,
  type LocalTrackPublication,
  type RemoteParticipant,
  type RemoteTrackPublication,
  type VideoPreset,
} from 'livekit-client';
import type { QualityPreset, SimulcastLayerKey } from '../config/presets';
import { StatsCollector } from '../diagnostics/stats-collector';
import type {
  DiagnosticsSnapshot,
  PortalConfig,
  RemotePeerFeed,
} from '../types/portal';
import type {
  PortalTransport,
  TransportConnectInput,
  TransportEvents,
} from './types';

interface TokenApiResponse {
  provider: string;
  url?: string;
  token?: string | null;
  message?: string;
  error?: string;
}

const SIMULCAST_MAP: Record<SimulcastLayerKey, VideoPreset> = {
  h360: VideoPresets.h360,
  h720: VideoPresets.h720,
  h1080: VideoPresets.h1080,
};

export class LiveKitTransport implements PortalTransport {
  readonly kind = 'livekit' as const;

  private readonly events: TransportEvents;
  private readonly statsCollector = new StatsCollector();

  private room: Room | null = null;
  private config: PortalConfig | null = null;
  private videoPub: LocalTrackPublication | null = null;
  private currentVideoTrack: MediaStreamTrack | null = null;
  private currentAudioTrack: MediaStreamTrack | null = null;
  private manualDisconnect = false;

  constructor(events: TransportEvents) {
    this.events = events;
  }

  async connect(input: TransportConnectInput): Promise<void> {
    await this.disconnect();

    this.manualDisconnect = false;
    this.config = input.config;
    this.events.onStatusChange('connecting', 'Solicitando credenciais do SFU...');

    const tokenResp = await fetch('/api/token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(input.config.accessKey ? { 'X-Portal-Key': input.config.accessKey } : {}),
      },
      body: JSON.stringify({
        room: input.roomName,
        unit: input.config.unit,
        name: input.config.unitName,
        transport: 'livekit',
        accessKey: input.config.accessKey,
      }),
    });

    const data = (await tokenResp.json()) as TokenApiResponse;
    if (!tokenResp.ok || !data.url || !data.token) {
      const msg = data.message || 'Falha ao obter token LiveKit em /api/token.';
      this.events.onStatusChange('error', msg);
      throw new Error(msg);
    }

    const room = new Room({
      adaptiveStream: true,
      dynacast: true,
      stopLocalTrackOnUnpublish: false,
      publishDefaults: {
        simulcast: true,
        videoCodec: 'vp8',
        dtx: true,
      },
    });

    this.room = room;
    this.bindRoomEvents(room);

    this.events.onStatusChange('connecting', 'Conectando ao SFU em tempo real...');
    await room.connect(data.url, data.token);

    await this.publishVideoTrack(input.videoTrack, input.preset);
    if (input.audioTrack) {
      await this.setAudioTrack(input.audioTrack);
    }

    this.events.onStatusChange('connected', 'Conectado ao SFU');
    this.emitPeers();
  }

  async disconnect(): Promise<void> {
    this.manualDisconnect = true;
    const room = this.room;
    this.room = null;
    this.videoPub = null;
    this.currentVideoTrack = null;
    this.currentAudioTrack = null;

    if (room) {
      try {
        await room.disconnect(true);
      } catch {
        // Ignore
      }
    }

    this.statsCollector.reset();
    this.emitPeers();
  }

  async publishVideoTrack(track: MediaStreamTrack, preset: QualityPreset): Promise<void> {
    if (!this.room) {
      return;
    }

    if (this.currentVideoTrack && this.currentVideoTrack !== track) {
      try {
        await this.room.localParticipant.unpublishTrack(this.currentVideoTrack, false);
      } catch {
        // Ignore if already unpublished
      }
    }

    const layers = preset.simulcastLayers.map((key) => SIMULCAST_MAP[key]);

    this.videoPub = await this.room.localParticipant.publishTrack(track, {
      name: 'camera',
      source: Track.Source.Camera,
      simulcast: true,
      videoCodec: 'vp8',
      videoEncoding: {
        maxBitrate: preset.maxBitrate,
        maxFramerate: preset.frameRate,
      },
      videoSimulcastLayers: layers,
    });
    this.currentVideoTrack = track;
  }

  async setAudioTrack(track: MediaStreamTrack | null): Promise<void> {
    if (!this.room) {
      return;
    }

    if (this.currentAudioTrack && this.currentAudioTrack !== track) {
      try {
        await this.room.localParticipant.unpublishTrack(this.currentAudioTrack, false);
      } catch {
        // Ignore
      }
      this.currentAudioTrack = null;
    }

    if (track) {
      await this.room.localParticipant.publishTrack(track, {
        name: 'microphone',
        source: Track.Source.Microphone,
        dtx: true,
      });
      this.currentAudioTrack = track;
    }
  }

  async collectStats(): Promise<Partial<DiagnosticsSnapshot>> {
    if (!this.room) {
      return {};
    }

    const reports: RTCStatsReport[] = [];

    if (this.videoPub?.track) {
      try {
        const localReport = await this.videoPub.track.getRTCStatsReport();
        if (localReport) {
          reports.push(localReport);
        }
      } catch {
        // Ignore
      }
    }

    for (const participant of this.room.remoteParticipants.values()) {
      for (const pub of participant.trackPublications.values()) {
        if (pub.kind === Track.Kind.Video && pub.track) {
          try {
            const remoteReport = await pub.track.getRTCStatsReport();
            if (remoteReport) {
              reports.push(remoteReport);
            }
          } catch {
            // Ignore
          }
        }
      }
    }

    return this.statsCollector.collectFromReports(reports);
  }

  getPeers(): RemotePeerFeed[] {
    if (!this.room) {
      return [];
    }

    const feeds: RemotePeerFeed[] = [];
    const targetPeer =
      this.config?.mode === 'mirror' ? this.config.peer?.toLowerCase() : undefined;

    for (const participant of this.room.remoteParticipants.values()) {
      if (targetPeer && participant.identity.toLowerCase() !== targetPeer) {
        continue;
      }
      feeds.push(this.mapParticipant(participant));
    }

    // Se modo mirror não achou exatamente o slug do peer (ex.: nomes customizados), mostra todos os remotos na sala
    if (feeds.length === 0 && targetPeer) {
      for (const participant of this.room.remoteParticipants.values()) {
        feeds.push(this.mapParticipant(participant));
      }
    }

    return feeds;
  }

  private bindRoomEvents(room: Room): void {
    room.on(RoomEvent.Connected, () => {
      this.events.onStatusChange('connected', 'Conectado ao SFU');
      this.emitPeers();
    });

    room.on(RoomEvent.Reconnecting, () => {
      this.events.onStatusChange('reconnecting', 'Reconectando ao SFU...');
    });

    room.on(RoomEvent.Reconnected, () => {
      this.events.onStatusChange('connected', 'Conexão restabelecida');
      this.emitPeers();
    });

    room.on(RoomEvent.Disconnected, () => {
      if (!this.manualDisconnect) {
        this.events.onStatusChange('reconnecting', 'Sessão encerrada pelo servidor');
        this.events.onError('Conexão com o LiveKit foi interrompida.');
      }
      this.emitPeers();
    });

    room.on(RoomEvent.ParticipantConnected, () => this.emitPeers());
    room.on(RoomEvent.ParticipantDisconnected, () => this.emitPeers());
    room.on(RoomEvent.TrackSubscribed, () => this.emitPeers());
    room.on(RoomEvent.TrackUnsubscribed, () => this.emitPeers());
    room.on(RoomEvent.TrackMuted, () => this.emitPeers());
    room.on(RoomEvent.TrackUnmuted, () => this.emitPeers());
    room.on(RoomEvent.ConnectionQualityChanged, () => this.emitPeers());
  }

  private mapParticipant(participant: RemoteParticipant): RemotePeerFeed {
    let videoTrack: MediaStreamTrack | null = null;
    let audioTrack: MediaStreamTrack | null = null;
    let audioMuted = true;

    for (const pub of participant.trackPublications.values()) {
      const typedPub = pub as RemoteTrackPublication;
      if (typedPub.kind === Track.Kind.Video && typedPub.track && !typedPub.isMuted) {
        videoTrack = typedPub.track.mediaStreamTrack;
      }
      if (typedPub.kind === Track.Kind.Audio && typedPub.track) {
        audioTrack = typedPub.track.mediaStreamTrack;
        audioMuted = typedPub.isMuted;
      }
    }

    const tracks: MediaStreamTrack[] = [];
    if (videoTrack) {
      tracks.push(videoTrack);
    }
    if (audioTrack) {
      tracks.push(audioTrack);
    }

    return {
      id: participant.identity,
      name: participant.name || participant.identity,
      stream: tracks.length > 0 ? new MediaStream(tracks) : null,
      videoTrack,
      audioTrack,
      hasVideo: Boolean(videoTrack),
      hasAudio: Boolean(audioTrack),
      audioMuted,
      connectionQuality: this.mapQuality(participant.connectionQuality),
      lastSeenAt: Date.now(),
    };
  }

  private mapQuality(
    quality: ConnectionQuality,
  ): RemotePeerFeed['connectionQuality'] {
    if (quality === ConnectionQuality.Excellent) {
      return 'excellent';
    }
    if (quality === ConnectionQuality.Good) {
      return 'good';
    }
    if (quality === ConnectionQuality.Poor) {
      return 'poor';
    }
    return 'unknown';
  }

  private emitPeers(): void {
    this.events.onPeersChange(this.getPeers());
  }
}
