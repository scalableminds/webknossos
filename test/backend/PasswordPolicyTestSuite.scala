package backend

import org.scalatest.wordspec.AnyWordSpec
import security.PasswordPolicy

// Keep in sync with frontend/javascripts/test/libs/password_policy.spec.ts
class PasswordPolicyTestSuite extends AnyWordSpec {
  private val trivialPasswords = Seq(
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
    "\uD83D\uDE00\uD83D\uDE00\uD83D\uDE00\uD83D\uDE00\uD83D\uDE00\uD83D\uDE00abc"
  )

  private val acceptablePasswords = Seq(
    "correct horse battery staple",
    "Tr0ub4dor&3xyz",
    "kq7#Lm2!vZp9",
    "CollabTestPwd0!",
    "my-password-is-long",
    // short passwords only need as many distinct characters as they have (for small configured minimum lengths)
    "aB3!"
  )

  "PasswordPolicy" should {
    "reject trivial passwords" in
      trivialPasswords.foreach(password => assert(PasswordPolicy.isTrivial(password), password))
    "not reject overly long passwords as trivial (handled by the max length constraint)" in
      assert(!PasswordPolicy.isTrivial("abcdef" * 100000 + "g"))
    "accept non-trivial passwords" in
      acceptablePasswords.foreach(password => assert(!PasswordPolicy.isTrivial(password), password))
  }
}
