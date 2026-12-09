import {
  AudioPresets,
  ConnectionQuality,
  DisconnectReason,
  LocalVideoTrack,
  Room,
  RoomEvent,
  Track,
  VideoPreset,
  VideoPresets,
  VideoQuality,
  type LocalTrackPublication,
  type Participant,
  type RemoteAudioTrack,
  type RemoteParticipant,
  type RemoteTrackPublication,
  type RemoteVideoTrack,
} from 'livekit-client';
import {
  AMBIENT_PROFILES,
  type QualityPreset,
  type SimulcastLayerKey,
} from '../config/presets';
import { StatsCollector } from '../diagnostics/stats-collector';
import type {
  DiagnosticsSnapshot,
  PortalConfig,
  PortalSignal,
  RemotePeerFeed,
  VideoCodecPreference,
} from '../types/portal';
import { sanitizeIncomingSignal } from './signal-sanitizer';
import type {
  PortalTransport,
  TransportConnectInput,
  TransportEvents,
} from './types';

interface TokenApiResponse {
  provider: string;
  url?: string;
  token?: string | null;
  expiresAt?: number;
  message?: string;
  error?: string;
}

const SIMULCAST_MAP: Record<SimulcastLayerKey, VideoPreset> = {
  h180: new VideoPreset(320, 180, 220_000, 15),
  h360: new VideoPreset(640, 360, 550_000, 24),
  h720: VideoPresets.h720,
  h1080: VideoPresets.h1080,
};

const SIGNAL_TOPIC = 'saea-portal';

export class LiveKitTransport implements PortalTransport {
  readonly kind = 'livekit' as const;

  private readonly events: TransportEvents;
  private readonly statsCollector = new StatsCollector();
  private readonly attachedVideo = new Map<
    string,
    { track: RemoteVideoTrack; el: HTMLVideoElement }
  >();
  private readonly attachedAudio = new Map<
    string,
    { track: RemoteAudioTrack; el: HTMLAudioElement }
  >();
  private readonly activeSpeakerIds = new Set<string>();
  private readonly peerStreamCache = new Map<string, { sig: string; stream: MediaStream | null }>();
  private readonly peerVideoState = new Map<string, string>();
  private readonly trafficByteCounters = new Map<string, number>();
  private readonly textDecoder = new TextDecoder();
  private readonly textEncoder = new TextEncoder();

  private room: Room | null = null;
  private config: PortalConfig | null = null;
  private videoPub: LocalTrackPublication | null = null;
  private currentVideoTrack: MediaStreamTrack | null = null;
  private currentAudioTrack: MediaStreamTrack | null = null;
  private preferredCodec: VideoCodecPreference = 'vp8';
  private lastPreset: QualityPreset | null = null;
  private baselineEncodings: Array<{ maxBitrate?: number; maxFramerate?: number }> | null = null;
  private emptyRoomTimer: number | null = null;
  private ambientRetryTimer: number | null = null;
  private videoOpQueue: Promise<void> = Promise.resolve();
  private audioOpQueue: Promise<void> = Promise.resolve();
  private privacyPaused = false;
  private ambientMode = false;
  private manualDisconnect = false;

  constructor(events: TransportEvents) {
    this.events = events;
  }

