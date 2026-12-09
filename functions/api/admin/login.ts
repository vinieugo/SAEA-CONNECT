import {
  buildAdminSessionCookie,
  createAdminSessionToken,
  getAdminKey,
} from '../../_lib/admin-auth';
import type { PortalEnv } from '../../_lib/env';
import { constantTimeSecretEqual, jsonResponse, readJsonBody } from '../../_lib/http';
import {
  checkAdminLockout,
  checkRateLimit,
  clearAdminFailures,
  getClientIp,
  recordAdminFailure,
} from '../../_lib/rate-limit';

interface LoginBody {
  password?: string;
}

export const onRequestPost: PagesFunction<PortalEnv> = async (context) => {
  const { request, env } = context;
  const ip = getClientIp(request);

  const rate = checkRateLimit(`admin-login:${ip}`, 10, 60_000);
  if (!rate.allowed) {
    return jsonResponse(
      {
        error: 'RATE_LIMITED',
        message: 'Muitas tentativas de login. Aguarde alguns instantes.',
      },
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

  const lockout = await checkAdminLockout(env, ip);
  if (lockout.locked) {
    return jsonResponse(
      {
        error: 'ACCOUNT_LOCKED',
        message: `Muitas tentativas inválidas. Aguarde ${lockout.retryAfterSec}s antes de tentar novamente.`,
      },
      429,
      { 'Retry-After': String(lockout.retryAfterSec) },
    );
  }

  const body = await readJsonBody<LoginBody>(request, 4096);
  const provided = typeof body?.password === 'string' ? body.password.trim() : '';
  if (!provided) {
    return jsonResponse(
      { error: 'BAD_REQUEST', message: 'Informe a senha de administrador.' },
      400,
    );
  }

  const matches = await constantTimeSecretEqual(provided, adminKey);
  if (!matches) {
    const failure = await recordAdminFailure(env, ip);
    if (failure.locked) {
      return jsonResponse(
        {
          error: 'ACCOUNT_LOCKED',
          message: `Muitas tentativas inválidas. Bloqueado por ${failure.retryAfterSec}s.`,
        },
        429,
        { 'Retry-After': String(failure.retryAfterSec) },
      );
    }
    return jsonResponse(
      { error: 'UNAUTHORIZED', message: 'Senha de administrador inválida.' },
      401,
    );
  }

  await clearAdminFailures(env, ip);
  const session = await createAdminSessionToken(env);
  if (!session) {
    return jsonResponse(
      { error: 'INTERNAL_ERROR', message: 'Falha ao iniciar sessão.' },
      500,
    );
  }

  return jsonResponse(
    { ok: true, expiresAt: session.expiresAt },
    200,
    { 'Set-Cookie': buildAdminSessionCookie(request, session.token) },
  );
};
