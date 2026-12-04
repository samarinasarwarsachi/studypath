type UnknownRecord = Record<string, unknown>;

function record(value: unknown): UnknownRecord {
  return typeof value === 'object' && value !== null
    ? value as UnknownRecord
    : {};
}

function safeText(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== 'string' || !value) return undefined;
  return value
    .replace(/https?:\/\/[^\s"'<>]+/gi, '[redacted-url]')
    .replace(/\b(authorization|credential|signature|x-amz-security-token|accesskeyid|secretaccesskey|token)\b\s*[:=]\s*[^\s,;]+/gi, '$1=[redacted]')
    .replace(/\b(x-amz-(?:credential|signature|security-token)|awsaccesskeyid)=([^&\s]+)/gi, '$1=[redacted]')
    .slice(0, maxLength);
}

export function logAwsStorageFailure(provider: string, operation: string, error: unknown): void {
  const source = record(error);
  const metadata = record(source.$metadata);
  const name = safeText(source.name, 100);
  const providerCode = safeText(source.Code ?? source.code ?? source.name, 100);
  const message = safeText(source.message, 500);
  const diagnostic = {
    event: 'storage.provider_failure',
    provider,
    operation,
    ...(name ? { errorName: name } : {}),
    ...(providerCode ? { providerCode } : {}),
    ...(message ? { message } : {}),
    ...(Number.isInteger(metadata.httpStatusCode) ? { httpStatusCode: metadata.httpStatusCode } : {}),
    ...(safeText(metadata.requestId, 200) ? { requestId: safeText(metadata.requestId, 200) } : {}),
    ...(safeText(metadata.extendedRequestId, 200) ? { extendedRequestId: safeText(metadata.extendedRequestId, 200) } : {}),
    ...(safeText(metadata.cfId, 200) ? { cfId: safeText(metadata.cfId, 200) } : {}),
    ...(Number.isInteger(metadata.attempts) ? { attempts: metadata.attempts } : {}),
    ...(Number.isInteger(metadata.totalRetryDelay) ? { totalRetryDelayMs: metadata.totalRetryDelay } : {}),
  };
  console.error('[storage-provider]', JSON.stringify(diagnostic));
}
