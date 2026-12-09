import type { QualityPreset } from '../config/presets';
import { StatsCollector } from '../diagnostics/stats-collector';
import { ReconnectBackoff } from '../resilience/backoff';
import type {
  DiagnosticsSnapshot,
  PortalConfig,
  PortalSignal,
  RemotePeerFeed,
} from '../types/portal';
import { sanitizeIncomingSignal } from './signal-sanitizer';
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
  audioActive?: boolean;
  tracks: PublishedTrackDescriptor[];
}

type SfuBridgeMessage =
  | SfuPeerAnnounce
  | {
      type: 'portal-signal';
      room: string;
      unitId: string;
      signal: PortalSignal;
    };

interface SfuBridgeHandlers {
  onPeerAnnounce: (announce: SfuPeerAnnounce) => void;
  onPortalSignal: (signal: PortalSignal) => void;
}

/**
 * Ponte de descoberta de sessionId/tracks para Cloudflare Realtime SFU.
 * Sem banco de dados: funciona localmente via BroadcastChannel ou em nuvem
 * plugando CF_SFU_SIGNALING_WS_URL (ex.: Worker + Durable Object de sala).
 */
interface SfuSignalingBridge {
  connect(roomName: string, selfId: string, handlers: SfuBridgeHandlers): Promise<void>;
  broadcast(msg: SfuBridgeMessage): void;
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
    this.channel.onmessage = (event: MessageEvent<SfuBridgeMessage>) => {
      if (!event.data || event.data.unitId === this.selfId) {
        return;
      }
      if (event.data.type === 'portal-signal') {
        const clean = sanitizeIncomingSignal(event.data.signal, {
          unit: event.data.unitId,
        });
        if (clean) {
          handlers.onPortalSignal(clean);
        }
      } else {
        handlers.onPeerAnnounce(event.data);
      }
    };
  }

  broadcast(msg: SfuBridgeMessage): void {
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
  private readonly backoff = new ReconnectBackoff(1000, 20_000, 2);
  private ws: WebSocket | null = null;
  private selfId = '';
  private roomName = '';
  private handlers: SfuBridgeHandlers | null = null;
  private reconnectTimer: number | null = null;
  private closedManually = false;

  constructor(baseUrl: string) {
    this.baseUrl = baseUrl;
  }

  async connect(
    roomName: string,
    selfId: string,
    handlers: SfuBridgeHandlers,
  ): Promise<void> {
    this.roomName = roomName;
    this.selfId = selfId;
    this.handlers = handlers;
    this.closedManually = false;
    await this.openSocket();
  }

  private async openSocket(): Promise<void> {
    const target = new URL(this.baseUrl);
    target.searchParams.set('room', this.roomName);
    target.searchParams.set('unit', this.selfId);

    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(target.toString());
      this.ws = ws;
      let settled = false;

      const timer = window.setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error('Tempo esgotado na sinalização WebSocket do Cloudflare SFU.'));
        }
      }, 6000);

      ws.onopen = () => {
        window.clearTimeout(timer);
        this.backoff.reset();
        if (!settled) {
          settled = true;
          resolve();
        }
      };
      ws.onerror = () => {
        window.clearTimeout(timer);
        if (!settled) {
          settled = true;
          reject(new Error('Falha na sinalização WebSocket do Cloudflare SFU.'));
        }
      };
      ws.onclose = () => {
        window.clearTimeout(timer);
        if (!this.closedManually) {
          this.scheduleReconnect();
        }
      };
      ws.onmessage = (event) => {
        try {
          const parsed = JSON.parse(String(event.data)) as SfuBridgeMessage;
          if (!parsed || parsed.unitId === this.selfId) {
            return;
          }
          if (parsed.type === 'portal-signal') {
            const clean = sanitizeIncomingSignal(parsed.signal, {
              unit: parsed.unitId,
            });
            if (clean) {
              this.handlers?.onPortalSignal(clean);
            }
          } else {
            this.handlers?.onPeerAnnounce(parsed);
          }
        } catch {
          // Ignore malformed message
        }
      };
    });
  }

  private scheduleReconnect(): void {
    if (this.closedManually || this.reconnectTimer !== null) {
      return;
    }
    const delayMs = this.backoff.nextDelayMs();
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.closedManually) {
        void this.openSocket().catch(() => {
          this.scheduleReconnect();
        });
      }
    }, delayMs);
  }

  broadcast(msg: SfuBridgeMessage): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  disconnect(): void {
    this.closedManually = true;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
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
  audioMuted: boolean;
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
  private pruneTimer: number | null = null;
  private negotiationChain: Promise<void> = Promise.resolve();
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
        ...this.buildAuthHeaders(input.config),
      },
      body: JSON.stringify({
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
        if (owner.videoTrack && owner.videoTrack !== event.track) {
          owner.stream.removeTrack(owner.videoTrack);
        }
        owner.videoTrack = event.track;
        if (!owner.stream.getTracks().includes(event.track)) {
          owner.stream.addTrack(event.track);
        }
      } else if (event.track.kind === 'audio') {
        if (owner.audioTrack && owner.audioTrack !== event.track) {
          owner.stream.removeTrack(owner.audioTrack);
        }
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
      } else if (pc.connectionState === 'failed') {
        if (!this.disconnected) {
          this.events.onStatusChange('reconnecting', 'Reconectando ao Cloudflare SFU...');
          this.events.onError('Conexão WebRTC com o Cloudflare SFU falhou.');
        }
      } else if (pc.connectionState === 'disconnected') {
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
      onPortalSignal: (signal) => {
        this.events.onSignal?.(signal);
      },
    });

    this.sendLocalAnnounce();
    this.announceTimer = window.setInterval(() => {
      if (!this.disconnected) {
        this.sendLocalAnnounce();
      }
    }, 5000);

    this.pruneTimer = window.setInterval(() => {
      if (this.disconnected) {
        return;
      }
      const now = Date.now();
      let changed = false;
      for (const [unitId, peer] of this.remotePeers.entries()) {
        if (now - peer.lastSeenAt > 20_000) {
          this.removeRemotePeer(unitId);
          changed = true;
        }
      }
      if (changed) {
        this.emitPeers();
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
    if (this.pruneTimer !== null) {
      window.clearInterval(this.pruneTimer);
      this.pruneTimer = null;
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

  async publishVideoTrack(
    track: MediaStreamTrack | null,
    preset: QualityPreset,
  ): Promise<void> {
    if (!this.pc || !this.sessionId) {
      return;
    }

    if (this.videoTransceiver) {
      await this.videoTransceiver.sender.replaceTrack(track);
      if (track) {
        await this.applySenderParams(this.videoTransceiver.sender, preset);
      }
      return;
    }

    if (!track) {
      return;
    }

    await this.enqueueNegotiation(async () => {
      if (this.disconnected || !this.pc || !this.sessionId) {
        return;
      }
      if (this.videoTransceiver) {
        await this.videoTransceiver.sender.replaceTrack(track);
        await this.applySenderParams(this.videoTransceiver.sender, preset);
        return;
      }
      this.videoTransceiver = this.pc.addTransceiver(track, { direction: 'sendonly' });
      await this.applySenderParams(this.videoTransceiver.sender, preset);

      const offer = await this.pc.createOffer();
      await this.pc.setLocalDescription(offer);

      if (!this.videoTransceiver.mid) {
        return;
      }

      const response = await this.callTracksApi({
        sessionDescription: { type: offer.type, sdp: offer.sdp },
        tracks: [
          {
            location: 'local',
            mid: this.videoTransceiver.mid,
            trackName: this.localVideoTrackName,
          },
        ],
      });

      if (response.sessionDescription) {
        await this.pc.setRemoteDescription(response.sessionDescription);
      }
      this.sendLocalAnnounce();
    });
  }

  async setAudioTrack(track: MediaStreamTrack | null): Promise<void> {
    if (!this.pc || !this.sessionId) {
      return;
    }

    if (this.audioTransceiver) {
      await this.audioTransceiver.sender.replaceTrack(track);
      this.sendLocalAnnounce();
      return;
    }

    if (!track) {
      return;
    }

    await this.enqueueNegotiation(async () => {
      if (this.disconnected || !this.pc || !this.sessionId) {
        return;
      }
      if (this.audioTransceiver) {
        await this.audioTransceiver.sender.replaceTrack(track);
        this.sendLocalAnnounce();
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
    });
  }

  async sendSignal(signal: PortalSignal): Promise<void> {
    if (this.disconnected || !this.bridge || !this.config) {
      return;
    }
    this.bridge.broadcast({
      type: 'portal-signal',
      room: this.roomName,
      unitId: this.config.unit,
      signal,
    });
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
        audioMuted: !peer.audioTrack || peer.audioMuted,
        connectionQuality: peer.videoTrack ? 'excellent' : 'unknown',
        lastSeenAt: peer.lastSeenAt,
      });
    }
    return feeds;
  }

  private async publishInitialTracks(
    videoTrack: MediaStreamTrack | null,
    audioTrack: MediaStreamTrack | null,
    preset: QualityPreset,
  ): Promise<void> {
    if (!this.pc || (!videoTrack && !audioTrack)) {
      return;
    }

    if (videoTrack) {
      this.videoTransceiver = this.pc.addTransceiver(videoTrack, {
        direction: 'sendonly',
      });
      await this.applySenderParams(this.videoTransceiver.sender, preset);
    }

    const tracksToPublish: Array<Record<string, unknown>> = [];

    if (audioTrack) {
      this.audioTransceiver = this.pc.addTransceiver(audioTrack, {
        direction: 'sendonly',
      });
    }

    const offer = await this.pc.createOffer();
    await this.pc.setLocalDescription(offer);

    if (this.videoTransceiver?.mid) {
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

    if (tracksToPublish.length === 0) {
      return;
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
    const tracks: PublishedTrackDescriptor[] = [];
    if (this.videoTransceiver) {
      tracks.push({ kind: 'video', trackName: this.localVideoTrackName });
    }
    if (this.audioTransceiver) {
      tracks.push({ kind: 'audio', trackName: this.localAudioTrackName });
    }
    this.bridge.broadcast({
      type: 'sfu-announce',
      room: this.roomName,
      unitId: this.config.unit,
      unitName: this.config.unitName,
      sessionId: this.sessionId,
      audioActive: Boolean(this.audioTransceiver?.sender.track),
      tracks,
    });
  }

  private enqueueNegotiation<T>(task: () => Promise<T>): Promise<T> {
    const run = this.negotiationChain.then(task);
    this.negotiationChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async handlePeerAnnounce(announce: SfuPeerAnnounce): Promise<void> {
    if (this.disconnected || announce.room !== this.roomName) {
      return;
    }

    if (announce.type === 'sfu-leave') {
      if (this.remotePeers.has(announce.unitId)) {
        this.removeRemotePeer(announce.unitId);
        this.emitPeers();
      }
      return;
    }

    const nextAudioMuted =
      announce.audioActive === undefined
        ? !announce.tracks.some((t) => t.kind === 'audio')
        : !announce.audioActive;

    let peer = this.remotePeers.get(announce.unitId);
    let audioMutedChanged = false;
    if (!peer || peer.sessionId !== announce.sessionId) {
      peer = {
        unitId: announce.unitId,
        name: announce.unitName,
        sessionId: announce.sessionId,
        subscribedTrackNames: new Set(),
        stream: new MediaStream(),
        videoTrack: null,
        audioTrack: null,
        audioMuted: nextAudioMuted,
        lastSeenAt: Date.now(),
      };
      this.remotePeers.set(announce.unitId, peer);
      audioMutedChanged = true;
    } else if (peer.audioMuted !== nextAudioMuted) {
      peer.audioMuted = nextAudioMuted;
      audioMutedChanged = true;
    }
    peer.lastSeenAt = Date.now();

    const hasMissing = announce.tracks.some(
      (t) => !peer!.subscribedTrackNames.has(t.trackName),
    );
    if (!hasMissing || !this.pc) {
      if (audioMutedChanged) {
        this.emitPeers();
      }
      return;
    }

    await this.enqueueNegotiation(async () => {
      if (this.disconnected || !this.pc || !peer) {
        return;
      }
      const missingTracks = announce.tracks.filter(
        (t) => !peer!.subscribedTrackNames.has(t.trackName),
      );
      if (missingTracks.length === 0) {
        return;
      }

      for (const item of missingTracks) {
        peer.subscribedTrackNames.add(item.trackName);
      }

      try {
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
              ...this.buildAuthHeaders(this.config),
            },
            body: JSON.stringify({
              sessionId: this.sessionId,
              sessionDescription: { type: answer.type, sdp: answer.sdp },
            }),
          });
        }

        this.emitPeers();
      } catch (err) {
        for (const item of missingTracks) {
          peer.subscribedTrackNames.delete(item.trackName);
        }
        console.warn('[SAEA Cloudflare SFU] Falha ao puxar trilhas do par:', err);
      }
    });
  }

  private buildAuthHeaders(cfg: PortalConfig | null): Record<string, string> {
    if (!cfg) {
      return {};
    }
    return {
      ...(cfg.accessKey ? { 'X-Portal-Key': cfg.accessKey } : {}),
      ...(cfg.deviceId && cfg.deviceToken
        ? {
            'X-Device-Id': cfg.deviceId,
            'X-Device-Token': cfg.deviceToken,
          }
        : {}),
    };
  }

  private async callTracksApi(payload: {
    sessionDescription?: { type: string; sdp?: string };
    tracks?: Array<Record<string, unknown>>;
  }): Promise<CfSfuTrackResponse> {
    const resp = await fetch('/api/sfu/tracks', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...this.buildAuthHeaders(this.config),
      },
      body: JSON.stringify({
        sessionId: this.sessionId,
        ...(payload.sessionDescription
          ? { sessionDescription: payload.sessionDescription }
          : {}),
        ...(Array.isArray(payload.tracks) ? { tracks: payload.tracks } : {}),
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

  private removeRemotePeer(unitId: string): void {
    const peer = this.remotePeers.get(unitId);
    if (!peer) {
      return;
    }
    for (const [mid, owner] of this.midOwner.entries()) {
      if (owner === peer || owner.unitId === unitId) {
        this.midOwner.delete(mid);
      }
    }
    this.remotePeers.delete(unitId);
  }

  private emitPeers(): void {
    this.events.onPeersChange(this.getPeers());
  }
}
