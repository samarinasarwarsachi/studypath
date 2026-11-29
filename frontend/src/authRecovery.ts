export const RECOVERY_SESSION_KEY = 'studypath:password-recovery-session';
export const LEGACY_RECOVERY_KEY = 'studypath:password-recovery-pending';

const RECOVERY_PARAMS = ['flow', 'type'];
const CALLBACK_PARAMS = [
  'code',
  'token_hash',
  'access_token',
  'refresh_token',
  'error',
  'error_code',
  'error_description',
];

type RecoveryMarker = {
  userId: string;
  expiresAt: number;
};

export function clearRecoveryMarker(storage: Pick<Storage, 'removeItem'> = sessionStorage) {
  storage.removeItem(RECOVERY_SESSION_KEY);
}

const recoveryParams = (search: string, hash: string) => {
  const query = new URLSearchParams(search);
  const fragment = new URLSearchParams(hash.replace(/^#/, ''));
  const params = [query, fragment];
  const isRecovery = params.some(source =>
    RECOVERY_PARAMS.some(key => source.get(key) === 'recovery')
  );
  const hasCallback = isRecovery && params.some(source =>
    CALLBACK_PARAMS.some(key => source.has(key))
  );
  const hasError = isRecovery && params.some(source =>
    ['error', 'error_code', 'error_description'].some(key => source.has(key))
  );

  return { isRecovery, hasCallback, hasError };
};

export const getRecoveryUrlState = (
  search: string,
  hash: string,
) => recoveryParams(search, hash);

export function cleanRecoveryUrl(url: URL) {
  const state = recoveryParams(url.search, url.hash);
  if (!state.isRecovery) return `${url.pathname}${url.search}${url.hash}`;

  const cleaned = new URL(url.toString());
  for (const key of CALLBACK_PARAMS) cleaned.searchParams.delete(key);
  cleaned.searchParams.delete('flow');
  cleaned.searchParams.delete('type');

  const fragment = new URLSearchParams(cleaned.hash.replace(/^#/, ''));
  for (const key of [...CALLBACK_PARAMS, ...RECOVERY_PARAMS]) fragment.delete(key);
  const remainingFragment = fragment.toString();
  cleaned.hash = remainingFragment ? `#${remainingFragment}` : '';

  return `${cleaned.pathname}${cleaned.search}${cleaned.hash}`;
}

export function createRecoveryMarker(userId: string, expiresAt: number) {
  return JSON.stringify({ userId, expiresAt } satisfies RecoveryMarker);
}

export function isRecoveryMarkerValid(
  value: string | null,
  userId: string,
  now = Date.now(),
) {
  if (!value || !userId) return false;
  try {
    const marker = JSON.parse(value) as Partial<RecoveryMarker>;
    return marker.userId === userId
      && typeof marker.expiresAt === 'number'
      && Number.isFinite(marker.expiresAt)
      && marker.expiresAt > now;
  } catch {
    return false;
  }
}
