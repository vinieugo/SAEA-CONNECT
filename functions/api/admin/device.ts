import { adminAuthErrorResponse, authenticateAdminRequest } from '../../_lib/admin-auth';
import {
  isValidDeviceId,
  normalizeActiveHours,
  sanitizeSlug,
  sanitizeText,
  type PortalEnv,
  type QualityPresetId,
} from '../../_lib/env';
import { jsonResponse, readJsonBody } from '../../_lib/http';
import {
  deleteDeviceFromKv,
  getDeviceFromKv,
  saveDeviceToKv,
} from '../../_lib/kv-store';
import { checkRateLimit, getClientIp } from '../../_lib/rate-limit';

interface UpdateDeviceBody {
  deviceId?: string;
  label?: string;
  unitId?: string;
  mode?: 'mirror' | 'grid';
  peerUnitId?: string;
  channel?: string;
  rotateSeconds?: number;
  quality?: QualityPresetId;
  activeHours?: string;
  pushToTalk?: boolean;
}

export const onRequestPut: PagesFunction<PortalEnv> = async (context) => {
  const { request, env } = context;
  const ip = getClientIp(request);

  const rate = checkRateLimit(`admin:${ip}`, 120, 60_000);
  if (!rate.allowed) {
    return jsonResponse(
      { error: 'RATE_LIMITED', message: 'Muitas requisições administrativas.' },
      429,
      { 'Retry-After': String(rate.retryAfterSec) },
    );
  }

  const auth = await authenticateAdminRequest(request, env);
  if (!auth.ok) {
    return adminAuthErrorResponse(auth);
  }

  const body = (await readJsonBody<UpdateDeviceBody>(request)) ?? {};
  const deviceId = typeof body.deviceId === 'string' ? body.deviceId.trim() : '';
  if (!isValidDeviceId(deviceId)) {
    return jsonResponse({ error: 'BAD_REQUEST', message: 'deviceId inválido ou ausente.' }, 400);
  }

  const existing = await getDeviceFromKv(env, deviceId);
  if (!existing) {
    return jsonResponse({ error: 'NOT_FOUND', message: 'Dispositivo não encontrado.' }, 404);
  }

  const rawHours = typeof body.activeHours === 'string' ? body.activeHours.trim() : '';
  const cleanHours = rawHours ? normalizeActiveHours(rawHours) : '';
  if (rawHours && !cleanHours) {
    return jsonResponse(
      { error: 'BAD_REQUEST', message: 'Horário ativo inválido. Use o formato HH:MM-HH:MM.' },
      400,
    );
  }

  const mode: 'mirror' | 'grid' = body.mode === 'mirror' ? 'mirror' : 'grid';
  const quality: QualityPresetId =
    body.quality === 'eco' || body.quality === 'hd' ? body.quality : 'balanced';

  const cleanLabel = sanitizeText(body.label, 64);

  const updated = {
    ...existing,
    label: cleanLabel || existing.label,
    unitId: body.unitId ? sanitizeSlug(body.unitId, 48, existing.unitId) : existing.unitId,
    mode,
    peerUnitId:
      mode === 'mirror' && body.peerUnitId
        ? sanitizeSlug(body.peerUnitId, 48, '')
        : undefined,
    channel: mode === 'grid' ? sanitizeSlug(body.channel, 64, 'rede-saea') : undefined,
    rotateSeconds: Math.max(0, Math.min(1800, Number(body.rotateSeconds) || 0)),
    quality,
    activeHours: cleanHours || undefined,
    pushToTalk: Boolean(body.pushToTalk),
    configVersion: (existing.configVersion ?? 1) + 1,
  };

  await saveDeviceToKv(env, updated);

  return jsonResponse({ ok: true, configVersion: updated.configVersion });
};

export const onRequestDelete: PagesFunction<PortalEnv> = async (context) => {
  const { request, env } = context;
  const ip = getClientIp(request);

  const rate = checkRateLimit(`admin:${ip}`, 120, 60_000);
  if (!rate.allowed) {
    return jsonResponse(
      { error: 'RATE_LIMITED', message: 'Muitas requisições administrativas.' },
      429,
      { 'Retry-After': String(rate.retryAfterSec) },
    );
  }

  const auth = await authenticateAdminRequest(request, env);
  if (!auth.ok) {
    return adminAuthErrorResponse(auth);
  }

  const url = new URL(request.url);
  const deviceId = url.searchParams.get('deviceId')?.trim() ?? '';
  if (!isValidDeviceId(deviceId)) {
    return jsonResponse({ error: 'BAD_REQUEST', message: 'deviceId inválido ou ausente.' }, 400);
  }

  await deleteDeviceFromKv(env, deviceId);
  return jsonResponse({ ok: true, revokedDeviceId: deviceId });
};
