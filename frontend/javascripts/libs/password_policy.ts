import type { Rule } from "antd/es/form";
import features from "features";
import messages from "messages";

// Simple heuristic to reject trivial passwords (e.g. "111111111111", "123456789012", "abcabcabcabc", "Password2024!").
// This is not a strength estimator; it only catches the most obvious cases.
// Keep in sync with app/security/PasswordPolicy.scala

const MIN_DISTINCT_CHARACTERS = 5;

const SEQUENCES = [
  "0123456789",
  "abcdefghijklmnopqrstuvwxyz",
  "qwertyuiop",
  "qwertzuiop",
  "azertyuiop",
  "asdfghjkl",
  "zxcvbnm",
  "yxcvbnm",
];

const COMMON_WORDS = new Set([
  "password",
  "passwort",
  "webknossos",
  "qwerty",
  "qwertz",
  "letmein",
  "welcome",
  "admin",
  "iloveyou",
  "changeme",
  "secret",
]);

// Does not demand more distinct characters than the password has, so that short configured minimum lengths work.
function hasTooFewDistinctCharacters(password: string): boolean {
  const codePoints = Array.from(password);
  return new Set(codePoints).size < Math.min(MIN_DISTINCT_CHARACTERS, codePoints.length);
}

// e.g. "abcdabcdabcd" or "passpasspass"
function isRepetition(password: string): boolean {
  for (let period = 1; period <= Math.floor(password.length / 2); period++) {
    let matches = true;
    for (let i = period; i < password.length; i++) {
      if (password[i] !== password[i - period]) {
        matches = false;
        break;
      }
    }
    if (matches) return true;
  }
  return false;
}

// e.g. "123456789012", "zyxwvutsrqpo", "qwertyuiopqw"
function isSequence(password: string): boolean {
  return SEQUENCES.some((sequence) => {
    const repeated = sequence.repeat(Math.floor(password.length / sequence.length) + 2);
    const reversed = repeated.split("").reverse().join("");
    return repeated.includes(password) || reversed.includes(password);
  });
}

function lettersOnly(password: string): string {
  return password.replace(/[^\p{L}]/gu, "");
}

function replaceLeetCharacters(password: string): string {
  return password
    .replaceAll("@", "a")
    .replaceAll("$", "s")
    .replaceAll("0", "o")
    .replaceAll("3", "e");
}

// e.g. "Password2024!", "Password@2024", "P@ssw0rd2024" or "webknossos123"
function isCommonWord(password: string): boolean {
  // Leading and trailing digits and symbols are decoration, the rest may use leetspeak.
  const core = password.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, "");
  return (
    COMMON_WORDS.has(lettersOnly(replaceLeetCharacters(password))) ||
    COMMON_WORDS.has(lettersOnly(replaceLeetCharacters(core)))
  );
}

// Upper bound for new passwords. Also keeps the quadratic checks cheap.
export const PASSWORD_MAX_LENGTH = 512;

export function isTrivialPassword(password: string): boolean {
  // Overly long passwords are rejected by the length rule instead
  if (password.length > PASSWORD_MAX_LENGTH) return false;
  const normalized = password.toLowerCase();
  return (
    hasTooFewDistinctCharacters(normalized) ||
    isRepetition(normalized) ||
    isSequence(normalized) ||
    isCommonWord(normalized)
  );
}

export function getPasswordMinLength(): number {
  return features().passwordMinLength;
}

// Rules for a newly chosen password (not for login or for the old password).
export function getNewPasswordRules(): Rule[] {
  const minLength = getPasswordMinLength();
  return [
    {
      min: minLength,
      message: messages["auth.registration_password_length"](minLength),
    },
    {
      max: PASSWORD_MAX_LENGTH,
      message: messages["auth.registration_password_max_length"](PASSWORD_MAX_LENGTH),
    },
    {
      validator: (_, value: string | undefined) =>
        value == null || value.length < minLength || !isTrivialPassword(value)
          ? Promise.resolve()
          : Promise.reject(new Error(messages["auth.registration_password_trivial"])),
    },
  ];
}
