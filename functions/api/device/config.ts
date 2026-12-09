import { isValidDeviceId, type PortalEnv } from '../../_lib/env';
import { jsonResponse } from '../../_lib/http';
import {
  getTrafficSettingsFromKv,
  listUnitsFromKv,
  saveDeviceToKv,
  verifyDeviceCredentialsDetailed,
} from '../../_lib/kv-store';
import { checkRateLimit, getClientIp } from '../../_lib/rate-limit';

export const onRequestGet: PagesFunction<PortalEnv> = async (context) => {
  const { request, env } = context;

  const rate = checkRateLimit(`device-cfg:${getClientIp(request)}`, 180, 60_000);
  if (!rate.allowed) {
    return jsonResponse(
      { error: 'RATE_LIMITED', message: 'Muitas consultas de configuração.' },
      429,
      { 'Retry-After': String(rate.retryAfterSec) },
    );
  }

  if (!env.PORTAL_KV) {
    return jsonResponse(
      { error: 'KV_NOT_CONFIGURED', message: 'PORTAL_KV não configurado.' },
      503,
    );
  }

  const deviceId = request.headers.get('X-Device-Id');
  const deviceToken = request.headers.get('X-Device-Token');
  if (!isValidDeviceId(deviceId?.trim())) {
    return jsonResponse(
      {
        error: 'DEVICE_UNAUTHORIZED',
        message: 'Dispositivo não pareado ou revogado pelo administrador.',
      },
      401,
    );
  }

  const auth = await verifyDeviceCredentialsDetailed(env, deviceId, deviceToken);
  if (auth.status === 'kv_error') {
    return jsonResponse(
      {
        error: 'KV_UNAVAILABLE',
        message: 'Erro temporário ao validar dispositivo.',
      },
      503,
    );
  }
  if (auth.status !== 'ok') {
    return jsonResponse(
      {
        error: 'DEVICE_UNAUTHORIZED',
        message: 'Dispositivo não pareado ou revogado pelo administrador.',
      },
      401,
    );
  }
  const device = auth.device;

  // Atualiza heartbeat no máximo a cada 20 min para manter KV dentro do plano gratuito
  const now = Date.now();
  if (now - device.lastSeenAt > 1_200_000) {
    device.lastSeenAt = now;
    try {
      await saveDeviceToKv(env, device, { skipIndexUpdate: true });
    } catch {
      // Falha transitória de escrita no KV não deve derrubar entrega de configuração
    }
  }

  const [units, traffic] = await Promise.all([
    listUnitsFromKv(env),
    getTrafficSettingsFromKv(env),
  ]);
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
    traffic,
  });
};
