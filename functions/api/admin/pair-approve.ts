import { sanitizeSlug, type PortalEnv, type QualityPresetId } from '../../_lib/env';
import { jsonResponse, readJsonBody } from '../../_lib/http';
import {
  generateRandomToken,
  listDevicesFromKv,
  listUnitsFromKv,
  normalizePairingCode,
  saveDeviceToKv,
  saveUnitsToKv,
  sha256Hex,
  verifyAdminRequest,
  type PairingRecord,
  type StoredDevice,
} from '../../_lib/kv-store';

interface ApproveBody {
  code?: string;
  label?: string;
  unitId?: string;
  autoTestUnit?: boolean;
  mode?: 'mirror' | 'grid';
  peerUnitId?: string;
  channel?: string;
  rotateSeconds?: number;
  quality?: QualityPresetId;
  activeHours?: string;
  pushToTalk?: boolean;
}

export const onRequestPost: PagesFunction<PortalEnv> = async (context) => {
  const { request, env } = context;

  if (!verifyAdminRequest(request, env)) {
    return jsonResponse({ error: 'UNAUTHORIZED', message: 'Senha de administrador inválida.' }, 401);
  }

  if (!env.PORTAL_KV) {
    return jsonResponse({ error: 'KV_NOT_CONFIGURED', message: 'PORTAL_KV não configurado.' }, 503);
  }

  const body = (await readJsonBody<ApproveBody>(request)) ?? {};
  const code = normalizePairingCode(body.code ?? '');
  if (!code) {
    return jsonResponse({ error: 'INVALID_CODE', message: 'Informe um código de 6 caracteres (ex.: K7M-49P).' }, 400);
  }

  const record = await env.PORTAL_KV.get<PairingRecord>(`pair:${code}`, 'json');
  if (!record) {
    return jsonResponse(
      { error: 'CODE_NOT_FOUND', message: 'Código não encontrado ou expirado. Gere um novo código na tela.' },
      404,
    );
  }

  let unitId = sanitizeSlug(body.unitId, 48, 'sp-norte');
  let unitName: string | undefined;
  let defaultLabel = `Tela ${unitId}`;
  let mode: 'mirror' | 'grid' = body.mode === 'mirror' ? 'mirror' : 'grid';
  let channel: string | undefined =
    mode === 'grid' ? sanitizeSlug(body.channel, 64, 'rede-saea') : undefined;
  const quality: QualityPresetId =
    body.quality === 'eco' || body.quality === 'hd' ? body.quality : 'balanced';

  if (body.autoTestUnit) {
    const [units, devices] = await Promise.all([
      listUnitsFromKv(env),
      listDevicesFromKv(env),
    ]);
    const usedUnitIds = new Set<string>(units.map((u) => u.id));
    for (const dev of devices) {
      if (!dev.revoked && dev.unitId) {
        usedUnitIds.add(dev.unitId);
      }
    }

    let n = 1;
    while (usedUnitIds.has(`teste-${n}`)) {
      n += 1;
    }

    const newUnit = {
      id: `teste-${n}`,
      name: `Teste ${n}`,
      location: 'Teste',
      timezone: 'America/Sao_Paulo',
    };
    await saveUnitsToKv(env, [...units, newUnit]);
    unitId = newUnit.id;
    unitName = newUnit.name;
    defaultLabel = `Tela ${n}`;
    mode = 'grid';
    channel = 'rede-saea';
  }

  const rawToken = generateRandomToken('saea_dev');
  const tokenHash = await sha256Hex(rawToken);
  const now = Date.now();

  const device: StoredDevice = {
    deviceId: record.deviceId,
    label: body.label?.trim().slice(0, 64) || defaultLabel,
    unitId,
    mode,
    peerUnitId: mode === 'mirror' && body.peerUnitId ? sanitizeSlug(body.peerUnitId, 48, '') : undefined,
    channel,
    rotateSeconds: Math.max(0, Math.min(1800, Number(body.rotateSeconds) || 0)),
    quality,
    activeHours: body.activeHours?.trim() || undefined,
    pushToTalk: Boolean(body.pushToTalk),
    tokenHash,
    createdAt: now,
    lastSeenAt: now,
    revoked: false,
    configVersion: 1,
  };

  await saveDeviceToKv(env, device);

  const approvedRecord: PairingRecord = {
    ...record,
    status: 'approved',
    unitId,
    deviceToken: rawToken,
  };
  await env.PORTAL_KV.put(`pair:${code}`, JSON.stringify(approvedRecord), {
    expirationTtl: 180,
  });

  return jsonResponse({
    ok: true,
    deviceId: device.deviceId,
    unitId: device.unitId,
    unitName: unitName ?? device.unitId,
    label: device.label,
  });
};
