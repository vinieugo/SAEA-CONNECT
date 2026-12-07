import type { DiagnosticsSnapshot } from '../types/portal';

interface ByteRateSample {
  bytes: number;
  timestamp: number;
}

interface RawStatsRecord {
  id: string;
  type: string;
  kind?: string;
  mediaType?: string;
  timestamp?: number;
  bytesReceived?: number;
  bytesSent?: number;
  frameWidth?: number;
  frameHeight?: number;
  framesPerSecond?: number;
  packetsLost?: number;
  packetsReceived?: number;
  codecId?: string;
  mimeType?: string;
  selected?: boolean;
  state?: string;
  currentRoundTripTime?: number;
  roundTripTime?: number;
}

export class StatsCollector {
  private readonly prevSamples = new Map<string, ByteRateSample>();

  reset(): void {
    this.prevSamples.clear();
  }

  collectFromReports(reports: RTCStatsReport[]): Partial<DiagnosticsSnapshot> {
    let inboundWidth = 0;
    let inboundHeight = 0;
    let inboundFps = 0;
    let inboundKbps = 0;

    let outboundWidth = 0;
    let outboundHeight = 0;
    let outboundFps = 0;
    let outboundKbps = 0;

    let rttMs: number | null = null;
    let totalLost = 0;
    let totalReceived = 0;
    let codec = '';
    const seenKeys = new Set<string>();

    for (const report of reports) {
      const codecs = new Map<string, string>();
      const records: RawStatsRecord[] = [];

      report.forEach((raw) => {
        const entry = raw as unknown as RawStatsRecord;
        records.push(entry);
        if (entry.type === 'codec' && entry.id && entry.mimeType) {
          codecs.set(entry.id, entry.mimeType.replace(/^video\//i, '').toUpperCase());
        }
      });

      for (const entry of records) {
        const isVideo = entry.kind === 'video' || entry.mediaType === 'video';

        if (entry.type === 'inbound-rtp' && isVideo) {
          if ((entry.frameWidth ?? 0) > inboundWidth) {
            inboundWidth = entry.frameWidth ?? 0;
            inboundHeight = entry.frameHeight ?? 0;
          }
          if (typeof entry.framesPerSecond === 'number') {
            inboundFps = Math.max(inboundFps, Math.round(entry.framesPerSecond));
          }

          if (typeof entry.bytesReceived === 'number' && typeof entry.timestamp === 'number') {
            const key = `in:${entry.id}`;
            seenKeys.add(key);
            inboundKbps += this.computeKbps(key, entry.bytesReceived, entry.timestamp);
          }

          if (typeof entry.packetsLost === 'number') {
            totalLost += Math.max(0, entry.packetsLost);
          }
          if (typeof entry.packetsReceived === 'number') {
            totalReceived += Math.max(0, entry.packetsReceived);
          }

          if (!codec && entry.codecId && codecs.has(entry.codecId)) {
            codec = codecs.get(entry.codecId) ?? '';
          }
        }

        if (entry.type === 'outbound-rtp' && isVideo) {
          if ((entry.frameWidth ?? 0) > outboundWidth) {
            outboundWidth = entry.frameWidth ?? 0;
            outboundHeight = entry.frameHeight ?? 0;
          }
          if (typeof entry.framesPerSecond === 'number') {
            outboundFps = Math.max(outboundFps, Math.round(entry.framesPerSecond));
          }

          if (typeof entry.bytesSent === 'number' && typeof entry.timestamp === 'number') {
            const key = `out:${entry.id}`;
            seenKeys.add(key);
            outboundKbps += this.computeKbps(key, entry.bytesSent, entry.timestamp);
          }

          if (!codec && entry.codecId && codecs.has(entry.codecId)) {
            codec = codecs.get(entry.codecId) ?? '';
          }
        }

        if (
          entry.type === 'candidate-pair' &&
          (entry.selected || entry.state === 'succeeded') &&
          typeof entry.currentRoundTripTime === 'number'
        ) {
          rttMs = Math.round(entry.currentRoundTripTime * 1000);
        }

        if (
          rttMs === null &&
          entry.type === 'remote-inbound-rtp' &&
          isVideo &&
          typeof entry.roundTripTime === 'number'
        ) {
          rttMs = Math.round(entry.roundTripTime * 1000);
        }
      }
    }

    for (const cachedKey of this.prevSamples.keys()) {
      if (!seenKeys.has(cachedKey)) {
        this.prevSamples.delete(cachedKey);
      }
    }

    const totalPackets = totalLost + totalReceived;
    const packetLossPct =
      totalPackets > 0 ? Number(((totalLost / totalPackets) * 100).toFixed(1)) : null;

    return {
      inboundWidth,
      inboundHeight,
      inboundFps,
      inboundKbps: Math.round(inboundKbps),
      outboundWidth,
      outboundHeight,
      outboundFps,
      outboundKbps: Math.round(outboundKbps),
      rttMs,
      packetLossPct,
      codec: codec || 'VP8/Auto',
    };
  }

  private computeKbps(key: string, bytes: number, timestampMs: number): number {
    const prev = this.prevSamples.get(key);
    this.prevSamples.set(key, { bytes, timestamp: timestampMs });

    if (!prev || timestampMs <= prev.timestamp || bytes < prev.bytes) {
      return 0;
    }

    const deltaBytes = bytes - prev.bytes;
    const deltaSeconds = (timestampMs - prev.timestamp) / 1000;
    if (deltaSeconds <= 0) {
      return 0;
    }

    return (deltaBytes * 8) / 1000 / deltaSeconds;
  }
}
