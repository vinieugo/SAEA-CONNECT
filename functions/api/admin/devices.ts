import { type PortalEnv } from '../../_lib/env';
import { jsonResponse } from '../../_lib/http';
import {
  listDevicesFromKv,
  listUnitsFromKv,
  verifyAdminRequest,
} from '../../_lib/kv-store';

export const onRequestGet: PagesFunction<PortalEnv> = async (context) => {
  if (!verifyAdminRequest(context.request, context.env)) {
    return jsonResponse({ error: 'UNAUTHORIZED', message: 'Senha de administrador inválida.' }, 401);
  }

  const [devices, units] = await Promise.all([
    listDevicesFromKv(context.env),
    listUnitsFromKv(context.env),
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
    online: now - d.lastSeenAt < 65_000,
    revoked: d.revoked,
    configVersion: d.configVersion,
  }));

  return jsonResponse({ devices: sanitized, units });
};
