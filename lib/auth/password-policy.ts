export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 200;
export const PASSWORD_REQUIREMENTS_TEXT =
  "Use at least 8 characters, including both letters and numbers.";

/**
 * Sign-up password policy. Keep this in sync with the Zod schema in
 * lib/security/validation.ts and the requirements text shown on the Sign-up page.
 */
export function isStrongPassword(password: string): boolean {
  return (
    password.length >= PASSWORD_MIN_LENGTH &&
    password.length <= PASSWORD_MAX_LENGTH &&
    /[A-Za-z]/.test(password) &&
    /[0-9]/.test(password)
  );
}