  async connect(input: TransportConnectInput): Promise<void> {
    await this.disconnect();

    this.manualDisconnect = false;
    this.config = input.config;
    this.lastPreset = input.preset;
    this.preferredCodec = input.config.codec ?? 'vp8';
    this.events.onStatusChange('connecting', 'Solicitando credenciais do SFU...');

    const tokenAbort = new AbortController();
    const tokenTimeout = window.setTimeout(() => tokenAbort.abort(), 12_000);
    let tokenResp: Response;
    try {
      tokenResp = await fetch('/api/token', {
        method: 'POST',
        signal: tokenAbort.signal,
        headers: {
          'Content-Type': 'application/json',
          ...(input.config.accessKey ? { 'X-Portal-Key': input.config.accessKey } : {}),
          ...(input.config.deviceId && input.config.deviceToken
            ? {
                'X-Device-Id': input.config.deviceId,
                'X-Device-Token': input.config.deviceToken,
              }
            : {}),
        },
        body: JSON.stringify({
          room: input.roomName,
          unit: input.config.unit,
          name: input.config.unitName,
          transport: 'livekit',
          accessKey: input.config.accessKey,
        }),
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        const msg = 'Tempo esgotado ao solicitar credenciais do SFU (/api/token).';
        this.events.onStatusChange('error', msg);
        throw new Error(msg);
      }
      throw err;
    } finally {
      window.clearTimeout(tokenTimeout);
    }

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
      reconnectPolicy: {
        nextRetryDelayInMs(context) {
          if (context.retryCount >= 10) {
            return null;
          }
          const delays = [500, 1000, 2000, 3000, 5000, 7000, 10_000, 10_000, 10_000, 10_000];
          return delays[context.retryCount] ?? 10_000;
        },
      },
      publishDefaults: {
        simulcast: true,
        videoCodec: this.preferredCodec,
        backupCodec:
          this.preferredCodec === 'vp8' ? false : { codec: 'vp8' },
        dtx: true,
      },
    });

    this.room = room;
    this.bindRoomEvents(room);

    this.events.onStatusChange('connecting', 'Conectando ao SFU em tempo real...');
    await room.connect(data.url, data.token, {
      autoSubscribe: true,
      maxRetries: 2,
      peerConnectionTimeout: 15_000,
    });

    await this.publishVideoTrack(input.videoTrack, input.preset, {
      isSimulated: input.isSimulatedCamera,
    });
    if (input.audioTrack && input.audioTrack.readyState === 'live') {
      await this.setAudioTrack(input.audioTrack);
    }

