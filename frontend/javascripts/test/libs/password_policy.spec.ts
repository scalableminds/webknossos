import { isTrivialPassword } from "libs/password_policy";
import { describe, expect, it } from "vitest";

// Keep in sync with test/backend/PasswordPolicyTestSuite.scala
const trivialPasswords = [
  "111111111111",
  "aaaaaaaaaaaa",
  "123456789012",
  "987654321098",
  "abcdefghijkl",
  "qwertyuiopqw",
  "asdfghjklasd",
  "abcabcabcabc",
  "abcdeabcdeab",
  "1234512345123",
  "Password2024!",
  "P@ssword1234",
  "webknossos123",
  "aaaa1111bbbb",
  "Password@2024",
  "Passw0rd2024!",
  "Admin@123456",
  "ILOVEYOU1234",
  "\u{1F600}\u{1F600}\u{1F600}\u{1F600}\u{1F600}\u{1F600}abc",
];

const acceptablePasswords = [
  "correct horse battery staple",
  "Tr0ub4dor&3xyz",
  "kq7#Lm2!vZp9",
  "CollabTestPwd0!",
  "my-password-is-long",
  // short passwords only need as many distinct characters as they have (for small configured minimum lengths)
  "aB3!",
];

describe("password_policy", () => {
  it.each(trivialPasswords)("rejects trivial password %s", (password) => {
    expect(isTrivialPassword(password)).toBe(true);
  });

  it("does not reject overly long passwords as trivial (handled by the max length rule)", () => {
    expect(isTrivialPassword("abcdef".repeat(100_000) + "g")).toBe(false);
  });

  it.each(acceptablePasswords)("accepts password %s", (password) => {
    expect(isTrivialPassword(password)).toBe(false);
  });
});
