import { StorageProviderError } from './errors.js';
import type { UploadSession, UploadState } from './types/storage.types.js';

const ALLOWED_TRANSITIONS: Record<UploadState, readonly UploadState[]> = {
  initiated: ['uploading', 'failed', 'cancelled', 'expired'],
  uploading: ['verifying', 'failed', 'cancelled', 'expired'],
  verifying: ['completed', 'failed', 'cancelled', 'expired'],
  completed: [],
  failed: [],
  cancelled: [],
  expired: [],
};

export function canTransitionUploadState(from: UploadState, to: UploadState): boolean {
  return ALLOWED_TRANSITIONS[from].includes(to);
}

export function transitionUploadSession(
  session: UploadSession,
  nextState: UploadState,
  now: Date = new Date(),
): UploadSession {
  if (!canTransitionUploadState(session.state, nextState)) {
    throw new StorageProviderError(
      'INVALID_UPLOAD_STATE',
      `Cannot transition upload session from "${session.state}" to "${nextState}"`,
    );
  }
  return {
    ...session,
    state: nextState,
    updatedAt: now,
  };
}
