import {
  authenticateAdminRequest,
  getAdminKey,
} from '../../_lib/admin-auth';
import { isValidDeviceId, type PortalEnv } from '../../_lib/env';
import { constantTimeSecretEqual, jsonResponse, readJsonBody } from '../../_lib/http';
import { deleteDeviceFromKv, getDeviceFromKv } from '../../_lib/kv-store';
import {
  checkAdminLockout,
  checkRateLimit,
  clearAdminFailures,
  getClientIp,
  recordAdminFailure,
} from '../../_lib/rate-limit';

interface UnpairBody {
  deviceId?: string;
  password?: string;
}

export const onRequestPost: PagesFunction<PortalEnv> = async (context) => {
  const { request, env } = context;
  const ip = getClientIp(request);

  const rate = checkRateLimit(`admin-unpair:${ip}`, 10, 60_000);
  if (!rate.allowed) {
    return jsonResponse(
      { error: 'RATE_LIMITED', message: 'Muitas tentativas. Aguarde alguns segundos.' },
      429,
      { 'Retry-After': String(rate.retryAfterSec) },
    );
  }

  const adminKey = getAdminKey(env);
  if (!adminKey) {
    return jsonResponse(
      {
        error: 'ADMIN_KEY_NOT_CONFIGURED',
        message: 'PORTAL_ADMIN_KEY não está configurada no servidor.',
      },
      503,
    );
  }

  if (!env.PORTAL_KV) {
    return jsonResponse(
      { error: 'KV_NOT_CONFIGURED', message: 'PORTAL_KV não configurado.' },
      503,
    );
  }

  const lockout = await checkAdminLockout(env, ip);
  if (lockout.locked) {
    return jsonResponse(
      {
        error: 'ACCOUNT_LOCKED',
        message: `Muitas tentativas inválidas. Aguarde ${lockout.retryAfterSec}s.`,
      },
      429,
      { 'Retry-After': String(lockout.retryAfterSec) },
    );
  }

  const body = await readJsonBody<UnpairBody>(request, 4096);
  const deviceId = typeof body?.deviceId === 'string' ? body.deviceId.trim() : '';
  if (!isValidDeviceId(deviceId)) {
    return jsonResponse({ error: 'BAD_REQUEST', message: 'deviceId inválido.' }, 400);
  }

  const password = typeof body?.password === 'string' ? body.password.trim() : '';
  let authorized = false;

  if (password) {
    authorized = await constantTimeSecretEqual(password, adminKey);
    if (!authorized) {
      const fail = await recordAdminFailure(env, ip);
      if (fail.locked) {
        return jsonResponse(
          {
            error: 'ACCOUNT_LOCKED',
            message: `Muitas tentativas inválidas. Bloqueado por ${fail.retryAfterSec}s.`,
          },
          429,
          { 'Retry-After': String(fail.retryAfterSec) },
        );
      }
      return jsonResponse(
        { error: 'UNAUTHORIZED', message: 'Senha de administrador incorreta.' },
        401,
      );
    }
    await clearAdminFailures(env, ip);
  } else {
    const cookieAuth = await authenticateAdminRequest(request, env);
    authorized = cookieAuth.ok;
  }

  if (!authorized) {
    return jsonResponse(
      { error: 'UNAUTHORIZED', message: 'Senha de administrador obrigatória.' },
      401,
    );
  }

  const existing = await getDeviceFromKv(env, deviceId);
  if (existing) {
    await deleteDeviceFromKv(env, deviceId);
  }

  return jsonResponse({ ok: true, revokedDeviceId: deviceId });
};
