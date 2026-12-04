const encoder = new TextEncoder();
const basePrivateHeaders = { 'Cache-Control': 'private, no-store' };

function allowedCorsOrigin(request: Request, env: Record<string, string>) {
  const origin = request.headers.get('Origin');
  if (!origin) return null;
  const allowed = (env.STUDYPATH_ALLOWED_ORIGINS || '')
    .split(',')
    .map(value => value.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  return allowed.includes(origin.replace(/\/+$/, '')) ? origin : null;
}

function privateHeaders(request: Request, env: Record<string, string>) {
  const origin = allowedCorsOrigin(request, env);
  return {
    ...basePrivateHeaders,
    ...(origin ? { 'Access-Control-Allow-Origin': origin, 'Vary': 'Origin' } : {}),
  };
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function privateResponse(body: string, status: number, request?: Request, env?: Record<string, string>) {
  return new Response(body, {
    status,
    headers: request && env ? privateHeaders(request, env) : basePrivateHeaders,
  });
}

function base64UrlDecode(value: string) {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - normalized.length % 4) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, char => char.charCodeAt(0));
}

async function hmacSha256(secret: string, data: Uint8Array) {
  const key = await crypto.subtle.importKey(
    'raw',
    toArrayBuffer(encoder.encode(secret)),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, toArrayBuffer(data)));
}

