import type { QualityPreset } from '../config/presets';
import { StatsCollector } from '../diagnostics/stats-collector';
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

type LocalSignalMessage = (
  | {
      type: 'announce';
      fromId: string;
      unit: string;
      unitName: string;
      audioActive: boolean;
    }
  | {
      type: 'heartbeat';
      fromId: string;
      unit: string;
      unitName: string;
      audioActive: boolean;
    }
  | {
      type: 'offer';
      fromId: string;
      toId: string;
      sdp: RTCSessionDescriptionInit;
    }
  | {
      type: 'answer';
      fromId: string;
      toId: string;
      sdp: RTCSessionDescriptionInit;
    }
  | {
      type: 'ice';
      fromId: string;
      toId: string;
      candidate: RTCIceCandidateInit;
    }
  | {
      type: 'leave';
      fromId: string;
    }
  | {
      type: 'portal-signal';
      fromId: string;
      signal: PortalSignal;
    }
) & { msgId?: string };

interface PeerSession {
  id: string;
  unit: string;
  name: string;
  pc: RTCPeerConnection;
  stream: MediaStream;
  videoTrack: MediaStreamTrack | null;
  audioTrack: MediaStreamTrack | null;
  audioMuted: boolean;
  videoSender: RTCRtpSender | null;
  audioSender: RTCRtpSender | null;
  makingOffer: boolean;
  ignoreOffer: boolean;
  lastSeenAt: number;
  connectionState: RTCPeerConnectionState;
  iceRestartTimer: number | null;
}

export class LocalWebRtcTransport implements PortalTransport {
  readonly kind = 'local' as const;

  private readonly events: TransportEvents;
  private readonly iceServers: RTCIceServer[];
  private readonly statsCollector = new StatsCollector();
  private readonly peers = new Map<string, PeerSession>();
  private readonly seenMsgIds = new Set<string>();

  private selfId = '';
  private roomName = '';
  private config: PortalConfig | null = null;
  private channel: BroadcastChannel | null = null;
  private eventSource: EventSource | null = null;
  private lanBridgeReady = false;
  private msgSeq = 0;
  private localVideoTrack: MediaStreamTrack | null = null;
  private localAudioTrack: MediaStreamTrack | null = null;
  private currentPreset: QualityPreset | null = null;
  private heartbeatTimer: number | null = null;
  private pruneTimer: number | null = null;
  private disconnected = false;

  constructor(events: TransportEvents, iceServers: RTCIceServer[] = []) {
    this.events = events;
    this.iceServers =
      iceServers.length > 0 ? iceServers : [{ urls: 'stun:stun.cloudflare.com:3478' }];
  }

  async connect(input: TransportConnectInput): Promise<void> {
    await this.disconnect();

    this.disconnected = false;
    this.config = input.config;
    this.roomName = input.roomName;
    this.localVideoTrack = input.videoTrack;
    this.localAudioTrack = input.audioTrack;
    this.currentPreset = input.preset;

    const suffix =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID().slice(0, 8)
        : Math.random().toString(36).slice(2, 10);
    this.selfId = `${input.config.unit}-${suffix}`;

    this.events.onStatusChange('connecting', 'Abrindo canal WebRTC local...');

    if (typeof BroadcastChannel !== 'undefined') {
      this.channel = new BroadcastChannel(`saea-portal-${input.roomName}`);
      this.channel.onmessage = (event: MessageEvent<LocalSignalMessage>) => {
        void this.handleSignal(event.data);
      };
    }

    const lanConnected = await this.tryConnectLanBridge(input.roomName);

    if (!this.channel && !lanConnected) {
      this.events.onStatusChange('error', 'BroadcastChannel e ponte LAN indisponíveis.');
      this.events.onError('Nenhum canal de sinalização local disponível neste navegador.');
      return;
    }

    this.events.onStatusChange(
      'connected',
      lanConnected ? 'Canal local + Wi-Fi ativo' : 'Canal local ativo',
    );

    this.postSignal({
      type: 'announce',
      fromId: this.selfId,
      unit: input.config.unit,
      unitName: input.config.unitName,
      audioActive: Boolean(this.localAudioTrack),
    });

    this.heartbeatTimer = window.setInterval(() => {
      if (this.disconnected || !this.config) {
        return;
      }
      this.postSignal({
        type: 'heartbeat',
        fromId: this.selfId,
        unit: this.config.unit,
        unitName: this.config.unitName,
        audioActive: Boolean(this.localAudioTrack),
      });
    }, 4000);

    this.pruneTimer = window.setInterval(() => {
      const now = Date.now();
      let changed = false;
      for (const [peerId, session] of this.peers.entries()) {
        if (now - session.lastSeenAt > 12_000) {
          this.closePeer(peerId);
          changed = true;
        }
      }
      if (changed) {
        this.emitPeers();
      }
    }, 3000);
  }

