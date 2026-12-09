import { isValidDeviceId, type PortalEnv } from '../../_lib/env';
import { constantTimeSecretEqual, jsonResponse } from '../../_lib/http';
import {
  generatePairingCode,
  generateRandomToken,
  getDeviceFromKv,
  normalizePairingCode,
  sha256Hex,
  type PairingRecord,
} from '../../_lib/kv-store';
import { checkRateLimit, getClientIp } from '../../_lib/rate-limit';

const PAIRING_TTL_SEC = 600;

export const onRequestPost: PagesFunction<PortalEnv> = async (context) => {
  const { request, env } = context;

  if (!env.PORTAL_KV) {
    return jsonResponse(
      {
        error: 'KV_NOT_CONFIGURED',
        message: 'PORTAL_KV não está configurado neste ambiente.',
      },
      503,
    );
  }

  const rate = checkRateLimit(`pair:${getClientIp(request)}`, 15, 60_000);
  if (!rate.allowed) {
    return jsonResponse(
      { error: 'RATE_LIMITED', message: 'Muitas tentativas de pareamento. Aguarde.' },
      429,
      { 'Retry-After': String(rate.retryAfterSec) },
    );
  }

  let code = generatePairingCode();
  for (let i = 0; i < 4; i += 1) {
    const existing = await env.PORTAL_KV.get(`pair:${code}`);
    if (!existing) {
      break;
    }
    code = generatePairingCode();
  }

  const deviceId = `dev_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const claimSecret = generateRandomToken('saea_claim');
  const claimSecretHash = await sha256Hex(claimSecret);

  const record: PairingRecord = {
    code,
    deviceId,
    createdAt: Date.now(),
    status: 'pending',
    claimSecretHash,
  };

  await env.PORTAL_KV.put(`pair:${code}`, JSON.stringify(record), {
    expirationTtl: PAIRING_TTL_SEC,
  });

  return jsonResponse({
    code,
    deviceId,
    claimSecret,
    expiresInSeconds: PAIRING_TTL_SEC,
  });
};

export const onRequestGet: PagesFunction<PortalEnv> = async (context) => {
  const { request, env } = context;

  if (!env.PORTAL_KV) {
    return jsonResponse(
      { error: 'KV_NOT_CONFIGURED', message: 'PORTAL_KV não configurado.' },
      503,
    );
  }

  const rate = checkRateLimit(`pair-poll:${getClientIp(request)}`, 120, 60_000);
  if (!rate.allowed) {
    return jsonResponse(
      { error: 'RATE_LIMITED', message: 'Muitas consultas de pareamento.' },
      429,
      { 'Retry-After': String(rate.retryAfterSec) },
    );
  }

  const url = new URL(request.url);
  const code = normalizePairingCode(url.searchParams.get('code') ?? '');
  const deviceId = url.searchParams.get('deviceId')?.trim() ?? '';

  if (!code || !isValidDeviceId(deviceId)) {
    return jsonResponse({ error: 'BAD_REQUEST', message: 'Código ou deviceId inválido.' }, 400);
  }

  const record = await env.PORTAL_KV.get<PairingRecord>(`pair:${code}`, 'json');
  if (!record || record.deviceId !== deviceId) {
    return jsonResponse({ status: 'expired' }, 404);
  }

  if (record.claimSecretHash) {
    const providedSecret = request.headers.get('X-Pair-Secret')?.trim() ?? '';
    if (!providedSecret) {
      return jsonResponse({ status: 'expired' }, 404);
    }
    const providedHash = await sha256Hex(providedSecret);
    if (!(await constantTimeSecretEqual(providedHash, record.claimSecretHash))) {
      return jsonResponse({ status: 'expired' }, 404);
    }
  }

  if (record.status !== 'approved' || !record.deviceToken) {
    return jsonResponse({ status: 'pending' });
  }

  const device = await getDeviceFromKv(env, deviceId);
  // Claim único: remove o registro de pareamento assim que o dispositivo recebe o token
  await env.PORTAL_KV.delete(`pair:${code}`);

  return jsonResponse({
    status: 'approved',
    deviceId,
    deviceToken: record.deviceToken,
    device: device
      ? {
          label: device.label,
          unitId: device.unitId,
          mode: device.mode,
          peerUnitId: device.peerUnitId,
          channel: device.channel,
          rotateSeconds: device.rotateSeconds,
          quality: device.quality,
          activeHours: device.activeHours,
          pushToTalk: device.pushToTalk,
          configVersion: device.configVersion,
        }
      : null,
  });
};
