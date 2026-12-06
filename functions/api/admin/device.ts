import { sanitizeSlug, type PortalEnv, type QualityPresetId } from '../../_lib/env';
import { jsonResponse, readJsonBody } from '../../_lib/http';
import {
  deleteDeviceFromKv,
  getDeviceFromKv,
  saveDeviceToKv,
  verifyAdminRequest,
} from '../../_lib/kv-store';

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

  if (!verifyAdminRequest(request, env)) {
    return jsonResponse({ error: 'UNAUTHORIZED', message: 'Senha de administrador inválida.' }, 401);
  }

  const body = (await readJsonBody<UpdateDeviceBody>(request)) ?? {};
  const deviceId = body.deviceId?.trim() ?? '';
  if (!deviceId) {
    return jsonResponse({ error: 'BAD_REQUEST', message: 'deviceId obrigatório.' }, 400);
  }

  const existing = await getDeviceFromKv(env, deviceId);
  if (!existing) {
    return jsonResponse({ error: 'NOT_FOUND', message: 'Dispositivo não encontrado.' }, 404);
  }

  const mode: 'mirror' | 'grid' = body.mode === 'mirror' ? 'mirror' : 'grid';
  const quality: QualityPresetId =
    body.quality === 'eco' || body.quality === 'hd' ? body.quality : 'balanced';

  const updated = {
    ...existing,
    label: body.label?.trim().slice(0, 64) || existing.label,
    unitId: body.unitId ? sanitizeSlug(body.unitId, 48, existing.unitId) : existing.unitId,
    mode,
    peerUnitId:
      mode === 'mirror' && body.peerUnitId
        ? sanitizeSlug(body.peerUnitId, 48, '')
        : undefined,
    channel: mode === 'grid' ? sanitizeSlug(body.channel, 64, 'rede-saea') : undefined,
    rotateSeconds: Math.max(0, Math.min(1800, Number(body.rotateSeconds) || 0)),
    quality,
    activeHours: body.activeHours?.trim() || undefined,
    pushToTalk: Boolean(body.pushToTalk),
    configVersion: (existing.configVersion ?? 1) + 1,
  };

  await saveDeviceToKv(env, updated);

  return jsonResponse({ ok: true, configVersion: updated.configVersion });
};

export const onRequestDelete: PagesFunction<PortalEnv> = async (context) => {
  const { request, env } = context;

  if (!verifyAdminRequest(request, env)) {
    return jsonResponse({ error: 'UNAUTHORIZED', message: 'Senha de administrador inválida.' }, 401);
  }

  const url = new URL(request.url);
  const deviceId = url.searchParams.get('deviceId')?.trim() ?? '';
  if (!deviceId) {
    return jsonResponse({ error: 'BAD_REQUEST', message: 'deviceId obrigatório.' }, 400);
  }

  await deleteDeviceFromKv(env, deviceId);
  return jsonResponse({ ok: true, revokedDeviceId: deviceId });
};
