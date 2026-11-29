import { describe, expect, it } from 'vitest';
import {
  cleanRecoveryUrl,
  createRecoveryMarker,
  getRecoveryUrlState,
  isRecoveryMarkerValid,
} from './authRecovery';

describe('password recovery callback state', () => {
  it('does not treat a stale flow query alone as an active recovery callback', () => {
    expect(getRecoveryUrlState('?flow=recovery', '')).toEqual({
      isRecovery: true,
      hasCallback: false,
      hasError: false,
    });
  });

  it('recognizes recovery callbacks and provider errors', () => {
    expect(getRecoveryUrlState('?flow=recovery&code=pkce-code', '')).toMatchObject({
      isRecovery: true,
      hasCallback: true,
      hasError: false,
    });
    expect(getRecoveryUrlState('?flow=recovery&error_code=otp_expired', '')).toMatchObject({
      isRecovery: true,
      hasCallback: true,
      hasError: true,
    });
  });

  it('removes only recovery callback parameters from the URL', () => {
    expect(cleanRecoveryUrl(new URL(
      'https://studypath.example/?flow=recovery&code=secret&tab=home#type=recovery&access_token=secret',
    ))).toBe('/?tab=home');
  });

  it('ties the short-lived marker to the current user and unexpired session', () => {
    const marker = createRecoveryMarker('user-1', 2000);
    expect(isRecoveryMarkerValid(marker, 'user-1', 1000)).toBe(true);
    expect(isRecoveryMarkerValid(marker, 'user-2', 1000)).toBe(false);
    expect(isRecoveryMarkerValid(marker, 'user-1', 2000)).toBe(false);
    expect(isRecoveryMarkerValid('invalid-json', 'user-1', 1000)).toBe(false);
  });
});
