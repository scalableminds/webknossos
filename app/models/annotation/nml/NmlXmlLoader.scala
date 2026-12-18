package models.annotation.nml

import com.scalableminds.util.box.{Box, EmptyBox, Full}
import com.scalableminds.webknossos.datastore.SkeletonTracing.{Edge, Node}
import org.xml.sax.Attributes

import java.io.InputStream
import javax.xml.parsers.SAXParserFactory
import scala.collection.mutable
import scala.xml.parsing.NoBindingFactoryAdapter
import scala.xml.{Elem, Source, Utility}

/** The nodes and edges of one <thing>, parsed while the NML is streamed. */
private[nml] class StreamedTreeElements(parseNode: Attributes => Box[Node], parseEdge: Attributes => Box[Edge]) {
  val nodes = new StreamedElements[Node](parseNode)
  val edges = new StreamedElements[Edge](parseEdge)
}

/** Collects the results of parsing a list of elements without keeping their XML. */
private[nml] class StreamedElements[T](parse: Attributes => Box[T]) {
  private val parsed = Vector.newBuilder[T]
  private var firstNonFull: Option[EmptyBox] = None
  private var exception: Option[Exception] = None

  def add(attributes: Attributes): Unit =
    // Box.combined maps all elements before it looks at the results, so an exception aborts the parsing even after a
    // failed element. Elements after an exception do not change the outcome.
    if (exception.isEmpty) {
      try
        parse(attributes) match {
          case Full(element)     => if (firstNonFull.isEmpty) parsed += element
          case nonFull: EmptyBox =>
            if (firstNonFull.isEmpty) {
              firstNonFull = Some(nonFull)
              parsed.clear() // Not needed anymore, the result is this failure.
            }
        }
      catch {
        case e: Exception =>
          exception = Some(e)
          parsed.clear()
      }
    }

  /** The same result as Box.combined(elements)(parse) on the XML elements, including a thrown exception. Exceptions are
    * thrown only here, so that they surface at the same point of NmlParser's validation as before.
    */
  def combined: Box[Seq[T]] =
    exception match {
      case Some(e) => throw e
      case None    => firstNonFull.getOrElse(Full(parsed.result()))
    }
}

/** Loads an NML like scala.xml.XML.load, except for the <node> and <edge> elements of each tree (<thing>), which are
  * nearly all of a large NML. Those are parsed directly into protos while streaming, instead of being kept as XML.
  *
  * The returned document contains the <thing> elements without their <nodes> and <edges> children. The streamed
  * contents are returned in the same order as the <thing> children of the document element.
  */
private[nml] object NmlXmlLoader {

  private val treeLabel = "thing"
  private val nodesLabel = "nodes"
  private val nodeLabel = "node"
  private val edgesLabel = "edges"
  private val edgeLabel = "edge"

  def load(
      inputStream: InputStream,
      parseNode: Attributes => Box[Node],
      parseEdge: Attributes => Box[Edge]
  ): (Elem, Seq[StreamedTreeElements]) = {
    val adapter = new TreeStreamingAdapter(parseNode, parseEdge)
    // A new parser per NML: scala-xml's XML.load reuses one parser per thread, which keeps the first document it
    // built alive for as long as the thread lives. The factory holds no documents, and is not thread-safe.
    val parser = saxParserFactory.get().newSAXParser()
    val document = adapter.loadDocument(Source.fromInputStream(inputStream), parser.getXMLReader)
    (document.docElem.asInstanceOf[Elem], adapter.streamedTrees.toSeq)
  }

  private val saxParserFactory: ThreadLocal[SAXParserFactory] = ThreadLocal.withInitial(() => newSaxParserFactory())

  // The same secure settings as scala-xml's XMLLoader: no DTDs, no external entities, no XInclude.
  private def newSaxParserFactory(): SAXParserFactory = {
    val factory = SAXParserFactory.newInstance()
    factory.setFeature("http://javax.xml.XMLConstants/feature/secure-processing", true)
    factory.setFeature("http://apache.org/xml/features/nonvalidating/load-external-dtd", false)
    factory.setFeature("http://apache.org/xml/features/disallow-doctype-decl", true)
    factory.setFeature("http://xml.org/sax/features/external-parameter-entities", false)
    factory.setFeature("http://xml.org/sax/features/external-general-entities", false)
    factory.setFeature("http://xml.org/sax/features/resolve-dtd-uris", false)
    factory.setXIncludeAware(false)
    factory.setNamespaceAware(false)
    factory
  }

  /** Builds the same tree as XML.load, but hands each <node> and <edge> of a <thing> (thing > nodes > node, thing >
    * edges > edge, the elements NmlParser reads as tree content) to the parse functions instead of building XML for it.
    * The <nodes> and <edges> elements of a <thing> are left out of the tree, with everything below them.
    */
  private class TreeStreamingAdapter(parseNode: Attributes => Box[Node], parseEdge: Attributes => Box[Edge])
      extends NoBindingFactoryAdapter {

    val streamedTrees: mutable.ArrayBuffer[StreamedTreeElements] = mutable.ArrayBuffer()

    // Depth of the current element, the document element has depth 1.
    private var depth = 0
    // Set while inside a <thing> child of the document element.
    private var currentTree: Option[StreamedTreeElements] = None
    // Set while inside a <nodes> or <edges> element of the current tree.
    private var streamedList: Option[(StreamedElements[?], String)] = None

    // Like scala-xml, ignore namespace prefixes when matching element names.
    private def label(qname: String): String = Utility.splitName(qname)._2

    override def startElement(uri: String, localName: String, qname: String, attributes: Attributes): Unit = {
      depth += 1
      streamedList match {
        case Some((elements, elementLabel)) =>
          // Only direct children of the list count, as with NmlParser's former `tree \ "nodes" \ "node"`.
          if (depth == 4 && label(qname) == elementLabel) elements.add(attributes)
        case None =>
          (currentTree, depth, label(qname)) match {
            case (Some(tree), 3, `nodesLabel`) =>
              captureText() // Keeps the text before and after the list apart, as XML.load would.
              streamedList = Some((tree.nodes, nodeLabel))
            case (Some(tree), 3, `edgesLabel`) =>
              captureText()
              streamedList = Some((tree.edges, edgeLabel))
            case (_, 2, `treeLabel`) =>
              val tree = new StreamedTreeElements(parseNode, parseEdge)
              streamedTrees += tree
              currentTree = Some(tree)
              super.startElement(uri, localName, qname, attributes)
            case _ => super.startElement(uri, localName, qname, attributes)
          }
      }
    }

    override def endElement(uri: String, localName: String, qname: String): Unit = {
      if (streamedList.isDefined) {
        if (depth == 3) streamedList = None
      } else {
        super.endElement(uri, localName, qname)
        if (depth == 2) currentTree = None
      }
      depth -= 1
    }

    // Text, comments and processing instructions below a streamed list are dropped, NmlParser does not read them.
    override def characters(ch: Array[Char], offset: Int, length: Int): Unit =
      if (streamedList.isEmpty) super.characters(ch, offset, length)

    override def comment(ch: Array[Char], start: Int, length: Int): Unit =
      if (streamedList.isEmpty) super.comment(ch, start, length)

    override def processingInstruction(target: String, data: String): Unit =
      if (streamedList.isEmpty) super.processingInstruction(target, data)

    override def startCDATA(): Unit =
      if (streamedList.isEmpty) super.startCDATA()

    override def endCDATA(): Unit =
      if (streamedList.isEmpty) super.endCDATA()
  }
}