  async disconnect(): Promise<void> {
    this.disconnected = true;

    if (this.heartbeatTimer !== null) {
      window.clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.pruneTimer !== null) {
      window.clearInterval(this.pruneTimer);
      this.pruneTimer = null;
    }

    if ((this.channel || this.lanBridgeReady) && this.selfId) {
      this.postSignal({ type: 'leave', fromId: this.selfId });
    }

    for (const peerId of Array.from(this.peers.keys())) {
      this.closePeer(peerId);
    }
    this.peers.clear();

    if (this.eventSource) {
      this.eventSource.close();
      this.eventSource = null;
    }
    this.lanBridgeReady = false;
    this.seenMsgIds.clear();

    if (this.channel) {
      this.channel.close();
      this.channel = null;
    }

    this.statsCollector.reset();
    this.emitPeers();
  }

  async publishVideoTrack(
    track: MediaStreamTrack | null,
    preset: QualityPreset,
  ): Promise<void> {
    this.localVideoTrack = track;
    this.currentPreset = preset;

    if (!track) {
      for (const session of this.peers.values()) {
        if (session.videoSender) {
          await session.videoSender.replaceTrack(null);
        }
      }
      return;
    }

    for (const session of this.peers.values()) {
      if (session.videoSender) {
        await session.videoSender.replaceTrack(track);
        await this.applyVideoEncoding(session.videoSender, preset);
      } else {
        const localStream = new MediaStream([track]);
        session.videoSender = session.pc.addTrack(track, localStream);
        await this.applyVideoEncoding(session.videoSender, preset);
      }
    }
  }

  async setAudioTrack(track: MediaStreamTrack | null): Promise<void> {
    this.localAudioTrack = track;

    for (const session of this.peers.values()) {
      if (session.audioSender) {
        await session.audioSender.replaceTrack(track);
      } else if (track) {
        const localStream = new MediaStream([track]);
        session.audioSender = session.pc.addTrack(track, localStream);
      }
    }

    if (this.config && (this.channel || this.lanBridgeReady)) {
      this.postSignal({
        type: 'heartbeat',
        fromId: this.selfId,
        unit: this.config.unit,
        unitName: this.config.unitName,
        audioActive: Boolean(track),
      });
    }
  }

  async sendSignal(signal: PortalSignal): Promise<void> {
    if (this.disconnected || (!this.channel && !this.lanBridgeReady) || !this.selfId) {
      return;
    }
    this.postSignal({
      type: 'portal-signal',
      fromId: this.selfId,
      signal,
    });
  }

  async collectStats(): Promise<Partial<DiagnosticsSnapshot>> {
    const reports: RTCStatsReport[] = [];
    for (const session of this.peers.values()) {
      try {
        reports.push(await session.pc.getStats());
      } catch {
        // Ignore transient peer closure
      }
    }
    return this.statsCollector.collectFromReports(reports);
  }

  getPeers(): RemotePeerFeed[] {
    const list: RemotePeerFeed[] = [];
    for (const session of this.peers.values()) {
      list.push({
        id: session.id,
        name: session.name,
        stream: session.stream,
        videoTrack: session.videoTrack,
        audioTrack: session.audioTrack,
        hasVideo: Boolean(session.videoTrack),
        hasAudio: Boolean(session.audioTrack),
        audioMuted: session.audioMuted,
        connectionQuality:
          session.connectionState === 'connected' ? 'excellent' : 'unknown',
        lastSeenAt: session.lastSeenAt,
      });
    }
    return list;
  }

  private async tryConnectLanBridge(roomName: string): Promise<boolean> {
    if (typeof EventSource === 'undefined' || typeof fetch === 'undefined') {
      return false;
    }

    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 1500);
    try {
      const probe = await fetch('/__saea_lan_signal?probe=1', {
        signal: controller.signal,
        cache: 'no-store',
      });
      if (!probe.ok || probe.headers.get('x-saea-lan-signal') !== '1') {
        return false;
      }
    } catch {
      return false;
    } finally {
      window.clearTimeout(timer);
    }

    if (this.disconnected) {
      return false;
    }

