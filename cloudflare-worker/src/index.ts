
const encoder = new TextEncoder();

const BASE_PRIVATE_HEADERS = {
  'Cache-Control': 'private, no-store',
};

const EXPOSED_HEADERS =
  'Accept-Ranges, Content-Length, Content-Range, Content-Type, ETag, Last-Modified';

const AUTHORIZATION_TIMEOUT_MS = 10_000;

interface WorkerEnv {
  STUDYPATH_ALLOWED_ORIGINS?: string;
  CLOUDFLARE_FILE_SIGNING_SECRET?: string;
  STUDYPATH_API_URL?: string;
  B2_S3_ENDPOINT?: string;
  B2_BUCKET?: string;
  B2_REGION?: string;
  B2_APPLICATION_KEY_ID?: string;
  B2_APPLICATION_KEY?: string;
}

interface DeliveryPayload {
  fileId: number;
  subject: string;
  key: string;
  name?: string;
  mime?: string;
  expires: number;
}

function allowedCorsOrigin(
  request: Request,
  env: WorkerEnv,
): string | null {
  const origin = request.headers.get('Origin');

  if (!origin) return null;

  const allowed = (env.STUDYPATH_ALLOWED_ORIGINS || '')
    .split(',')
    .map(value => value.trim().replace(/\/+$/, ''))
    .filter(Boolean);

  return allowed.includes(origin.replace(/\/+$/, ''))
    ? origin
    : null;
}

function privateHeaders(
  request: Request,
  env: WorkerEnv,
): Headers {
  const headers = new Headers(BASE_PRIVATE_HEADERS);
  const origin = allowedCorsOrigin(request, env);

  if (origin) {
    headers.set('Access-Control-Allow-Origin', origin);
    headers.set('Vary', 'Origin');
  }

  return headers;
}

function privateResponse(
  body: string,
  status: number,
  request: Request,
  env: WorkerEnv,
): Response {
  return new Response(body, {
    status,
    headers: privateHeaders(request, env),
  });
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function base64UrlDecode(value: string): Uint8Array {
  if (
    !value ||
    !/^[A-Za-z0-9_-]+$/.test(value) ||
    value.length % 4 === 1
  ) {
    throw new Error('Invalid base64url value');
  }

  const normalized = value
    .replace(/-/g, '+')
    .replace(/_/g, '/');

  const padded =
    normalized + '='.repeat((4 - normalized.length % 4) % 4);

  const binary = atob(padded);

  return Uint8Array.from(
    binary,
    character => character.charCodeAt(0),
  );
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map(byte => byte.toString(16).padStart(2, '0'))
    .join('');
}

async function hmacSha256(
  secret: string,
  data: Uint8Array,
): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    'raw',
    toArrayBuffer(encoder.encode(secret)),
    {
      name: 'HMAC',
      hash: 'SHA-256',
    },
    false,
    ['sign'],
  );

  return new Uint8Array(
    await crypto.subtle.sign(
      'HMAC',
      key,
      toArrayBuffer(data),
    ),
  );
}

async function sha256Hex(
  value: Uint8Array,
): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    toArrayBuffer(value),
  );

  return hex(new Uint8Array(digest));
}

