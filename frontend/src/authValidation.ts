export function getPasswordChecks(password: string) {
  return {
    length: password.length >= 8,
    letters: /[A-Za-z]/.test(password),
    digits: /\d/.test(password),
    specialCharacters: /[^A-Za-z0-9\s]/.test(password),
  };
}
