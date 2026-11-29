import { describe, expect, it } from 'vitest';
import { getPasswordChecks } from './authValidation';

describe('getPasswordChecks', () => {
  it('reports each password requirement independently', () => {
    expect(getPasswordChecks('short1')).toEqual({
      length: false,
      uppercase: false,
      lowercase: true,
      digits: true,
      specialCharacters: false,
    });
    expect(getPasswordChecks('lettersOnly')).toEqual({
      length: true,
      uppercase: true,
      lowercase: true,
      digits: false,
      specialCharacters: false,
    });
    expect(getPasswordChecks('lettersOnly!')).toEqual({
      length: true,
      uppercase: true,
      lowercase: true,
      digits: false,
      specialCharacters: true,
    });
    expect(getPasswordChecks('passw0rd')).toEqual({
      length: true,
      uppercase: false,
      lowercase: true,
      digits: true,
      specialCharacters: false,
    });
    expect(getPasswordChecks('passw0rd!')).toEqual({
      length: true,
      uppercase: false,
      lowercase: true,
      digits: true,
      specialCharacters: true,
    });
    expect(getPasswordChecks('Passw0rd!')).toEqual({
      length: true,
      uppercase: true,
      lowercase: true,
      digits: true,
      specialCharacters: true,
    });
  });
});
