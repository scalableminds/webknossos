package security

import java.util.Locale

/*
 * Simple heuristic to reject trivial passwords (e.g. "111111111111", "123456789012", "abcabcabcabc", "Password2024!").
 * This is not a strength estimator; it only catches the most obvious cases. Applied to newly set passwords only.
 * Keep in sync with frontend/javascripts/libs/password_policy.ts
 */
object PasswordPolicy {

  private val minDistinctCharacters = 5

  private val sequences = Seq(
    "0123456789",
    "abcdefghijklmnopqrstuvwxyz",
    "qwertyuiop",
    "qwertzuiop",
    "azertyuiop",
    "asdfghjkl",
    "zxcvbnm",
    "yxcvbnm"
  )

  private val commonWords = Set(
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
    "secret"
  )

  // Upper bound for new passwords. Also keeps the quadratic checks below cheap.
  val maxLength = 512

  def isTrivial(password: String): Boolean =
    if (password.length > maxLength) false // rejected by the length constraint instead
    else {
      val normalized = password.toLowerCase(Locale.ROOT)
      hasTooFewDistinctCharacters(normalized) || isRepetition(normalized) || isSequence(normalized) || isCommonWord(
        normalized
      )
    }

  // Does not demand more distinct characters than the password has, so that short configured minimum lengths work.
  private def hasTooFewDistinctCharacters(password: String): Boolean = {
    val codePointCount = password.codePointCount(0, password.length)
    password.codePoints().distinct().count() < math.min(minDistinctCharacters, codePointCount)
  }

  // e.g. "abcdabcdabcd" or "passpasspass"
  private def isRepetition(password: String): Boolean =
    (1 to password.length / 2).exists { period =>
      password.indices.drop(period).forall(i => password(i) == password(i - period))
    }

  // e.g. "123456789012", "zyxwvutsrqpo", "qwertyuiopqw"
  private def isSequence(password: String): Boolean =
    sequences.exists { sequence =>
      val repeated = sequence * (password.length / sequence.length + 2)
      repeated.contains(password) || repeated.reverse.contains(password)
    }

  private def lettersOnly(password: String): String = password.replaceAll("[^\\p{L}]", "")

  private def replaceLeetCharacters(password: String): String =
    password.replace('@', 'a').replace('$', 's').replace('0', 'o').replace('3', 'e')

  // e.g. "Password2024!", "Password@2024", "P@ssw0rd2024" or "webknossos123"
  private def isCommonWord(password: String): Boolean = {
    // Leading and trailing digits and symbols are decoration, the rest may use leetspeak.
    val core = password.replaceAll("^[^\\p{L}]+|[^\\p{L}]+$", "")
    commonWords.contains(lettersOnly(replaceLeetCharacters(password))) ||
    commonWords.contains(lettersOnly(replaceLeetCharacters(core)))
  }
}