    this.events.onStatusChange('connected', 'Conectado ao SFU');
    this.syncEmptyRoomUpstream();
    this.emitPeers();
  }

  async disconnect(): Promise<void> {
    this.manualDisconnect = true;
    this.clearEmptyRoomTimer();
    this.clearAmbientRetryTimer();
    this.detachAllAttachedMedia();
    this.activeSpeakerIds.clear();
    this.peerStreamCache.clear();
    this.peerVideoState.clear();
    this.trafficByteCounters.clear();
    this.privacyPaused = false;
    this.ambientMode = false;

    const room = this.room;
    this.room = null;
    this.videoPub = null;
    this.baselineEncodings = null;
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

  async publishVideoTrack(
    track: MediaStreamTrack | null,
    preset: QualityPreset,
    options?: { isSimulated?: boolean },
  ): Promise<void> {
    const run = this.videoOpQueue.then(() =>
      this.publishVideoTrackInternal(track, preset, options),
    );
    this.videoOpQueue = run.catch(() => {});
    return run;
  }

  private async publishVideoTrackInternal(
    track: MediaStreamTrack | null,
    preset: QualityPreset,
    options?: { isSimulated?: boolean },
  ): Promise<void> {
    if (!this.room) {
      return;
    }

    this.lastPreset = preset;
    const skipSimulatedUpload = Boolean(options?.isSimulated && !this.config?.demoCamera);
    if (!track || skipSimulatedUpload) {
      if (this.currentVideoTrack) {
        try {
          await this.room.localParticipant.unpublishTrack(this.currentVideoTrack, false);
        } catch {
          // Ignore
        }
        this.videoPub = null;
        this.currentVideoTrack = null;
        this.baselineEncodings = null;
      }
      return;
    }

    const existingPub = this.videoPub;
    const existingLocalTrack = existingPub?.track;

    if (existingLocalTrack instanceof LocalVideoTrack && !existingLocalTrack.isStopped) {
      try {
        if (this.currentVideoTrack !== track) {
          await existingLocalTrack.replaceTrack(track, true);
          this.currentVideoTrack = track;
        }
        if (this.privacyPaused) {
          await existingLocalTrack.pauseUpstream().catch(() => {});
        } else {
          if (this.ambientMode) {
            await this.applyLocalSenderPreset(existingLocalTrack, preset, true);
          } else {
            await this.applyLocalSenderPreset(existingLocalTrack, preset, false);
          }
          this.syncEmptyRoomUpstream();
        }
        return;
      } catch {
        // Fallback to clean unpublish + publish if driver/track swap fails
      }
    }

    if (this.currentVideoTrack && this.currentVideoTrack !== track) {
      try {
        await this.room.localParticipant.unpublishTrack(this.currentVideoTrack, false);
      } catch {
        // Ignore if already unpublished
      }
    }

    const gridResolution = this.config?.traffic?.gridResolution ?? '180p';
    let selectedKeys = preset.simulcastLayers;
    if (gridResolution === '360p') {
      selectedKeys = selectedKeys.filter((k) => k !== 'h180');
    } else if (gridResolution === '720p') {
      const hi = selectedKeys.filter((k) => k === 'h720' || k === 'h1080');
      selectedKeys = hi.length > 0 ? hi : selectedKeys.filter((k) => k !== 'h180');
    }
    if (selectedKeys.length === 0) {
      selectedKeys = ['h360'];
    }
    const layers = selectedKeys.map((key) => SIMULCAST_MAP[key]);

    this.baselineEncodings = null;
    this.videoPub = await this.room.localParticipant.publishTrack(track, {
      name: 'camera',
      source: Track.Source.Camera,
      simulcast: true,
      videoCodec: this.preferredCodec,
      backupCodec: this.preferredCodec === 'vp8' ? false : { codec: 'vp8' },
      videoEncoding: {
        maxBitrate: preset.maxBitrate,
        maxFramerate: preset.frameRate,
      },
      videoSimulcastLayers: layers,
    });
    this.currentVideoTrack = track;

    const publishedLocal = this.videoPub?.track;
    if (publishedLocal instanceof LocalVideoTrack && !publishedLocal.isStopped) {
      if (this.privacyPaused) {
        await publishedLocal.pauseUpstream().catch(() => {});
      } else {
        if (this.ambientMode) {
          await this.applyLocalSenderPreset(publishedLocal, preset, true);
        }
        this.syncEmptyRoomUpstream();
      }
    }
  }

  async setAudioTrack(track: MediaStreamTrack | null): Promise<void> {
    const run = this.audioOpQueue.then(() => this.setAudioTrackInternal(track));
    this.audioOpQueue = run.catch(() => {});
    return run;
  }

  private async setAudioTrackInternal(track: MediaStreamTrack | null): Promise<void> {
    const liveTrack = track && track.readyState === 'live' ? track : null;
    if (!this.room) {
      this.currentAudioTrack = null;
      return;
    }

    let alreadyPublished = false;
    const existingAudioTracks: Array<LocalVideoTrack | NonNullable<LocalTrackPublication['track']>> = [];
    for (const pub of this.room.localParticipant.trackPublications.values()) {
      if (pub.kind === Track.Kind.Audio && pub.track) {
        if (liveTrack && pub.track.mediaStreamTrack === liveTrack) {
          alreadyPublished = true;
        } else {
          existingAudioTracks.push(pub.track);
        }
      }
    }

    for (const oldTrack of existingAudioTracks) {
      try {
        await this.room.localParticipant.unpublishTrack(oldTrack, false);
      } catch {
        // Ignore
      }
    }

    if (this.currentAudioTrack && this.currentAudioTrack !== liveTrack) {
      try {
        await this.room.localParticipant.unpublishTrack(this.currentAudioTrack, false);
      } catch {
        // Ignore
      }
    }

    if (alreadyPublished && liveTrack) {
      this.currentAudioTrack = liveTrack;
      return;
    }

    if (liveTrack) {
      await this.room.localParticipant.publishTrack(liveTrack, {
        name: 'microphone',
        source: Track.Source.Microphone,
        dtx: true,
        audioPreset: AudioPresets.speech,
      });
      this.currentAudioTrack = liveTrack;
    } else {
      this.currentAudioTrack = null;
    }
  }

  attachPeerMedia(
    peerId: string,
    videoEl: HTMLVideoElement,
    audioEl: HTMLAudioElement,
  ): boolean {
    if (!this.room) {
      return false;
    }

    const participant = this.findRemoteParticipant(peerId);
    if (!participant) {
      return false;
    }

    let remoteVideo: RemoteVideoTrack | null = null;
    let remoteAudio: RemoteAudioTrack | null = null;

    for (const pub of participant.trackPublications.values()) {
      const typedPub = pub as RemoteTrackPublication;
      if (typedPub.kind === Track.Kind.Video && typedPub.track && !typedPub.isMuted) {
        remoteVideo = typedPub.track as RemoteVideoTrack;
      }
      if (typedPub.kind === Track.Kind.Audio && typedPub.track) {
        remoteAudio = typedPub.track as RemoteAudioTrack;
      }
    }

    const prevVideo = this.attachedVideo.get(peerId);
    if (prevVideo && (prevVideo.track !== remoteVideo || prevVideo.el !== videoEl)) {
      try {
        prevVideo.track.detach(prevVideo.el);
      } catch {
        // Ignore
      }
      this.attachedVideo.delete(peerId);
    }

    if (remoteVideo) {
      const current = this.attachedVideo.get(peerId);
      if (!current || current.track !== remoteVideo || current.el !== videoEl) {
        remoteVideo.attach(videoEl);
        this.attachedVideo.set(peerId, { track: remoteVideo, el: videoEl });
      }
    }

    const prevAudio = this.attachedAudio.get(peerId);
    if (prevAudio && (prevAudio.track !== remoteAudio || prevAudio.el !== audioEl)) {
      try {
        prevAudio.track.detach(prevAudio.el);
      } catch {
        // Ignore
      }
      this.attachedAudio.delete(peerId);
    }

    if (remoteAudio) {
      const current = this.attachedAudio.get(peerId);
      if (!current || current.track !== remoteAudio || current.el !== audioEl) {
        remoteAudio.attach(audioEl);
        this.attachedAudio.set(peerId, { track: remoteAudio, el: audioEl });
      }
    }

    return true;
  }

  detachPeerMedia(
    peerId: string,
    videoEl: HTMLVideoElement,
    audioEl: HTMLAudioElement,
  ): void {
    const prevVideo = this.attachedVideo.get(peerId);
    if (prevVideo) {
      try {
        prevVideo.track.detach(videoEl);
      } catch {
        // Ignore
      }
      this.attachedVideo.delete(peerId);
    }

    const prevAudio = this.attachedAudio.get(peerId);
    if (prevAudio) {
      try {
        prevAudio.track.detach(audioEl);
      } catch {
        // Ignore
      }
      this.attachedAudio.delete(peerId);
    }
  }

  setPeerVideoVisible(
    peerId: string,
    visible: boolean,
    quality: 'low' | 'medium' | 'high' | 'auto' = 'auto',
  ): void {
    const participant = this.findRemoteParticipant(peerId);
    if (!participant) {
      return;
    }

    const desiredKey = `${visible ? '1' : '0'}:${quality}`;
    let hasVideoPub = false;
    for (const pub of participant.trackPublications.values()) {
      if ((pub as RemoteTrackPublication).kind === Track.Kind.Video) {
        hasVideoPub = true;
        break;
      }
    }
    if (!hasVideoPub) {
      return;
    }

    if (this.peerVideoState.get(peerId) === desiredKey) {
      return;
    }
    this.peerVideoState.set(peerId, desiredKey);

    for (const pub of participant.trackPublications.values()) {
      const typedPub = pub as RemoteTrackPublication;
      if (typedPub.kind === Track.Kind.Video) {
        typedPub.setEnabled(visible);
        if (visible) {
          if (quality === 'low') {
            typedPub.setVideoQuality(VideoQuality.LOW);
          } else if (quality === 'medium') {
            typedPub.setVideoQuality(VideoQuality.MEDIUM);
          } else {
            typedPub.setVideoQuality(VideoQuality.HIGH);
          }
        }
      }
    }
  }

  async setPrivacyPaused(paused: boolean): Promise<void> {
    this.privacyPaused = paused;
    const localTrack = this.videoPub?.track;
    if (!(localTrack instanceof LocalVideoTrack) || localTrack.isStopped) {
      return;
    }
    try {
      if (paused) {
        await localTrack.pauseUpstream();
      } else if (this.room && this.room.remoteParticipants.size > 0) {
        await localTrack.resumeUpstream();
      }
    } catch {
      // Ignore transient pause/resume errors
    }
  }

  async setAmbientMode(ambient: boolean, preset: QualityPreset): Promise<void> {
    this.ambientMode = ambient;
    const localTrack = this.videoPub?.track;
    if (!(localTrack instanceof LocalVideoTrack) || localTrack.isStopped) {
      return;
    }
    await this.applyLocalSenderPreset(localTrack, preset, ambient);
  }

  async sendSignal(signal: PortalSignal): Promise<void> {
    if (!this.room) {
      return;
    }
    const payload = this.textEncoder.encode(JSON.stringify(signal));
    await this.room.localParticipant.publishData(payload, {
      reliable: true,
      topic: SIGNAL_TOPIC,
    });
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

  async collectTrafficBytesDelta(): Promise<{ rxBytes: number; txBytes: number }> {
    if (!this.room) {
      return { rxBytes: 0, txBytes: 0 };
    }

    const reports: RTCStatsReport[] = [];

    for (const pub of this.room.localParticipant.trackPublications.values()) {
      if (pub.track) {
        try {
          const localReport = await pub.track.getRTCStatsReport();
          if (localReport) {
            reports.push(localReport);
          }
        } catch {
          // Ignore
        }
      }
    }

    for (const participant of this.room.remoteParticipants.values()) {
      for (const pub of participant.trackPublications.values()) {
        if (pub.track) {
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

    let rxBytes = 0;
    let txBytes = 0;
    const seenKeys = new Set<string>();

    for (const report of reports) {
      report.forEach((raw) => {
        const entry = raw as unknown as {
          id?: string;
          type?: string;
          bytesReceived?: number;
          bytesSent?: number;
        };
        if (!entry || !entry.id) {
          return;
        }
        if (entry.type === 'inbound-rtp' && typeof entry.bytesReceived === 'number') {
          const key = `in:${entry.id}`;
          seenKeys.add(key);
          const prev = this.trafficByteCounters.get(key);
          this.trafficByteCounters.set(key, entry.bytesReceived);
          if (prev !== undefined) {
            rxBytes += entry.bytesReceived >= prev ? entry.bytesReceived - prev : entry.bytesReceived;
          }
        } else if (entry.type === 'outbound-rtp' && typeof entry.bytesSent === 'number') {
          const key = `out:${entry.id}`;
          seenKeys.add(key);
          const prev = this.trafficByteCounters.get(key);
          this.trafficByteCounters.set(key, entry.bytesSent);
          if (prev !== undefined) {
            txBytes += entry.bytesSent >= prev ? entry.bytesSent - prev : entry.bytesSent;
          }
        }
      });
    }

    for (const key of this.trafficByteCounters.keys()) {
      if (!seenKeys.has(key)) {
        this.trafficByteCounters.delete(key);
      }
    }

    return { rxBytes, txBytes };
  }

  getPeers(): RemotePeerFeed[] {
    if (!this.room) {
      return [];
    }

    const feeds: RemotePeerFeed[] = [];
    const localUnit = this.config?.unit?.toLowerCase();
    const targetPeer =
      this.config?.mode === 'mirror' ? this.config.peer?.toLowerCase() : undefined;

    for (const participant of this.room.remoteParticipants.values()) {
      const unitSlug = this.extractUnitSlug(participant);
      if (localUnit && unitSlug === localUnit) {
        continue;
      }
      if (targetPeer && unitSlug !== targetPeer) {
        continue;
      }
      feeds.push(this.mapParticipant(participant));
    }

    // Se modo mirror não achou exatamente o slug do peer (ex.: nomes customizados), mostra remotos de outras unidades
    if (feeds.length === 0 && targetPeer) {
      for (const participant of this.room.remoteParticipants.values()) {
        const unitSlug = this.extractUnitSlug(participant);
        if (localUnit && unitSlug === localUnit) {
          continue;
        }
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
      this.refreshLocalPublications();
      this.peerVideoState.clear();
      if (this.privacyPaused) {
        void this.setPrivacyPaused(true);
      } else {
        this.syncEmptyRoomUpstream();
        if (
          this.ambientMode &&
          this.lastPreset &&
          this.videoPub?.track instanceof LocalVideoTrack &&
          !this.videoPub.track.isStopped
        ) {
          void this.applyLocalSenderPreset(this.videoPub.track, this.lastPreset, true);
        }
      }
      this.events.onStatusChange('connected', 'Conexão restabelecida');
      this.emitPeers();
    });

    room.on(RoomEvent.Disconnected, (reason?: DisconnectReason) => {
      console.warn('[SAEA LiveKit] Desconectado:', reason);
      if (!this.manualDisconnect) {
        if (reason === DisconnectReason.DUPLICATE_IDENTITY) {
          const unitLabel = this.config?.unit ?? 'atual';
          const msg = `Outra aba ou dispositivo conectou como "${unitLabel}". Tentando retomar...`;
          this.events.onStatusChange('error', msg);
          this.events.onError(msg);
        } else {
          this.events.onStatusChange('reconnecting', 'Sessão encerrada pelo servidor');
          this.events.onError('Conexão com o LiveKit foi interrompida.');
        }
      }
      this.emitPeers();
    });

    room.on(RoomEvent.ParticipantConnected, () => {
      this.syncEmptyRoomUpstream();
      this.emitPeers();
    });
    room.on(RoomEvent.ParticipantDisconnected, (participant: RemoteParticipant) => {
      this.peerStreamCache.delete(participant.identity);
      this.peerVideoState.delete(participant.identity);
      this.syncEmptyRoomUpstream();
      this.emitPeers();
    });
    room.on(RoomEvent.TrackSubscribed, (_track, pub, participant) => {
      if (pub.kind === Track.Kind.Video) {
        this.peerVideoState.delete(participant.identity);
      }
      this.emitPeers();
    });
    room.on(RoomEvent.TrackUnsubscribed, () => this.emitPeers());
    room.on(RoomEvent.TrackMuted, () => this.emitPeers());
    room.on(RoomEvent.TrackUnmuted, (_pub, participant) => {
      if (participant) {
        this.peerVideoState.delete(participant.identity);
      }
      this.emitPeers();
    });
    room.on(RoomEvent.ConnectionQualityChanged, () => this.emitPeers());

    room.on(RoomEvent.ActiveSpeakersChanged, (speakers: Participant[]) => {
      this.activeSpeakerIds.clear();
      for (const speaker of speakers) {
        this.activeSpeakerIds.add(speaker.identity);
      }
      this.emitPeers();
    });

    room.on(RoomEvent.DataReceived, (payload: Uint8Array, participant, _kind, topic) => {
      if (topic && topic !== SIGNAL_TOPIC) {
        return;
      }
      if (payload.byteLength > 8192) {
        return;
      }
      if (participant && this.room && participant.identity === this.room.localParticipant.identity) {
        return;
      }
      try {
        const parsed = JSON.parse(this.textDecoder.decode(payload)) as unknown;
        const trustedOrigin = participant
          ? {
              unit: this.extractUnitSlug(participant),
              name: participant.name || this.extractUnitSlug(participant),
            }
          : undefined;
        const sanitized = sanitizeIncomingSignal(parsed, trustedOrigin);
        if (sanitized) {
          this.events.onSignal?.(sanitized);
        }
      } catch {
        // Ignore malformed data packets
      }
    });
  }

  private async applyLocalSenderPreset(
    localTrack: LocalVideoTrack,
    preset: QualityPreset,
    ambient = this.ambientMode,
    allowRetry = true,
  ): Promise<void> {
    this.clearAmbientRetryTimer();
    const sender = localTrack.sender;
    if (!sender) {
      return;
    }
    try {
      const params = sender.getParameters();
      if (!params.encodings || params.encodings.length === 0) {
        params.encodings = [{}];
      }
      if (
        !this.baselineEncodings ||
        this.baselineEncodings.length !== params.encodings.length
      ) {
        this.baselineEncodings = params.encodings.map((e) => ({
          maxBitrate: e.maxBitrate,
          maxFramerate: e.maxFramerate,
        }));
      }

      if (ambient) {
        const profile =
          AMBIENT_PROFILES[this.config?.traffic?.ambientProfile ?? 'ultra'] ??
          AMBIENT_PROFILES.ultra;
        const safeFps = Math.max(5, profile.maxFramerate);
        const safeBitrate = Math.max(140_000, profile.maxBitrate);
        const highCap = Math.max(250_000, Math.round(safeBitrate * 1.5));

        // Nunca altera `encoding.active` — apenas o Dynacast do LiveKit controla camadas ativas
        for (let i = 0; i < params.encodings.length; i += 1) {
          const baselineBitrate = this.baselineEncodings[i]?.maxBitrate;
          const targetBitrate = i === 0 ? safeBitrate : highCap;
          params.encodings[i].maxFramerate = safeFps;
          params.encodings[i].maxBitrate =
            typeof baselineBitrate === 'number'
              ? Math.min(targetBitrate, baselineBitrate)
              : targetBitrate;
        }
      } else {
        for (let i = 0; i < params.encodings.length; i += 1) {
          const baseline = this.baselineEncodings[i];
          if (baseline?.maxBitrate !== undefined) {
            params.encodings[i].maxBitrate = baseline.maxBitrate;
          }
          if (baseline?.maxFramerate !== undefined) {
            params.encodings[i].maxFramerate = baseline.maxFramerate;
          }
        }
        const highest = params.encodings[params.encodings.length - 1];
        highest.maxBitrate = preset.maxBitrate;
        highest.maxFramerate = preset.frameRate;
      }

      await sender.setParameters(params);
    } catch {
      if (
        allowRetry &&
        !this.manualDisconnect &&
        this.room &&
        !localTrack.isStopped &&
        this.videoPub?.track === localTrack
      ) {
        this.ambientRetryTimer = window.setTimeout(() => {
          this.ambientRetryTimer = null;
          if (
            !this.manualDisconnect &&
            this.room &&
            !localTrack.isStopped &&
            this.videoPub?.track === localTrack
          ) {
            void this.applyLocalSenderPreset(localTrack, preset, this.ambientMode, false);
          }
        }, 300);
      }
    }
  }

  private clearAmbientRetryTimer(): void {
    if (this.ambientRetryTimer !== null) {
      window.clearTimeout(this.ambientRetryTimer);
      this.ambientRetryTimer = null;
    }
  }

  private refreshLocalPublications(): void {
    if (!this.room) {
      return;
    }
    let nextVideoPub: LocalTrackPublication | null = null;
    let hasCurrentAudioPub = false;

    for (const pub of this.room.localParticipant.trackPublications.values()) {
      if (pub.kind === Track.Kind.Video) {
        nextVideoPub = pub;
      } else if (
        pub.kind === Track.Kind.Audio &&
        this.currentAudioTrack &&
        pub.track?.mediaStreamTrack === this.currentAudioTrack
      ) {
        hasCurrentAudioPub = true;
      }
    }

    if (nextVideoPub && nextVideoPub !== this.videoPub) {
      this.videoPub = nextVideoPub;
      this.baselineEncodings = null;
      if (nextVideoPub.track?.mediaStreamTrack) {
        this.currentVideoTrack = nextVideoPub.track.mediaStreamTrack;
      }
    }

    if (
      this.currentAudioTrack &&
      this.currentAudioTrack.readyState === 'live' &&
      !hasCurrentAudioPub
    ) {
      void this.setAudioTrack(this.currentAudioTrack);
    }
  }

  private syncEmptyRoomUpstream(): void {
    this.clearEmptyRoomTimer();
    if (!this.room || this.privacyPaused) {
      return;
    }

    const localTrack = this.videoPub?.track;
    if (!(localTrack instanceof LocalVideoTrack) || localTrack.isStopped) {
      return;
    }

    if (this.room.remoteParticipants.size > 0) {
      if (localTrack.isUpstreamPaused) {
        void localTrack.resumeUpstream().catch(() => {});
      }
      return;
    }

    // Pausa envio de vídeo se a sala ficar vazia por >12s, economizando upload/CPU
    this.emptyRoomTimer = window.setTimeout(() => {
      this.emptyRoomTimer = null;
      if (
        !this.manualDisconnect &&
        !this.privacyPaused &&
        this.room &&
        this.room.remoteParticipants.size === 0
      ) {
        const current = this.videoPub?.track;
        if (current instanceof LocalVideoTrack && !current.isStopped && !current.isUpstreamPaused) {
          void current.pauseUpstream().catch(() => {});
        }
      }
    }, 12_000);
  }

  private clearEmptyRoomTimer(): void {
    if (this.emptyRoomTimer !== null) {
      window.clearTimeout(this.emptyRoomTimer);
      this.emptyRoomTimer = null;
    }
  }

  private extractUnitSlug(participant: RemoteParticipant): string {
    const identityPrefix = participant.identity.split('#')[0]?.trim().toLowerCase();
    if (identityPrefix) {
      return identityPrefix;
    }
    const attrUnit = participant.attributes?.unit?.trim().toLowerCase();
    if (attrUnit) {
      return attrUnit;
    }
    if (participant.metadata) {
      try {
        const parsed = JSON.parse(participant.metadata) as { unit?: unknown };
        if (typeof parsed.unit === 'string' && parsed.unit.trim()) {
          return parsed.unit.trim().toLowerCase();
        }
      } catch {
        // Ignore non-JSON metadata
      }
    }
    return participant.identity.trim().toLowerCase();
  }

  private findRemoteParticipant(peerId: string): RemoteParticipant | null {
    if (!this.room) {
      return null;
    }
    for (const participant of this.room.remoteParticipants.values()) {
      if (participant.identity === peerId) {
        return participant;
      }
    }
    return null;
  }

  private detachAllAttachedMedia(): void {
    for (const entry of this.attachedVideo.values()) {
      try {
        entry.track.detach(entry.el);
      } catch {
        // Ignore
      }
    }
    this.attachedVideo.clear();

    for (const entry of this.attachedAudio.values()) {
      try {
        entry.track.detach(entry.el);
      } catch {
        // Ignore
      }
    }
    this.attachedAudio.clear();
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

    const sig = `${videoTrack?.id ?? 'none'}:${audioTrack?.id ?? 'none'}`;
    const cached = this.peerStreamCache.get(participant.identity);
    let stream: MediaStream | null;
    if (cached && cached.sig === sig) {
      stream = cached.stream;
    } else {
      const tracks: MediaStreamTrack[] = [];
      if (videoTrack) {
        tracks.push(videoTrack);
      }
      if (audioTrack) {
        tracks.push(audioTrack);
      }
      stream = tracks.length > 0 ? new MediaStream(tracks) : null;
      this.peerStreamCache.set(participant.identity, { sig, stream });
    }

    return {
      id: participant.identity,
      name: participant.name || participant.identity,
      stream,
      videoTrack,
      audioTrack,
      hasVideo: Boolean(videoTrack),
      hasAudio: Boolean(audioTrack),
      audioMuted,
      isSpeaking: this.activeSpeakerIds.has(participant.identity),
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