function hex(bytes: Uint8Array) {
  return [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

async function sha256Hex(value: Uint8Array) {
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', toArrayBuffer(value))));
}

function uriEncodePath(value: string) {
  return value.split('/').map(segment =>
    encodeURIComponent(segment).replace(/[!'()*]/g, char =>
      `%${char.charCodeAt(0).toString(16).toUpperCase()}`),
  ).join('/');
}

function validObjectKey(key: string) {
  const segments = key.split('/');
  return key.length <= 2048
    && !key.startsWith('/')
    && !key.includes('\\')
    && !/[\u0000-\u001f\u007f]/.test(key)
    && segments.every(segment => segment !== '' && segment !== '.' && segment !== '..')
    && /^[0-9a-f-]{36}$/i.test(segments[0] || '');
}

async function signedB2Get(
  endpoint: string,
  bucket: string,
  key: string,
  region: string,
  accessKeyId: string,
  secretAccessKey: string,
  range: string | null,
  method: 'GET' | 'HEAD' = 'GET',
) {
  const url = new URL(endpoint);
  url.pathname = `/${bucket}/${uriEncodePath(key)}`;
  url.search = '';
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const service = 's3';
  const host = url.host;
  const canonicalUri = url.pathname;
  const canonicalHeaders = [
    `host:${host}\n`,
    ...(range ? [`range:${range}\n`] : []),
    `x-amz-content-sha256:${'UNSIGNED-PAYLOAD'}\n`,
    `x-amz-date:${amzDate}\n`,
  ].join('');
  const signedHeaders = [
    'host',
    ...(range ? ['range'] : []),
    'x-amz-content-sha256',
    'x-amz-date',
  ].join(';');
  const canonicalRequest = [
    method,
    canonicalUri,
    '',
    canonicalHeaders,
    signedHeaders,
    'UNSIGNED-PAYLOAD',
  ].join('\n');
  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    await sha256Hex(encoder.encode(canonicalRequest)),
  ].join('\n');

  async function hmac(keyBytes: Uint8Array, message: string) {
    const key = await crypto.subtle.importKey(
      'raw',
      toArrayBuffer(keyBytes),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    );
    return new Uint8Array(await crypto.subtle.sign('HMAC', key, toArrayBuffer(encoder.encode(message))));
  }
  const kDate = await hmac(encoder.encode(`AWS4${secretAccessKey}`), dateStamp);
  const kRegion = await hmac(kDate, region);
  const kService = await hmac(kRegion, service);
  const kSigning = await hmac(kService, 'aws4_request');
  const signature = hex(await hmac(kSigning, stringToSign));

  const headers = new Headers();
  headers.set('Host', host);
  headers.set('X-Amz-Date', amzDate);
  headers.set('X-Amz-Content-Sha256', 'UNSIGNED-PAYLOAD');
  if (range) headers.set('Range', range);
  headers.set(
    'Authorization',
    `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  );
  return fetch(url.toString(), { method, headers });
}

async function logB2Failure(response: Response, operation: 'GET' | 'HEAD') {
  const body = await response.clone().text().catch(() => '');
  const match = body.match(/<Code>([^<]{1,80})<\/Code>/i);
  const providerCode = match && /^[A-Za-z0-9._-]+$/.test(match[1]) ? match[1] : null;
  const requestId = response.headers.get('x-amz-request-id')
    || response.headers.get('x-bz-request-id')
    || null;
  console.error('[storage-provider]', {
    provider: 'Backblaze B2',
    operation,
    errorName: providerCode || 'ProviderError',
    providerCode,
    httpStatusCode: response.status,
    requestId,
  });
}

export default {
  async fetch(request: Request, env: Record<string, string>): Promise<Response> {
    const url = new URL(request.url);
    const route = /^\/file\/([1-9]\d*)$/.exec(url.pathname);
    if (request.method === 'OPTIONS' && /^\/file\/[1-9]\d*$/.test(url.pathname)) {
      const origin = allowedCorsOrigin(request, env);
      if (!origin) {
        return new Response(null, { status: 403, headers: basePrivateHeaders });
      }
      return new Response(null, {
        status: 204,
        headers: {
          ...privateHeaders(request, env),
          'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
          'Access-Control-Allow-Headers': 'Range',
          'Access-Control-Expose-Headers': 'Accept-Ranges, Content-Length, Content-Range, Content-Type, ETag',
          'Access-Control-Max-Age': '300',
        },
      });
    }
    if (!route || (request.method !== 'GET' && request.method !== 'HEAD')) {
      return privateResponse('Not found', 404, request, env);
    }
    if (!env.CLOUDFLARE_FILE_SIGNING_SECRET
      || !env.STUDYPATH_API_URL
      || !env.B2_S3_ENDPOINT
      || !env.B2_BUCKET
      || !env.B2_REGION
      || !env.B2_APPLICATION_KEY_ID
      || !env.B2_APPLICATION_KEY) {
      return new Response('Delivery service unavailable', { status: 503, headers: { 'Cache-Control': 'private, no-store' } });
    }
    const token = url.searchParams.get('t');
    if (!token || !token.includes('.')) return privateResponse('Unauthorized', 401, request, env);
    const [payloadEncoded, signatureEncoded] = token.split('.', 2);
    let payload: { fileId: number; subject?: string; key: string; name?: string; mime?: string; expires: number };
    try {
      payload = JSON.parse(new TextDecoder().decode(base64UrlDecode(payloadEncoded)));
    } catch {
      return privateResponse('Unauthorized', 401, request, env);
    }
    if (!Number.isSafeInteger(payload.fileId)
      || !payload.key
      || !Number.isSafeInteger(payload.expires)
      || payload.expires <= Math.floor(Date.now() / 1000)) {
      return privateResponse('Expired or unauthorized', 401, request, env);
    }
    let expected: Uint8Array;
    let provided: Uint8Array;
    try {
      expected = await hmacSha256(env.CLOUDFLARE_FILE_SIGNING_SECRET, encoder.encode(payloadEncoded));
      provided = base64UrlDecode(signatureEncoded);
    } catch {
      return privateResponse('Unauthorized', 401, request, env);
    }
    if (expected.length !== provided.length) return privateResponse('Unauthorized', 401, request, env);
    let authorized = 0;
    for (let index = 0; index < expected.length; index++) authorized |= expected[index] ^ provided[index];
    if (authorized !== 0) return privateResponse('Unauthorized', 401, request, env);
    if (Number(route[1]) !== payload.fileId
      || !payload.subject
      || !validObjectKey(payload.key)
      || (payload.name !== undefined && (typeof payload.name !== 'string' || payload.name.length > 255))
      || (payload.mime !== undefined && (typeof payload.mime !== 'string' || payload.mime.length > 255))) {
      return privateResponse('Unauthorized', 401, request, env);
    }
    const range = request.headers.get('Range');
    if (range && (range.length > 100 || !/^bytes=\d*-\d*$/.test(range))) {
      return privateResponse('Invalid range', 416, request, env);
    }
    const authorization = await fetch(
      `${env.STUDYPATH_API_URL.replace(/\/+$/, '')}/api/storage/delivery-authorize/${payload.fileId}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ t: token }),
      },
    ).catch(() => null);
    if (!authorization || !authorization.ok) {
      return new Response('Unauthorized', { status: 401, headers: privateHeaders(request, env) });
    }
    const authorizationBody = await authorization.json().catch(() => ({ authorized: false })) as { authorized?: boolean };
    if (authorizationBody.authorized !== true) {
      return new Response('Unauthorized', { status: 401, headers: privateHeaders(request, env) });
    }

    let response: Response;
    try {
      response = await signedB2Get(
        env.B2_S3_ENDPOINT,
        env.B2_BUCKET,
        payload.key,
        env.B2_REGION,
        env.B2_APPLICATION_KEY_ID,
        env.B2_APPLICATION_KEY,
        range,
        request.method === 'HEAD' ? 'HEAD' : 'GET',
      );
    } catch (error) {
      console.error('[storage-provider]', {
        provider: 'Backblaze B2',
        operation: request.method,
        errorName: error instanceof Error ? error.name : 'UnknownError',
        providerCode: null,
        httpStatusCode: null,
        requestId: null,
      });
      return privateResponse('Storage temporarily unavailable', 502, request, env);
    }
    if (!response.ok) {
      await logB2Failure(response, request.method === 'HEAD' ? 'HEAD' : 'GET');
      const headers = privateHeaders(request, env);
      if (response.status === 416) {
        const contentRange = response.headers.get('Content-Range');
        if (contentRange) headers['Content-Range'] = contentRange;
        headers['Access-Control-Expose-Headers'] = 'Content-Range';
      }
      return new Response('Storage object unavailable', {
        status: response.status === 404 || response.status === 416 ? response.status : 502,
        headers,
      });
    }
    const headers = new Headers(response.headers);
    headers.set('Cache-Control', 'private, no-store');
    headers.set('X-Content-Type-Options', 'nosniff');
    const corsHeaders = privateHeaders(request, env);
    if (corsHeaders['Access-Control-Allow-Origin']) {
      headers.set('Access-Control-Allow-Origin', corsHeaders['Access-Control-Allow-Origin']);
      headers.set('Vary', 'Origin');
    }
    headers.set('Access-Control-Expose-Headers', 'Accept-Ranges, Content-Length, Content-Range, Content-Type, ETag');
    const safeName = (payload.name || 'StudyPath-file')
      .replace(/[\r\n"\\]/g, '_')
      .replace(/[^\u0020-\u007e]/g, '_')
      .slice(0, 180);
    const mime = payload.mime || 'application/octet-stream';
const isPreviewable =
  mime === 'application/pdf' ||
  mime.startsWith('image/') ||
  mime === 'text/plain';

headers.set(
  'Content-Disposition',
  `${isPreviewable ? 'inline' : 'attachment'}; filename="${safeName}"`,
);

headers.set('Content-Type', mime);
    return new Response(request.method === 'HEAD' ? null : response.body, {
      status: response.status,
      headers,
    });
  },
};
