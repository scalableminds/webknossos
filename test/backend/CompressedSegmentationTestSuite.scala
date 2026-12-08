package backend

import com.scalableminds.util.geometry.Vec3Int
import com.scalableminds.webknossos.datastore.datareaders.precomputed.compressedsegmentation.{
  CompressedSegmentation32,
  CompressedSegmentation64
}
import org.scalatest.wordspec.AsyncWordSpec

import java.nio.{ByteBuffer, ByteOrder}

class CompressedSegmentationTestSuite extends AsyncWordSpec {

  "Compressed segmentation" when {

    /*
    # The compressed test data was created with this python code:
    import compressed_segmentation as cseg
    import numpy as np

    input = np.array([[[5, 5, 4],
            [4, 1, 7],
            [5, 3, 5]],

           [[3, 8, 5],
            [9, 8, 4],
            [4, 9, 3]],

           [[6, 1, 9],
            [3, 7, 8],
            [8, 0, 9]]], dtype=np.uint64)

    compressed = cseg.compress(input)

    # Compressed output
    # 1, 0, 0, 0, 66, 0, 0, 4, 2, 0, 0, 0, 36, 5, 0, 0, 131, 2, 0, 0, 52, 7, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 116, 1, 0, 0, 113, 6, 0, 0, 130, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 67, 8, 0, 0, 54, 7, 0, 0, 36, 8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 3, 0, 0, 0, 0, 0, 0, 0, 4, 0, 0, 0, 0, 0, 0, 0, 5, 0, 0, 0, 0, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0, 7, 0, 0, 0, 0, 0, 0, 0, 8, 0, 0, 0, 0, 0, 0, 0, 9, 0, 0, 0, 0, 0, 0, 0
     */

    val compressed = Array[Byte](1, 0, 0, 0, 66, 0, 0, 4, 2, 0, 0, 0, 36, 5, 0, 0, -125, 2, 0, 0, 52, 7, 0, 0, 0, 0, 0,
      0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 116, 1, 0, 0, 113, 6, 0, 0, -126, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
      0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 67, 8, 0, 0, 54, 7, 0, 0, 36, 8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
      0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
      0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
      0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
      0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
      0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 3, 0, 0, 0, 0, 0,
      0, 0, 4, 0, 0, 0, 0, 0, 0, 0, 5, 0, 0, 0, 0, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0, 7, 0, 0, 0, 0, 0, 0, 0, 8, 0, 0, 0,
      0, 0, 0, 0, 9, 0, 0, 0, 0, 0, 0, 0)

    "datatype uint64" should {

      "decompress compressed array" in {
        val decompressedBytes =
          CompressedSegmentation64.decompress(compressed, volumeSize = Array(3, 3, 3), blockSize = Vec3Int(8, 8, 8))
        val arr = new Array[Long](27)
        ByteBuffer.wrap(decompressedBytes).order(ByteOrder.LITTLE_ENDIAN).asLongBuffer().get(arr)
        assert(arr.sameElements(Array(5, 3, 6, 4, 9, 3, 5, 4, 8, 5, 8, 1, 1, 8, 7, 3, 9, 0, 4, 5, 9, 7, 4, 8, 5, 3, 9)))
      }
    }

    "datatype uint32" should {

      "decompress values that need more than one byte" in {
        // A 4x1x1 volume in a single 8x8x8 block, 2 bits per voxel, lookup table (100000, 7, 300, 70000).
        // Words: channel offset, block header (table offset 34 | 2 bits << 24, encoded values at 2),
        // 32 words of encoded values (512 voxels, only the first 4 are inside the volume), then the table.
        val encodedValues = 0 | (1 << 2) | (2 << 4) | (3 << 6)
        val channel = Array(34 | (2 << 24), 2, encodedValues) ++ Array.fill(31)(0) ++ Array(100000, 7, 300, 70000)
        val words = 1 +: channel
        val buffer = ByteBuffer.allocate(words.length * 4).order(ByteOrder.LITTLE_ENDIAN)
        words.foreach(w => buffer.putInt(w))

        val decompressedBytes =
          CompressedSegmentation32.decompress(buffer.array(), volumeSize = Array(4, 1, 1), blockSize = Vec3Int(8, 8, 8))
        val arr = new Array[Int](4)
        ByteBuffer.wrap(decompressedBytes).order(ByteOrder.LITTLE_ENDIAN).asIntBuffer().get(arr)
        assert(arr.sameElements(Array(100000, 7, 300, 70000)))
      }
    }
  }
}
