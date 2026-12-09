import { isValidDeviceId, type PortalEnv } from '../../_lib/env';
import { jsonResponse, readJsonBody } from '../../_lib/http';
import {
  recordDeviceTrafficTelemetry,
  verifyDeviceCredentials,
} from '../../_lib/kv-store';
import { checkRateLimit, getClientIp } from '../../_lib/rate-limit';

export const onRequestPost: PagesFunction<PortalEnv> = async (context) => {
  const { request, env } = context;

  const ipRate = checkRateLimit(`telemetry-ip:${getClientIp(request)}`, 120, 600_000);
  if (!ipRate.allowed) {
    return jsonResponse(
      { error: 'RATE_LIMITED', message: 'Limite de telemetria excedido.' },
      429,
      { 'Retry-After': String(ipRate.retryAfterSec) },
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
      { error: 'DEVICE_UNAUTHORIZED', message: 'Dispositivo não autorizado.' },
      401,
    );
  }

  const device = await verifyDeviceCredentials(env, deviceId, deviceToken);
  if (!device) {
    return jsonResponse(
      { error: 'DEVICE_UNAUTHORIZED', message: 'Dispositivo não autorizado.' },
      401,
    );
  }

  const deviceRate = checkRateLimit(`telemetry:${device.deviceId}`, 4, 600_000);
  if (!deviceRate.allowed) {
    return jsonResponse(
      { error: 'RATE_LIMITED', message: 'Intervalo mínimo de telemetria não atingido.' },
      429,
      { 'Retry-After': String(deviceRate.retryAfterSec) },
    );
  }

  const body = await readJsonBody<{
    rxBytes?: number;
    txBytes?: number;
    activeSeconds?: number;
  }>(request, 2048);

  if (!body || typeof body !== 'object') {
    return jsonResponse({ error: 'BAD_REQUEST', message: 'Payload inválido.' }, 400);
  }

  const rxBytes = Number(body.rxBytes ?? 0);
  const txBytes = Number(body.txBytes ?? 0);
  const activeSeconds = Number(body.activeSeconds ?? 0);

  if (
    !Number.isFinite(rxBytes) ||
    !Number.isFinite(txBytes) ||
    !Number.isFinite(activeSeconds) ||
    rxBytes < 0 ||
    txBytes < 0 ||
    activeSeconds < 0
  ) {
    return jsonResponse({ error: 'BAD_REQUEST', message: 'Valores de telemetria inválidos.' }, 400);
  }

  await recordDeviceTrafficTelemetry(
    env,
    device.deviceId,
    rxBytes,
    txBytes,
    activeSeconds,
  );

  return jsonResponse({ ok: true });
};
