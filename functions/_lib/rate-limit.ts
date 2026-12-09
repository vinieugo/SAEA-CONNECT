import type { PortalEnv } from './env';

interface RateBucket {
  count: number;
  resetAt: number;
}

const MAX_BUCKETS = 5000;
const buckets = new Map<string, RateBucket>();

/**
 * Rate limiter leve por IP na borda (memória do isolate), com teto anti-DoS.
 */
export function checkRateLimit(
  key: string,
  maxRequests = 30,
  windowMs = 60_000,
): { allowed: boolean; retryAfterSec: number; remaining: number } {
  const now = Date.now();

  const existing = buckets.get(key);
  if (!existing || existing.resetAt <= now) {
    if (!existing && buckets.size >= MAX_BUCKETS) {
      for (const [k, b] of buckets.entries()) {
        if (b.resetAt <= now) {
          buckets.delete(k);
        }
      }
      while (buckets.size >= MAX_BUCKETS) {
        const oldestKey = buckets.keys().next().value;
        if (oldestKey === undefined) {
          break;
        }
        buckets.delete(oldestKey);
      }
    }
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return { allowed: true, retryAfterSec: 0, remaining: maxRequests - 1 };
  }

  if (existing.count >= maxRequests) {
    const retryAfterSec = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
    return { allowed: false, retryAfterSec, remaining: 0 };
  }

  existing.count += 1;
  return {
    allowed: true,
    retryAfterSec: 0,
    remaining: Math.max(0, maxRequests - existing.count),
  };
}

export function getClientIp(request: Request): string {
  const cfIp = request.headers.get('CF-Connecting-IP')?.trim();
  const forwarded = request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim();
  const raw = cfIp || forwarded || 'unknown';
  const cleaned = raw.replace(/[^a-zA-Z0-9.:_-]/g, '').slice(0, 64);
  return cleaned || 'unknown';
}

interface AdminFailureRecord {
  count: number;
  lockedUntil: number;
  updatedAt: number;
}

const ADMIN_FAIL_TTL_SEC = 1800;

async function adminFailKey(ip: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(`admin-fail:${ip}`),
  );
  const hex = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, 32);
  return `sec:admin-fail:${hex}`;
}

export async function checkAdminLockout(
  env: PortalEnv,
  ip: string,
): Promise<{ locked: boolean; retryAfterSec: number }> {
  if (!env.PORTAL_KV) {
    return { locked: false, retryAfterSec: 0 };
  }
  try {
    const key = await adminFailKey(ip);
    const record = await env.PORTAL_KV.get<AdminFailureRecord>(key, 'json');
    if (!record || typeof record.lockedUntil !== 'number') {
      return { locked: false, retryAfterSec: 0 };
    }
    const now = Date.now();
    if (record.lockedUntil > now) {
      return {
        locked: true,
        retryAfterSec: Math.max(1, Math.ceil((record.lockedUntil - now) / 1000)),
      };
    }
    return { locked: false, retryAfterSec: 0 };
  } catch {
    return { locked: false, retryAfterSec: 0 };
  }
}

export async function recordAdminFailure(
  env: PortalEnv,
  ip: string,
): Promise<{ locked: boolean; retryAfterSec: number }> {
  if (!env.PORTAL_KV) {
    return { locked: false, retryAfterSec: 0 };
  }
  try {
    const key = await adminFailKey(ip);
    const existing = await env.PORTAL_KV.get<AdminFailureRecord>(key, 'json');
    const now = Date.now();
    const prevCount =
      existing && typeof existing.count === 'number' && now - (existing.updatedAt ?? 0) < ADMIN_FAIL_TTL_SEC * 1000
        ? existing.count
        : 0;
    const count = prevCount + 1;

    let lockoutSec = 0;
    if (count >= 10) {
      lockoutSec = 1800;
    } else if (count >= 5) {
      lockoutSec = 300;
    }

    const next: AdminFailureRecord = {
      count,
      lockedUntil: lockoutSec > 0 ? now + lockoutSec * 1000 : 0,
      updatedAt: now,
    };

    await env.PORTAL_KV.put(key, JSON.stringify(next), {
      expirationTtl: ADMIN_FAIL_TTL_SEC,
    });

    return {
      locked: lockoutSec > 0,
      retryAfterSec: lockoutSec,
    };
  } catch {
    return { locked: false, retryAfterSec: 0 };
  }
}

export async function clearAdminFailures(env: PortalEnv, ip: string): Promise<void> {
  if (!env.PORTAL_KV) {
    return;
  }
  try {
    const key = await adminFailKey(ip);
    const existing = await env.PORTAL_KV.get(key);
    if (existing !== null) {
      await env.PORTAL_KV.delete(key);
    }
  } catch {
    // Ignore KV cleanup errors
  }
}
