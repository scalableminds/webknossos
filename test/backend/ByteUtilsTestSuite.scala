package backend

import com.scalableminds.util.tools.ByteUtils
import org.scalatest.wordspec.AsyncWordSpec

import java.nio.{ByteBuffer, ByteOrder}

class ByteUtilsTestSuite extends AsyncWordSpec {

  class ByteUtilsTest extends ByteUtils

  "converting long to bytes" should {
    "work correctly" in {
      val long = 123456789L
      val byteUtil = new ByteUtilsTest
      val bytesInLittleEndian = byteUtil.longToBytes(long)

      assert(BigInt(bytesInLittleEndian.reverse) == long)
    }
  }

  "converting int to bytes" should {
    "produce little endian bytes" in {
      val byteUtil = new ByteUtilsTest
      for (int <- Seq(0, 7, 255, 256, 100000, 123456789, Int.MaxValue, -1, Int.MinValue)) {
        val expected = ByteBuffer.allocate(4).order(ByteOrder.LITTLE_ENDIAN).putInt(int).array()
        assert(byteUtil.intToBytes(int).sameElements(expected), s"for $int")
      }
      succeed
    }
  }

}
