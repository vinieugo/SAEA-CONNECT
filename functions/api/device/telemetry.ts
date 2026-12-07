import { type PortalEnv } from '../../_lib/env';
import { jsonResponse, readJsonBody } from '../../_lib/http';
import {
  recordDeviceTrafficTelemetry,
  verifyDeviceCredentials,
} from '../../_lib/kv-store';

export const onRequestPost: PagesFunction<PortalEnv> = async (context) => {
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
      { error: 'DEVICE_UNAUTHORIZED', message: 'Dispositivo não autorizado.' },
      401,
    );
  }

  const body = await readJsonBody<{
    rxBytes?: number;
    txBytes?: number;
    activeSeconds?: number;
  }>(request);

  if (!body || typeof body !== 'object') {
    return jsonResponse({ error: 'BAD_REQUEST', message: 'Payload inválido.' }, 400);
  }

  await recordDeviceTrafficTelemetry(
    env,
    device.deviceId,
    Number(body.rxBytes ?? 0),
    Number(body.txBytes ?? 0),
    Number(body.activeSeconds ?? 0),
  );

  return jsonResponse({ ok: true });
};
