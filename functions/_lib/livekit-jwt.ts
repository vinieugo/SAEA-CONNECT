export interface LiveKitTokenParams {
  apiKey: string;
  apiSecret: string;
  room: string;
  identity: string;
  name?: string;
  metadata?: string;
  attributes?: Record<string, string>;
  ttlSeconds?: number;
}

function utf8ToBytes(value: string): Uint8Array<ArrayBuffer> {
  const encoded = new TextEncoder().encode(value);
  const buffer = new ArrayBuffer(encoded.byteLength);
  const copy = new Uint8Array(buffer);
  copy.set(encoded);
  return copy;
}

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

export async function signLiveKitToken(params: LiveKitTokenParams): Promise<{
  token: string;
  expiresAt: number;
}> {
  const ttlSeconds = params.ttlSeconds ?? 15 * 60;
  const now = Math.floor(Date.now() / 1000);
  const expiresAt = now + ttlSeconds;

  const header = {
    alg: 'HS256',
    typ: 'JWT',
  };

  const payload: Record<string, unknown> = {
    iss: params.apiKey,
    sub: params.identity,
    name: params.name ?? params.identity,
    metadata: params.metadata ?? '',
    nbf: now - 5,
    exp: expiresAt,
    jti: crypto.randomUUID(),
    video: {
      room: params.room,
      roomJoin: true,
      canPublish: true,
      canSubscribe: true,
      canPublishData: true,
      canUpdateOwnMetadata: false,
    },
  };

  if (params.attributes && Object.keys(params.attributes).length > 0) {
    payload.attributes = params.attributes;
  }

  const encodedHeader = base64UrlEncode(utf8ToBytes(JSON.stringify(header)));
  const encodedPayload = base64UrlEncode(utf8ToBytes(JSON.stringify(payload)));
  const signingInput = `${encodedHeader}.${encodedPayload}`;

  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    utf8ToBytes(params.apiSecret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );

  const signatureBuffer = await crypto.subtle.sign(
    'HMAC',
    cryptoKey,
    utf8ToBytes(signingInput),
  );

  const encodedSignature = base64UrlEncode(new Uint8Array(signatureBuffer));
  return {
    token: `${signingInput}.${encodedSignature}`,
    expiresAt,
  };
}
