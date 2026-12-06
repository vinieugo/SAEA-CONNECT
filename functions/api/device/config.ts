import { type PortalEnv } from '../../_lib/env';
import { jsonResponse } from '../../_lib/http';
import {
  listUnitsFromKv,
  saveDeviceToKv,
  verifyDeviceCredentials,
} from '../../_lib/kv-store';

export const onRequestGet: PagesFunction<PortalEnv> = async (context) => {
  const { request, env } = context;

  if (!env.PORTAL_KV) {
    return jsonResponse(
      { error: 'KV_NOT_CONFIGURED', message: 'PORTAL_KV não configurado.' },
      503,
    );
  }

  const deviceId = request.headers.get('X-Device-Id');
  const deviceToken = request.headers.get('X-Device-Token');
  const device = await verifyDeviceCredentials(env, deviceId, deviceToken);

  if (!device) {
    return jsonResponse(
      {
        error: 'DEVICE_UNAUTHORIZED',
        message: 'Dispositivo não pareado ou revogado pelo administrador.',
      },
      401,
    );
  }

  // Atualiza heartbeat no máximo a cada 30s para economizar escritas no KV
  const now = Date.now();
  if (now - device.lastSeenAt > 30_000) {
    device.lastSeenAt = now;
    await saveDeviceToKv(env, device);
  }

  const units = await listUnitsFromKv(env);
  const unitName = units.find((u) => u.id === device.unitId)?.name ?? device.unitId;
  const peerName = device.peerUnitId
    ? (units.find((u) => u.id === device.peerUnitId)?.name ?? device.peerUnitId)
    : undefined;

  return jsonResponse({
    deviceId: device.deviceId,
    label: device.label,
    unitId: device.unitId,
    unitName,
    mode: device.mode,
    peerUnitId: device.peerUnitId,
    peerName,
    channel: device.channel,
    rotateSeconds: device.rotateSeconds,
    quality: device.quality,
    activeHours: device.activeHours,
    pushToTalk: Boolean(device.pushToTalk),
    configVersion: device.configVersion,
  });
};
