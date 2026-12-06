import type { QualityPreset } from '../config/presets';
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

interface PublishedTrackDescriptor {
  kind: 'video' | 'audio';
  trackName: string;
}

interface SfuPeerAnnounce {
  type: 'sfu-announce' | 'sfu-leave';
  room: string;
  unitId: string;
  unitName: string;
  sessionId: string;
  tracks: PublishedTrackDescriptor[];
}

interface SfuBridgeHandlers {
  onPeerAnnounce: (announce: SfuPeerAnnounce) => void;
}

/**
 * Ponte de descoberta de sessionId/tracks para Cloudflare Realtime SFU.
 * Sem banco de dados: funciona localmente via BroadcastChannel ou em nuvem
 * plugando CF_SFU_SIGNALING_WS_URL (ex.: Worker + Durable Object de sala).
 */
interface SfuSignalingBridge {
  connect(roomName: string, selfId: string, handlers: SfuBridgeHandlers): Promise<void>;
  broadcast(msg: SfuPeerAnnounce): void;
  disconnect(): void;
}

class BroadcastChannelSfuBridge implements SfuSignalingBridge {
  private channel: BroadcastChannel | null = null;
  private selfId = '';

  async connect(
    roomName: string,
    selfId: string,
    handlers: SfuBridgeHandlers,
  ): Promise<void> {
    this.selfId = selfId;
    if (typeof BroadcastChannel === 'undefined') {
      return;
    }
    this.channel = new BroadcastChannel(`saea-cf-sfu-${roomName}`);
    this.channel.onmessage = (event: MessageEvent<SfuPeerAnnounce>) => {
      if (event.data && event.data.unitId !== this.selfId) {
        handlers.onPeerAnnounce(event.data);
      }
    };
  }

  broadcast(msg: SfuPeerAnnounce): void {
    try {
      this.channel?.postMessage(msg);
    } catch {
      // Ignore
    }
  }

  disconnect(): void {
    if (this.channel) {
      this.channel.close();
      this.channel = null;
    }
  }
}

class WebSocketSfuBridge implements SfuSignalingBridge {
  private readonly baseUrl: string;
  private ws: WebSocket | null = null;
  private selfId = '';

  constructor(baseUrl: string) {
    this.baseUrl = baseUrl;
  }

  async connect(
    roomName: string,
    selfId: string,
    handlers: SfuBridgeHandlers,
  ): Promise<void> {
    this.selfId = selfId;
    const target = new URL(this.baseUrl);
    target.searchParams.set('room', roomName);
    target.searchParams.set('unit', selfId);

    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(target.toString());
      this.ws = ws;

      const timer = window.setTimeout(() => {
        reject(new Error('Tempo esgotado na sinalização WebSocket do Cloudflare SFU.'));
      }, 6000);

      ws.onopen = () => {
        window.clearTimeout(timer);
        resolve();
      };
      ws.onerror = () => {
        window.clearTimeout(timer);
        reject(new Error('Falha na sinalização WebSocket do Cloudflare SFU.'));
      };
      ws.onmessage = (event) => {
        try {
          const parsed = JSON.parse(String(event.data)) as SfuPeerAnnounce;
          if (parsed && parsed.unitId !== this.selfId) {
            handlers.onPeerAnnounce(parsed);
          }
        } catch {
          // Ignore malformed message
        }
      };
    });
  }

  broadcast(msg: SfuPeerAnnounce): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  disconnect(): void {
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }
}

interface CfSfuTrackResponse {
  sessionDescription?: RTCSessionDescriptionInit;
  requiresImmediateRenegotiation?: boolean;
  tracks?: Array<{
    mid?: string;
    trackName?: string;
    sessionId?: string;
    errorCode?: string;
  }>;
  error?: string;
  message?: string;
}

interface RemoteSfuPeer {
  unitId: string;
  name: string;
  sessionId: string;
  subscribedTrackNames: Set<string>;
  stream: MediaStream;
  videoTrack: MediaStreamTrack | null;
  audioTrack: MediaStreamTrack | null;
  lastSeenAt: number;
}

export class CloudflareSfuTransport implements PortalTransport {
  readonly kind = 'cloudflare' as const;

