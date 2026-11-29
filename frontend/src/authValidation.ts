export function getPasswordChecks(password: string) {
  return {
    length: password.length >= 8,
    uppercase: /[A-Z]/.test(password),
    lowercase: /[a-z]/.test(password),
    digits: /\d/.test(password),
    specialCharacters: /[^A-Za-z0-9\s]/.test(password),
  };
}