function uriEncodePath(value: string): string {
  return value
    .split('/')
    .map(segment =>
      encodeURIComponent(segment).replace(
        /[!'()*]/g,
        character =>
          `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
      ),
    )
    .join('/');
}

function validObjectKey(key: string): boolean {
  const segments = key.split('/');

  return (
    key.length > 0 &&
    key.length <= 2048 &&
    !key.startsWith('/') &&
    !key.includes('\\') &&
    !/[\u0000-\u001f\u007f]/.test(key) &&
    segments.every(
      segment =>
        segment !== '' &&
        segment !== '.' &&
        segment !== '..',
    ) &&
    /^[0-9a-f-]{36}$/i.test(segments[0] || '')
  );
}

function validMimeType(mime: unknown): mime is string {
  return (
    typeof mime === 'string' &&
    mime.length > 0 &&
    mime.length <= 255 &&
    /^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/.test(mime)
  );
}

function validPayload(
  value: unknown,
): value is DeliveryPayload {
  if (
    typeof value !== 'object' ||
    value === null ||
    Array.isArray(value)
  ) {
    return false;
  }

  const payload = value as Record<string, unknown>;

  return (
    Number.isSafeInteger(payload.fileId) &&
    (payload.fileId as number) > 0 &&
    typeof payload.subject === 'string' &&
    payload.subject.length > 0 &&
    payload.subject.length <= 255 &&
    typeof payload.key === 'string' &&
    validObjectKey(payload.key) &&
    Number.isSafeInteger(payload.expires) &&
    (payload.expires as number) > Math.floor(Date.now() / 1000) &&
    (
      payload.name === undefined ||
      (
        typeof payload.name === 'string' &&
        payload.name.length <= 255 &&
        !/[\r\n\u0000]/.test(payload.name)
      )
    ) &&
    (
      payload.mime === undefined ||
      validMimeType(payload.mime)
    )
  );
}

function validRange(range: string | null): boolean {
  if (!range) return true;

  if (
    range.length > 100 ||
    !/^bytes=(?:\d+-\d*|-\d+)$/.test(range)
  ) {
    return false;
  }

  const value = range.slice(6);
  const [start, end] = value.split('-');

  try {
    if (!start) {
      return BigInt(end) > 0n;
    }

    if (!end) return true;

    return BigInt(start) <= BigInt(end);
  } catch {
    return false;
  }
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
): Promise<Response> {
  const url = new URL(endpoint);

  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error('Invalid B2 endpoint');
  }

  // B2 S3-compatible path-style URL.
  url.pathname =
    `/${encodeURIComponent(bucket)}/${uriEncodePath(key)}`;

  url.search = '';

  const now = new Date();

  const amzDate = now
    .toISOString()
    .replace(/[:-]|\.\d{3}/g, '');

  const dateStamp = amzDate.slice(0, 8);
  const service = 's3';
  const host = url.host;

  // IMPORTANT:
  // Do not add a trailing newline here.
  // canonicalRequest joins these fields with exactly one newline.
  const canonicalHeaders = [
    `host:${host}`,
    ...(range ? [`range:${range}`] : []),
    'x-amz-content-sha256:UNSIGNED-PAYLOAD',
    `x-amz-date:${amzDate}`,
  ].join('\n');

  const signedHeaders = [
    'host',
    ...(range ? ['range'] : []),
    'x-amz-content-sha256',
    'x-amz-date',
  ].join(';');

  const canonicalRequest = [
    method,
    url.pathname,
    '',
    canonicalHeaders,
    signedHeaders,
    'UNSIGNED-PAYLOAD',
  ].join('\n');

  const credentialScope =
    `${dateStamp}/${region}/${service}/aws4_request`;

  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    await sha256Hex(encoder.encode(canonicalRequest)),
  ].join('\n');

  async function hmac(
    keyBytes: Uint8Array,
    message: string,
  ): Promise<Uint8Array> {
    const key = await crypto.subtle.importKey(
      'raw',
      toArrayBuffer(keyBytes),
      {
        name: 'HMAC',
        hash: 'SHA-256',
      },
      false,
      ['sign'],
    );

    return new Uint8Array(
      await crypto.subtle.sign(
        'HMAC',
        key,
        toArrayBuffer(encoder.encode(message)),
      ),
    );
  }

  const kDate = await hmac(
    encoder.encode(`AWS4${secretAccessKey}`),
    dateStamp,
  );

  const kRegion = await hmac(kDate, region);
  const kService = await hmac(kRegion, service);
  const kSigning = await hmac(kService, 'aws4_request');

  const signature = hex(
    await hmac(kSigning, stringToSign),
  );

  const headers = new Headers();

  headers.set('X-Amz-Date', amzDate);
  headers.set('X-Amz-Content-Sha256', 'UNSIGNED-PAYLOAD');

  // The fetch URL supplies the Host header.
  // Host is included in the SigV4 canonical request.

  if (range) {
    headers.set('Range', range);
  }

  headers.set(
    'Authorization',
    `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  );

  return fetch(url.toString(), {
    method,
    headers,
  });
}

async function logB2Failure(
  response: Response,
  operation: 'GET' | 'HEAD',
): Promise<void> {
  const body = await response
    .clone()
    .text()
    .catch(() => '');

  const match = body.match(/<Code>([^<]{1,80})<\/Code>/i);

  const providerCode =
    match && /^[A-Za-z0-9._-]+$/.test(match[1])
      ? match[1]
      : null;

  const requestId =
    response.headers.get('x-amz-request-id') ||
    response.headers.get('x-bz-request-id') ||
    null;

  console.error('[storage-provider]', {
    provider: 'Backblaze B2',
    operation,
    errorName: providerCode || 'ProviderError',
    providerCode,
    httpStatusCode: response.status,
    requestId,
  });
}

function safeFilename(name: string | undefined): string {
  const value = name || 'StudyPath-file';

  return value
    .replace(/[\r\n"\\]/g, '_')
    .replace(/[^\u0020-\u007e]/g, '_')
    .slice(0, 180) || 'StudyPath-file';
}

function isPreviewableMime(mime: string): boolean {
  return (
    mime === 'application/pdf' ||
    mime === 'text/plain' ||
    (
      mime.startsWith('image/') &&
      mime !== 'image/svg+xml'
    )
  );
}

function validateEnvironment(
  env: WorkerEnv,
): boolean {
  return Boolean(
    env.CLOUDFLARE_FILE_SIGNING_SECRET &&
    env.STUDYPATH_API_URL &&
    env.B2_S3_ENDPOINT &&
    env.B2_BUCKET &&
    env.B2_REGION &&
    env.B2_APPLICATION_KEY_ID &&
    env.B2_APPLICATION_KEY,
  );
}

function validApiUrl(value: string): boolean {
  try {
    const url = new URL(value);

    return (
      url.protocol === 'https:' ||
      (
        url.protocol === 'http:' &&
        (
          url.hostname === 'localhost' ||
          url.hostname === '127.0.0.1'
        )
      )
    );
  } catch {
    return false;
  }
}

async function authorizeDelivery(
  apiUrl: string,
  fileId: number,
  token: string,
): Promise<boolean> {
  const controller = new AbortController();

  const timeout = setTimeout(
    () => controller.abort(),
    AUTHORIZATION_TIMEOUT_MS,
  );

  try {
    const response = await fetch(
      `${apiUrl.replace(/\/+$/, '')}/api/storage/delivery-authorize/${fileId}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ t: token }),
        signal: controller.signal,
      },
    );

    if (!response.ok) return false;

    const contentType =
      response.headers.get('Content-Type') || '';

    if (!contentType.toLowerCase().includes('application/json')) {
      return false;
    }

    const bodyText = await response.text();

    // Authorization response should be very small.
    if (bodyText.length > 4096) return false;

    const body = JSON.parse(bodyText) as {
      authorized?: unknown;
    };

    return body.authorized === true;
  } catch {
    return false;
  } finally {
    clearTimeout(timeout);
  }
}

function buildCorsPreflightResponse(
  request: Request,
  env: WorkerEnv,
): Response {
  const origin = allowedCorsOrigin(request, env);

  if (!origin) {
    return new Response(null, {
      status: 403,
      headers: BASE_PRIVATE_HEADERS,
    });
  }

  const headers = privateHeaders(request, env);

  headers.set(
    'Access-Control-Allow-Methods',
    'GET, HEAD, OPTIONS',
  );

  headers.set(
    'Access-Control-Allow-Headers',
    'Range',
  );

  headers.set(
    'Access-Control-Expose-Headers',
    EXPOSED_HEADERS,
  );

  headers.set('Access-Control-Max-Age', '300');

  return new Response(null, {
    status: 204,
    headers,
  });
}

function buildProviderResponseHeaders(
  providerResponse: Response,
  request: Request,
  env: WorkerEnv,
  payload: DeliveryPayload,
): Headers {
  const headers = privateHeaders(request, env);
  const providerHeaders = providerResponse.headers;

  // Forward only the headers needed by the browser.
  const allowedProviderHeaders = [
    'Content-Length',
    'Content-Range',
    'Accept-Ranges',
    'ETag',
    'Last-Modified',
  ];

  for (const name of allowedProviderHeaders) {
    const value = providerHeaders.get(name);

    if (value !== null) {
      headers.set(name, value);
    }
  }

  const mime = payload.mime || 'application/octet-stream';
  const filename = safeFilename(payload.name);

  headers.set('Content-Type', mime);
  headers.set('X-Content-Type-Options', 'nosniff');

  headers.set(
    'Content-Disposition',
    `${isPreviewableMime(mime) ? 'inline' : 'attachment'}; filename="${filename}"`,
  );

  headers.set(
    'Access-Control-Expose-Headers',
    EXPOSED_HEADERS,
  );

  return headers;
}

export default {
  async fetch(
    request: Request,
    env: WorkerEnv,
  ): Promise<Response> {
    const url = new URL(request.url);

    const route = /^\/file\/([1-9]\d*)$/.exec(
      url.pathname,
    );

    const isFileRoute =
      /^\/file\/[1-9]\d*$/.test(url.pathname);

    // CORS preflight.
    if (request.method === 'OPTIONS' && isFileRoute) {
      return buildCorsPreflightResponse(request, env);
    }

    if (
      !route ||
      (
        request.method !== 'GET' &&
        request.method !== 'HEAD'
      )
    ) {
      return privateResponse(
        'Not found',
        404,
        request,
        env,
      );
    }

    // Required environment configuration.
    if (!validateEnvironment(env)) {
      return privateResponse(
        'Delivery service unavailable',
        503,
        request,
        env,
      );
    }

    if (!validApiUrl(env.STUDYPATH_API_URL!)) {
      return privateResponse(
        'Delivery service unavailable',
        503,
        request,
        env,
      );
    }

    // Read token.
    const token = url.searchParams.get('t');

    if (!token || token.length > 8192) {
      return privateResponse(
        'Unauthorized',
        401,
        request,
        env,
      );
    }

    const tokenParts = token.split('.');

    if (tokenParts.length !== 2) {
      return privateResponse(
        'Unauthorized',
        401,
        request,
        env,
      );
    }

    const [payloadEncoded, signatureEncoded] = tokenParts;

    let payload: DeliveryPayload;

    try {
      const decoded = base64UrlDecode(payloadEncoded);

      const parsed: unknown = JSON.parse(
        new TextDecoder().decode(decoded),
      );

      if (!validPayload(parsed)) {
        return privateResponse(
          'Unauthorized',
          401,
          request,
          env,
        );
      }

      payload = parsed;
    } catch {
      return privateResponse(
        'Unauthorized',
        401,
        request,
        env,
      );
    }

    // Verify expiry again immediately before authorization.
    if (
      payload.expires <= Math.floor(Date.now() / 1000)
    ) {
      return privateResponse(
        'Expired or unauthorized',
        401,
        request,
        env,
      );
    }

    // Verify HMAC signature.
    let expected: Uint8Array;
    let provided: Uint8Array;

    try {
      expected = await hmacSha256(
        env.CLOUDFLARE_FILE_SIGNING_SECRET!,
        encoder.encode(payloadEncoded),
      );

      provided = base64UrlDecode(signatureEncoded);
    } catch {
      return privateResponse(
        'Unauthorized',
        401,
        request,
        env,
      );
    }

    if (expected.length !== provided.length) {
      return privateResponse(
        'Unauthorized',
        401,
        request,
        env,
      );
    }

    // Constant-time comparison.
    let difference = 0;

    for (let index = 0; index < expected.length; index++) {
      difference |= expected[index] ^ provided[index];
    }

    if (difference !== 0) {
      return privateResponse(
        'Unauthorized',
        401,
        request,
        env,
      );
    }

    // Ensure URL file ID matches signed token.
    if (Number(route[1]) !== payload.fileId) {
      return privateResponse(
        'Unauthorized',
        401,
        request,
        env,
      );
    }

    // Validate requested byte range.
    const range = request.headers.get('Range');

    if (!validRange(range)) {
      return privateResponse(
        'Invalid range',
        416,
        request,
        env,
      );
    }

    // Recheck access against StudyPath backend.
    // This allows share revocation and permission changes
    // to take effect even when the signed token is not expired.
    const authorized = await authorizeDelivery(
      env.STUDYPATH_API_URL!,
      payload.fileId,
      token,
    );

    if (!authorized) {
      return privateResponse(
        'Unauthorized',
        401,
        request,
        env,
      );
    }

    // Fetch private object from Backblaze B2.
    let providerResponse: Response;

    try {
      providerResponse = await signedB2Get(
        env.B2_S3_ENDPOINT!,
        env.B2_BUCKET!,
        payload.key,
        env.B2_REGION!,
        env.B2_APPLICATION_KEY_ID!,
        env.B2_APPLICATION_KEY!,
        range,
        request.method === 'HEAD' ? 'HEAD' : 'GET',
      );
    } catch (error) {
      console.error('[storage-provider]', {
        provider: 'Backblaze B2',
        operation: request.method,
        errorName:
          error instanceof Error
            ? error.name
            : 'UnknownError',
        providerCode: null,
        httpStatusCode: null,
        requestId: null,
      });

      return privateResponse(
        'Storage temporarily unavailable',
        502,
        request,
        env,
      );
    }

    // Handle B2 errors.
    if (!providerResponse.ok) {
      await logB2Failure(
        providerResponse,
        request.method === 'HEAD' ? 'HEAD' : 'GET',
      );

      const headers = privateHeaders(request, env);

      if (providerResponse.status === 416) {
        const contentRange =
          providerResponse.headers.get('Content-Range');

        if (contentRange) {
          headers.set('Content-Range', contentRange);
        }

        headers.set(
          'Access-Control-Expose-Headers',
          'Content-Range',
        );
      }

      const status =
        providerResponse.status === 404 ||
        providerResponse.status === 416
          ? providerResponse.status
          : 502;

      return new Response(
        'Storage object unavailable',
        {
          status,
          headers,
        },
      );
    }

    // Build safe response headers.
    const headers = buildProviderResponseHeaders(
      providerResponse,
      request,
      env,
      payload,
    );

    return new Response(
      request.method === 'HEAD'
        ? null
        : providerResponse.body,
      {
        status: providerResponse.status,
        headers,
      },
    );
  },
};
