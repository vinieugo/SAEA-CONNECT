import { adminAuthErrorResponse, authenticateAdminRequest } from '../../_lib/admin-auth';
import { type PortalEnv } from '../../_lib/env';
import { jsonResponse } from '../../_lib/http';
import {
  getDailyTrafficMetricsFromKv,
  getTrafficSettingsFromKv,
  listDevicesFromKv,
  listUnitsFromKv,
} from '../../_lib/kv-store';
import { checkRateLimit, getClientIp } from '../../_lib/rate-limit';

export const onRequestGet: PagesFunction<PortalEnv> = async (context) => {
  const ip = getClientIp(context.request);
  const rate = checkRateLimit(`admin:${ip}`, 120, 60_000);
  if (!rate.allowed) {
    return jsonResponse(
      { error: 'RATE_LIMITED', message: 'Muitas requisições administrativas.' },
      429,
      { 'Retry-After': String(rate.retryAfterSec) },
    );
  }

  const auth = await authenticateAdminRequest(context.request, context.env);
  if (!auth.ok) {
    return adminAuthErrorResponse(auth);
  }

  const [devices, units, traffic, metrics] = await Promise.all([
    listDevicesFromKv(context.env),
    listUnitsFromKv(context.env),
    getTrafficSettingsFromKv(context.env),
    getDailyTrafficMetricsFromKv(context.env),
  ]);

  const now = Date.now();
  const sanitized = devices.map((d) => ({
    deviceId: d.deviceId,
    label: d.label,
    unitId: d.unitId,
    unitName: units.find((u) => u.id === d.unitId)?.name ?? d.unitId,
    mode: d.mode,
    peerUnitId: d.peerUnitId,
    channel: d.channel,
    rotateSeconds: d.rotateSeconds,
    quality: d.quality,
    activeHours: d.activeHours,
    pushToTalk: Boolean(d.pushToTalk),
    createdAt: d.createdAt,
    lastSeenAt: d.lastSeenAt,
    online: now - d.lastSeenAt < 1_260_000,
    revoked: d.revoked,
    configVersion: d.configVersion,
  }));

  return jsonResponse({ devices: sanitized, units, traffic, metrics });
};