    return await new Promise<boolean>((resolve) => {
      const sseUrl = `/__saea_lan_signal?room=${encodeURIComponent(roomName)}&clientId=${encodeURIComponent(this.selfId)}`;
      const es = new EventSource(sseUrl);
      this.eventSource = es;
      let settled = false;

      const openTimeout = window.setTimeout(() => {
        if (!settled) {
          settled = true;
          resolve(false);
        }
      }, 2500);

      es.onopen = () => {
        window.clearTimeout(openTimeout);
        this.lanBridgeReady = true;
        if (!settled) {
          settled = true;
          resolve(true);
        }
        if (this.config && !this.disconnected) {
          this.postSignal({
            type: 'announce',
            fromId: this.selfId,
            unit: this.config.unit,
            unitName: this.config.unitName,
            audioActive: Boolean(this.localAudioTrack),
          });
        }
      };

      es.onmessage = (event) => {
        try {
          const parsed = JSON.parse(String(event.data)) as LocalSignalMessage;
          void this.handleSignal(parsed);
        } catch {
          // Ignore malformed LAN signal
        }
      };

      es.onerror = () => {
        if (this.disconnected) {
          es.close();
          return;
        }
        if (!settled) {
          window.clearTimeout(openTimeout);
          settled = true;
          resolve(false);
        }
      };
    });
  }

  private postSignal(msg: LocalSignalMessage): void {
    const stamped: LocalSignalMessage = msg.msgId
      ? msg
      : { ...msg, msgId: `${this.selfId}-${++this.msgSeq}` };

    if (stamped.msgId) {
      this.rememberMessageId(stamped.msgId);
    }

    try {
      this.channel?.postMessage(stamped);
    } catch {
      // Ignore closed channel
    }

    if (this.lanBridgeReady && this.roomName && typeof fetch !== 'undefined') {
      void fetch('/__saea_lan_signal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          room: this.roomName,
          fromId: this.selfId,
          payload: stamped,
        }),
      }).catch(() => {});
    }
  }

  private rememberMessageId(msgId: string): void {
    this.seenMsgIds.add(msgId);
    if (this.seenMsgIds.size > 500) {
      const oldest = this.seenMsgIds.values().next().value;
      if (oldest) {
        this.seenMsgIds.delete(oldest);
      }
    }
  }

  private async handleSignal(msg: LocalSignalMessage): Promise<void> {
    if (this.disconnected || !msg || msg.fromId === this.selfId) {
      return;
    }
    if (msg.msgId) {
      if (this.seenMsgIds.has(msg.msgId)) {
        return;
      }
      this.rememberMessageId(msg.msgId);
    }

    if (msg.type === 'announce') {
      const isNew = !this.peers.has(msg.fromId);
      const session = this.ensurePeer(msg.fromId, msg.unit, msg.unitName);
      session.lastSeenAt = Date.now();
      session.audioMuted = !msg.audioActive;

      if (isNew && this.config) {
        this.postSignal({
          type: 'announce',
          fromId: this.selfId,
          unit: this.config.unit,
          unitName: this.config.unitName,
          audioActive: Boolean(this.localAudioTrack),
        });
      }
      this.emitPeers();
      return;
    }

    if (msg.type === 'heartbeat') {
      const existed = this.peers.has(msg.fromId);
      const session = this.ensurePeer(msg.fromId, msg.unit, msg.unitName);
      session.lastSeenAt = Date.now();
      session.audioMuted = !msg.audioActive;
      if (!existed && this.config) {
        this.postSignal({
          type: 'announce',
          fromId: this.selfId,
          unit: this.config.unit,
          unitName: this.config.unitName,
          audioActive: Boolean(this.localAudioTrack),
        });
      }
      this.emitPeers();
      return;
    }

    if (msg.type === 'leave') {
      if (this.peers.has(msg.fromId)) {
        this.closePeer(msg.fromId);
        this.emitPeers();
      }
      return;
    }

    if (msg.type === 'portal-signal') {
      const peerUnit = this.peers.get(msg.fromId)?.unit;
      const peerName = this.peers.get(msg.fromId)?.name;
      const clean = sanitizeIncomingSignal(
        msg.signal,
        peerUnit ? { unit: peerUnit, name: peerName } : undefined,
      );
      if (clean) {
        this.events.onSignal?.(clean);
      }
      return;
    }

    if (msg.toId !== this.selfId) {
      return;
    }

    const session = this.peers.get(msg.fromId);
    if (!session) {
      return;
    }
    session.lastSeenAt = Date.now();

    if (msg.type === 'offer') {
      const polite = this.selfId < msg.fromId;
      const offerCollision =
        session.makingOffer || session.pc.signalingState !== 'stable';
      session.ignoreOffer = !polite && offerCollision;

      if (session.ignoreOffer) {
        return;
      }

      try {
        await session.pc.setRemoteDescription(msg.sdp);
        await session.pc.setLocalDescription();
        if (session.pc.localDescription) {
          this.postSignal({
            type: 'answer',
            fromId: this.selfId,
            toId: msg.fromId,
            sdp: session.pc.localDescription.toJSON(),
          });
        }
      } catch (err) {
        this.events.onError(
          err instanceof Error ? err.message : 'Falha na negociação SDP local.',
        );
      }
      return;
    }

    if (msg.type === 'answer') {
      if (session.pc.signalingState === 'have-local-offer') {
        try {
          await session.pc.setRemoteDescription(msg.sdp);
        } catch {
          // Ignore stale answer
        }
      }
      return;
    }

    if (msg.type === 'ice') {
      try {
        await session.pc.addIceCandidate(msg.candidate);
      } catch {
        if (!session.ignoreOffer) {
          // Ignore benign ICE race
        }
      }
    }
  }

  private ensurePeer(remoteId: string, unit: string, name: string): PeerSession {
    const existing = this.peers.get(remoteId);
    if (existing) {
      existing.name = name;
      return existing;
    }

    const pc = new RTCPeerConnection({ iceServers: this.iceServers });
    const stream = new MediaStream();

    const session: PeerSession = {
      id: remoteId,
      unit,
      name,
      pc,
      stream,
      videoTrack: null,
      audioTrack: null,
      audioMuted: true,
      videoSender: null,
      audioSender: null,
      makingOffer: false,
      ignoreOffer: false,
      lastSeenAt: Date.now(),
      connectionState: pc.connectionState,
      iceRestartTimer: null,
    };

    this.peers.set(remoteId, session);

    if (this.localVideoTrack) {
      const localStream = new MediaStream([this.localVideoTrack]);
      session.videoSender = pc.addTrack(this.localVideoTrack, localStream);
      if (this.currentPreset) {
        void this.applyVideoEncoding(session.videoSender, this.currentPreset);
      }
    }

    if (this.localAudioTrack) {
      const audioStream = new MediaStream([this.localAudioTrack]);
      session.audioSender = pc.addTrack(this.localAudioTrack, audioStream);
    }

    pc.onnegotiationneeded = async () => {
      // Para evitar oferta dupla inicial, o par com ID maior inicia na criação;
      // renegociações posteriores em estado stable funcionam nos dois sentidos.
      if (pc.localDescription === null && this.selfId < remoteId) {
        return;
      }

      try {
        session.makingOffer = true;
        await pc.setLocalDescription();
        if (pc.localDescription) {
          this.postSignal({
            type: 'offer',
            fromId: this.selfId,
            toId: remoteId,
            sdp: pc.localDescription.toJSON(),
          });
        }
      } catch {
        // Ignore transient negotiation race
      } finally {
        session.makingOffer = false;
      }
    };

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        this.postSignal({
          type: 'ice',
          fromId: this.selfId,
          toId: remoteId,
          candidate: event.candidate.toJSON(),
        });
      }
    };

    pc.ontrack = (event) => {
      const track = event.track;
      if (track.kind === 'video') {
        if (session.videoTrack && session.videoTrack !== track) {
          session.stream.removeTrack(session.videoTrack);
        }
        session.videoTrack = track;
        if (!session.stream.getTracks().includes(track)) {
          session.stream.addTrack(track);
        }
      } else if (track.kind === 'audio') {
        if (session.audioTrack && session.audioTrack !== track) {
          session.stream.removeTrack(session.audioTrack);
        }
        session.audioTrack = track;
        if (!session.stream.getTracks().includes(track)) {
          session.stream.addTrack(track);
        }
      }
      this.emitPeers();
    };

    pc.onconnectionstatechange = () => {
      session.connectionState = pc.connectionState;
      if (pc.connectionState === 'connected') {
        if (session.iceRestartTimer !== null) {
          window.clearTimeout(session.iceRestartTimer);
          session.iceRestartTimer = null;
        }
        if (session.videoSender && this.currentPreset) {
          void this.applyVideoEncoding(session.videoSender, this.currentPreset);
        }
      } else if (pc.connectionState === 'failed' && !this.disconnected) {
        try {
          pc.restartIce();
        } catch {
          // Ignore
        }
        if (session.iceRestartTimer === null) {
          session.iceRestartTimer = window.setTimeout(() => {
            session.iceRestartTimer = null;
            if (
              !this.disconnected &&
              this.peers.get(remoteId) === session &&
              (session.pc.connectionState === 'failed' ||
                session.pc.connectionState === 'disconnected')
            ) {
              this.closePeer(remoteId);
              this.emitPeers();
            }
          }, 6000);
        }
      }
      this.emitPeers();
    };

    return session;
  }

  private async applyVideoEncoding(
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
      // Alguns drivers/navegadores ignoram setParameters antes do SDP completo
    }
  }

  private closePeer(peerId: string): void {
    const session = this.peers.get(peerId);
    if (!session) {
      return;
    }
    if (session.iceRestartTimer !== null) {
      window.clearTimeout(session.iceRestartTimer);
      session.iceRestartTimer = null;
    }
    try {
      session.pc.onnegotiationneeded = null;
      session.pc.onicecandidate = null;
      session.pc.ontrack = null;
      session.pc.onconnectionstatechange = null;
      session.pc.close();
    } catch {
      // Ignore
    }
    this.peers.delete(peerId);
  }

  private emitPeers(): void {
    this.events.onPeersChange(this.getPeers());
  }
}