  private readonly events: TransportEvents;
  private readonly iceServers: RTCIceServer[];
  private readonly signalingWsUrl: string | null;
  private readonly statsCollector = new StatsCollector();
  private readonly remotePeers = new Map<string, RemoteSfuPeer>();
  private readonly midOwner = new Map<string, RemoteSfuPeer>();

  private pc: RTCPeerConnection | null = null;
  private bridge: SfuSignalingBridge | null = null;
  private config: PortalConfig | null = null;
  private roomName = '';
  private sessionId = '';
  private videoTransceiver: RTCRtpTransceiver | null = null;
  private audioTransceiver: RTCRtpTransceiver | null = null;
  private localVideoTrackName = '';
  private localAudioTrackName = '';
  private announceTimer: number | null = null;
  private disconnected = false;

  constructor(
    events: TransportEvents,
    iceServers: RTCIceServer[] = [],
    signalingWsUrl: string | null = null,
  ) {
    this.events = events;
    this.iceServers =
      iceServers.length > 0 ? iceServers : [{ urls: 'stun:stun.cloudflare.com:3478' }];
    this.signalingWsUrl = signalingWsUrl;
  }

  async connect(input: TransportConnectInput): Promise<void> {
    await this.disconnect();

    this.disconnected = false;
    this.config = input.config;
    this.roomName = input.roomName;
    this.events.onStatusChange('connecting', 'Inicializando sessão Cloudflare SFU...');

    const sessionResp = await fetch('/api/sfu/session', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(input.config.accessKey ? { 'X-Portal-Key': input.config.accessKey } : {}),
      },
      body: JSON.stringify({
        accessKey: input.config.accessKey,
        correlationId: `${input.roomName}-${input.config.unit}`,
      }),
    });

    const sessionData = (await sessionResp.json()) as {
      sessionId?: string;
      message?: string;
    };

    if (!sessionResp.ok || !sessionData.sessionId) {
      const msg =
        sessionData.message || 'Não foi possível criar sessão no Cloudflare Realtime SFU.';
      this.events.onStatusChange('error', msg);
      throw new Error(msg);
    }

    this.sessionId = sessionData.sessionId;
    this.localVideoTrackName = `${input.config.unit}-cam`;
    this.localAudioTrackName = `${input.config.unit}-mic`;

    const pc = new RTCPeerConnection({
      iceServers: this.iceServers,
      bundlePolicy: 'max-bundle',
    });
    this.pc = pc;

    pc.ontrack = (event) => {
      const mid = event.transceiver?.mid ?? '';
      const owner = this.midOwner.get(mid);
      if (!owner) {
        return;
      }
      if (event.track.kind === 'video') {
        owner.videoTrack = event.track;
        if (!owner.stream.getTracks().includes(event.track)) {
          owner.stream.addTrack(event.track);
        }
      } else if (event.track.kind === 'audio') {
        owner.audioTrack = event.track;
        if (!owner.stream.getTracks().includes(event.track)) {
          owner.stream.addTrack(event.track);
        }
      }
      this.emitPeers();
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') {
        this.events.onStatusChange('connected', 'Conectado ao Cloudflare SFU');
      } else if (pc.connectionState === 'disconnected' || pc.connectionState === 'failed') {
        if (!this.disconnected) {
          this.events.onStatusChange('reconnecting', 'Reconectando ao Cloudflare SFU...');
        }
      }
    };

    await this.publishInitialTracks(input.videoTrack, input.audioTrack, input.preset);

    this.bridge = this.signalingWsUrl
      ? new WebSocketSfuBridge(this.signalingWsUrl)
      : new BroadcastChannelSfuBridge();

    await this.bridge.connect(this.roomName, input.config.unit, {
      onPeerAnnounce: (announce) => {
        void this.handlePeerAnnounce(announce);
      },
    });

    this.sendLocalAnnounce();
    this.announceTimer = window.setInterval(() => {
      if (!this.disconnected) {
        this.sendLocalAnnounce();
      }
    }, 5000);

    this.events.onStatusChange('connected', 'Cloudflare SFU ativo');
  }

  async disconnect(): Promise<void> {
    this.disconnected = true;

    if (this.announceTimer !== null) {
      window.clearInterval(this.announceTimer);
      this.announceTimer = null;
    }

    if (this.bridge && this.config && this.sessionId) {
      this.bridge.broadcast({
        type: 'sfu-leave',
        room: this.roomName,
        unitId: this.config.unit,
        unitName: this.config.unitName,
        sessionId: this.sessionId,
        tracks: [],
      });
      this.bridge.disconnect();
      this.bridge = null;
    }

    if (this.pc) {
      try {
        this.pc.close();
      } catch {
        // Ignore
      }
      this.pc = null;
    }

    this.videoTransceiver = null;
    this.audioTransceiver = null;
    this.remotePeers.clear();
    this.midOwner.clear();
    this.statsCollector.reset();
    this.emitPeers();
  }

  async publishVideoTrack(track: MediaStreamTrack, preset: QualityPreset): Promise<void> {
    if (!this.videoTransceiver) {
      return;
    }
    await this.videoTransceiver.sender.replaceTrack(track);
    await this.applySenderParams(this.videoTransceiver.sender, preset);
  }

  async setAudioTrack(track: MediaStreamTrack | null): Promise<void> {
    if (!this.pc || !this.sessionId) {
      return;
    }

    if (this.audioTransceiver) {
      await this.audioTransceiver.sender.replaceTrack(track);
      return;
    }

    if (!track) {
      return;
    }

    this.audioTransceiver = this.pc.addTransceiver(track, { direction: 'sendonly' });
    const offer = await this.pc.createOffer();
    await this.pc.setLocalDescription(offer);

    const response = await this.callTracksApi({
      sessionDescription: { type: offer.type, sdp: offer.sdp },
      tracks: [
        {
          location: 'local',
          mid: this.audioTransceiver.mid,
          trackName: this.localAudioTrackName,
        },
      ],
    });

    if (response.sessionDescription) {
      await this.pc.setRemoteDescription(response.sessionDescription);
    }
    this.sendLocalAnnounce();
  }

  async collectStats(): Promise<Partial<DiagnosticsSnapshot>> {
    if (!this.pc) {
      return {};
    }
    try {
      const report = await this.pc.getStats();
      return this.statsCollector.collectFromReports([report]);
    } catch {
      return {};
    }
  }

  getPeers(): RemotePeerFeed[] {
    const feeds: RemotePeerFeed[] = [];
    for (const peer of this.remotePeers.values()) {
      feeds.push({
        id: peer.unitId,
        name: peer.name,
        stream: peer.stream,
        videoTrack: peer.videoTrack,
        audioTrack: peer.audioTrack,
        hasVideo: Boolean(peer.videoTrack),
        hasAudio: Boolean(peer.audioTrack),
        audioMuted: !peer.audioTrack,
        connectionQuality: peer.videoTrack ? 'excellent' : 'unknown',
        lastSeenAt: peer.lastSeenAt,
      });
    }
    return feeds;
  }

  private async publishInitialTracks(
    videoTrack: MediaStreamTrack,
    audioTrack: MediaStreamTrack | null,
    preset: QualityPreset,
  ): Promise<void> {
    if (!this.pc) {
      return;
    }

    this.videoTransceiver = this.pc.addTransceiver(videoTrack, {
      direction: 'sendonly',
    });
    await this.applySenderParams(this.videoTransceiver.sender, preset);

    const tracksToPublish: Array<Record<string, unknown>> = [];

    if (audioTrack) {
      this.audioTransceiver = this.pc.addTransceiver(audioTrack, {
        direction: 'sendonly',
      });
    }

    const offer = await this.pc.createOffer();
    await this.pc.setLocalDescription(offer);

    if (this.videoTransceiver.mid) {
      tracksToPublish.push({
        location: 'local',
        mid: this.videoTransceiver.mid,
        trackName: this.localVideoTrackName,
      });
    }
    if (this.audioTransceiver?.mid) {
      tracksToPublish.push({
        location: 'local',
        mid: this.audioTransceiver.mid,
        trackName: this.localAudioTrackName,
      });
    }

    const result = await this.callTracksApi({
      sessionDescription: { type: offer.type, sdp: offer.sdp },
      tracks: tracksToPublish,
    });

    if (result.sessionDescription) {
      await this.pc.setRemoteDescription(result.sessionDescription);
    }
  }

  private sendLocalAnnounce(): void {
    if (!this.bridge || !this.config || !this.sessionId) {
      return;
    }
    const tracks: PublishedTrackDescriptor[] = [
      { kind: 'video', trackName: this.localVideoTrackName },
    ];
    if (this.audioTransceiver) {
      tracks.push({ kind: 'audio', trackName: this.localAudioTrackName });
    }
    this.bridge.broadcast({
      type: 'sfu-announce',
      room: this.roomName,
      unitId: this.config.unit,
      unitName: this.config.unitName,
      sessionId: this.sessionId,
      tracks,
    });
  }

  private async handlePeerAnnounce(announce: SfuPeerAnnounce): Promise<void> {
    if (this.disconnected || announce.room !== this.roomName) {
      return;
    }

    if (announce.type === 'sfu-leave') {
      if (this.remotePeers.has(announce.unitId)) {
        this.remotePeers.delete(announce.unitId);
        this.emitPeers();
      }
      return;
    }

    let peer = this.remotePeers.get(announce.unitId);
    if (!peer || peer.sessionId !== announce.sessionId) {
      peer = {
        unitId: announce.unitId,
        name: announce.unitName,
        sessionId: announce.sessionId,
        subscribedTrackNames: new Set(),
        stream: new MediaStream(),
        videoTrack: null,
        audioTrack: null,
        lastSeenAt: Date.now(),
      };
      this.remotePeers.set(announce.unitId, peer);
    }
    peer.lastSeenAt = Date.now();

    const missingTracks = announce.tracks.filter(
      (t) => !peer!.subscribedTrackNames.has(t.trackName),
    );
    if (missingTracks.length === 0 || !this.pc) {
      return;
    }

    for (const item of missingTracks) {
      peer.subscribedTrackNames.add(item.trackName);
    }

    const pullResp = await this.callTracksApi({
      tracks: missingTracks.map((item) => ({
        location: 'remote',
        sessionId: announce.sessionId,
        trackName: item.trackName,
      })),
    });

    if (Array.isArray(pullResp.tracks)) {
      for (const returned of pullResp.tracks) {
        if (returned.mid) {
          this.midOwner.set(returned.mid, peer);
        }
      }
    }

    if (pullResp.requiresImmediateRenegotiation && pullResp.sessionDescription) {
      await this.pc.setRemoteDescription(pullResp.sessionDescription);
      const answer = await this.pc.createAnswer();
      await this.pc.setLocalDescription(answer);

      await fetch('/api/sfu/renegotiate', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          ...(this.config?.accessKey ? { 'X-Portal-Key': this.config.accessKey } : {}),
        },
        body: JSON.stringify({
          sessionId: this.sessionId,
          accessKey: this.config?.accessKey,
          sessionDescription: { type: answer.type, sdp: answer.sdp },
        }),
      });
    }

    this.emitPeers();
  }

  private async callTracksApi(payload: Record<string, unknown>): Promise<CfSfuTrackResponse> {
    const resp = await fetch('/api/sfu/tracks', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(this.config?.accessKey ? { 'X-Portal-Key': this.config.accessKey } : {}),
      },
      body: JSON.stringify({
        sessionId: this.sessionId,
        accessKey: this.config?.accessKey,
        payload,
      }),
    });

    const data = (await resp.json()) as CfSfuTrackResponse;
    if (!resp.ok) {
      throw new Error(data.message || data.error || 'Erro ao negociar trilhas no Cloudflare SFU.');
    }
    return data;
  }

  private async applySenderParams(
    sender: RTCRtpSender,
    preset: QualityPreset,
  ): Promise<void> {
    try {
      const params = sender.getParameters();
      if (!params.encodings || params.encodings.length === 0) {
        params.encodings = [{}];
      }
      params.encodings[0].maxBitrate = preset.maxBitrate;
      params.encodings[0].maxFramerate = preset.frameRate;
      await sender.setParameters(params);
    } catch {
      // Ignore
    }
  }

  private emitPeers(): void {
    this.events.onPeersChange(this.getPeers());
  }
}
