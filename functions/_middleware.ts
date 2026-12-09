import type { PortalEnv } from './_lib/env';
import { isHttpsRequest } from './_lib/admin-auth';

function addWsAndHttpsOrigin(connectOrigins: Set<string>, rawUrl: string | undefined): void {
  const trimmed = rawUrl?.trim();
  if (!trimmed) {
    return;
  }
  try {
    const parsed = new URL(trimmed);
    const isLocal = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
    if (
      parsed.protocol !== 'https:' &&
      parsed.protocol !== 'wss:' &&
      !(isLocal && (parsed.protocol === 'http:' || parsed.protocol === 'ws:'))
    ) {
      return;
    }
    if (isLocal) {
      connectOrigins.add(`http://${parsed.host}`);
      connectOrigins.add(`ws://${parsed.host}`);
    } else {
      connectOrigins.add(`https://${parsed.host}`);
      connectOrigins.add(`wss://${parsed.host}`);
    }
  } catch {
    // Ignore malformed URL
  }
}

function buildDynamicCsp(env: PortalEnv, isHttps: boolean): string {
  const connectOrigins = new Set<string>([
    "'self'",
    'https://rtc.live.cloudflare.com',
    'https://api.open-meteo.com',
  ]);

  const livekitUrl = env.LIVEKIT_URL?.trim();
  if (livekitUrl) {
    try {
      const parsed = new URL(livekitUrl);
      if (parsed.hostname.endsWith('.livekit.cloud')) {
        connectOrigins.add('https://*.livekit.cloud');
        connectOrigins.add('wss://*.livekit.cloud');
      } else {
        addWsAndHttpsOrigin(connectOrigins, livekitUrl);
      }
    } catch {
      connectOrigins.add('https://*.livekit.cloud');
      connectOrigins.add('wss://*.livekit.cloud');
    }
  } else {
    connectOrigins.add('https://*.livekit.cloud');
    connectOrigins.add('wss://*.livekit.cloud');
  }

  addWsAndHttpsOrigin(connectOrigins, env.CF_SFU_SIGNALING_WS_URL);

  const extraOrigins = env.PORTAL_CSP_CONNECT_ORIGINS?.trim();
  if (extraOrigins) {
    for (const item of extraOrigins.split(',')) {
      const candidate = item.trim();
      if (!candidate) {
        continue;
      }
      try {
        const parsed = new URL(candidate);
        if (parsed.protocol === 'https:' || parsed.protocol === 'wss:') {
          connectOrigins.add(parsed.origin);
        }
      } catch {
        // Ignore invalid origin
      }
    }
  }

  const directives = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "img-src 'self' data: blob:",
    "media-src 'self' blob: mediastream:",
    `connect-src ${Array.from(connectOrigins).join(' ')}`,
    "font-src 'self' data: https://fonts.gstatic.com",
    "object-src 'none'",
    "frame-src 'none'",
    "child-src 'none'",
    "worker-src 'self' blob:",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ];

  if (isHttps) {
    directives.push('upgrade-insecure-requests');
  }

  return directives.join('; ');
}

export const onRequest: PagesFunction<PortalEnv> = async (context) => {
  const { request, env } = context;
  const url = new URL(request.url);

  const response = await context.next();

  // Rotas /api/* têm middleware próprio em functions/api/_middleware.ts
  if (url.pathname.startsWith('/api/') || response.status === 101) {
    return response;
  }

  const isHttps = isHttpsRequest(request);
  const nextHeaders = new Headers(response.headers);

  nextHeaders.set('Content-Security-Policy', buildDynamicCsp(env, isHttps));
  nextHeaders.set('X-Frame-Options', 'DENY');
  nextHeaders.set('X-Content-Type-Options', 'nosniff');
  nextHeaders.set('Referrer-Policy', 'no-referrer');
  nextHeaders.set('X-Permitted-Cross-Domain-Policies', 'none');
  nextHeaders.set('Cross-Origin-Opener-Policy', 'same-origin');
  nextHeaders.set('Cross-Origin-Resource-Policy', 'same-origin');
  nextHeaders.set(
    'Permissions-Policy',
    'autoplay=(self), camera=(self), microphone=(self), fullscreen=(self), display-capture=(), geolocation=(), payment=(), usb=(), bluetooth=(), magnetometer=(), gyroscope=(), accelerometer=()',
  );

  if (isHttps) {
    nextHeaders.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: nextHeaders,
  });
};
