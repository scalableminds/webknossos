package backend

import com.scalableminds.webknossos.datastore.helpers.UPath
import com.scalableminds.webknossos.datastore.storage.DataVaultService
import org.apache.commons.io.FileUtils
import org.scalatest.BeforeAndAfterAll
import org.scalatest.wordspec.AnyWordSpec

import java.nio.file.{Files, Path}

class LocalDirectoryWhitelistTestSuite extends AnyWordSpec with BeforeAndAfterAll {

  private val root: Path = Files.createTempDirectory("local-directory-whitelist-test")
  private val orgA: Path = Files.createDirectories(root.resolve("binaryData/orgA"))
  private val orgB: Path = Files.createDirectories(root.resolve("binaryData/orgB"))
  Files.createDirectories(root.resolve("binaryData/orgAB/ds"))
  Files.createDirectories(orgA.resolve("ds/color/1"))
  Files.createDirectories(orgB.resolve("ds/color/1"))
  Files.createFile(orgA.resolve("ds.zip"))
  Files.createSymbolicLink(orgA.resolve("link"), orgB)

  private val whitelist = List(orgA.toString)

  override def afterAll(): Unit = FileUtils.deleteDirectory(root.toFile)

  private def isWhitelisted(path: String): Boolean =
    DataVaultService.pathIsInLocalDirectoryWhitelist(UPath.fromStringUnsafe(path), whitelist)

  "DataVaultService.pathIsInLocalDirectoryWhitelist" should {
    "accept local paths inside a whitelisted directory" in {
      assert(isWhitelisted(s"$orgA/ds/color/1"))
      assert(isWhitelisted(s"file://$orgA/ds/color/1"))
      assert(isWhitelisted(s"$orgA/ds.zip|zip:color/1"))
    }

    "reject local paths outside the whitelist" in {
      assert(!isWhitelisted(s"$orgB/ds/color/1"))
      assert(!isWhitelisted(s"$root/binaryData/orgAB/ds"))
      assert(!isWhitelisted(s"$orgA/../orgB/ds"))
    }

    "reject symlinks inside the whitelist that point outside of it" in
      assert(!isWhitelisted(s"$orgA/link/ds/color/1"))

    "reject local paths that do not exist" in
      assert(!isWhitelisted(s"$orgA/missing"))

    "reject remote paths, which the whitelist does not cover" in
      assert(!isWhitelisted(s"s3://bucket$orgA"))
  }
}
