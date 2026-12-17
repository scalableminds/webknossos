package com.scalableminds.util.tools

import com.scalableminds.util.box.{Box, Empty, Failure, Full, ParamFailure}

import scala.concurrent.duration.*
import scala.concurrent.{Await, ExecutionContext, Future}
import scala.util.{Success, Try}

object Fox {

  extension [T](b: Box[T])
    def toFox(using ec: ExecutionContext): Fox[T] =
      new Fox(Future.successful(b))

  extension [T](t: Try[T])
    def toFox(using ec: ExecutionContext): Fox[T] = t match {
      case Success(result)       => new Fox(Future.successful(Full(result)))
      case scala.util.Failure(e) => new Fox(Future.successful(Failure(e.toString, Full(e), Empty)))
    }

  extension [T](o: Option[T])
    def toFox(using ec: ExecutionContext): Fox[T] =
      new Fox(Future.successful(Box.fromOption(o)))

  def fromBool(b: Boolean)(implicit ec: ExecutionContext): Fox[Unit] =
    if (b) Fox.successful(())
    else Fox.empty

  def fromFutureBox[T](f: Future[Box[T]])(implicit ec: ExecutionContext): Fox[T] =
    new Fox(f)

  /** Transform a Future[T] into a Fox[T] such that if the Future contains an exception, it is turned into a Fox.failure
    */
  def fromFuture[T](f: Future[T])(implicit ec: ExecutionContext): Fox[T] =
    fromFutureBox(
      for {
        fox: Fox[T] <- f.transform {
          case Success(value)        => Try(Fox.successful(value))
          case scala.util.Failure(e) => Try(Fox.failure(e.toString, Full(e)))
        }
        box: Box[T] <- fox.futureBox
      } yield box
    )

  def successful[A](e: A)(implicit ec: ExecutionContext): Fox[A] =
    new Fox(Future.successful(Full(e)))

  def empty(implicit ec: ExecutionContext): Fox[Nothing] = new Fox(Future.successful(Empty))

  def failure(message: String, ex: Box[Throwable] = Empty, chain: Box[Failure] = Empty)(implicit
      ec: ExecutionContext
  ): Fox[Nothing] =
    new Fox(Future.successful(Failure(message, ex, chain)))

  def paramFailure[T](message: String, ex: Box[Throwable] = Empty, chain: Box[Failure] = Empty, param: T)(implicit
      ec: ExecutionContext
  ): Fox[Nothing] =
    new Fox(Future.successful(ParamFailure(message, ex, chain, param)))

  /** Runs `cleanup` once `fox` completes, whether it succeeds, fails, or throws synchronously while being constructed.
    * Takes `fox` by name so that a synchronous exception is caught and does not skip `cleanup`, which a plain
    * `andThen(cleanup)` would do if `fox` itself throws before `andThen` can be attached.
    */
  def withCleanup[A](fox: => Fox[A])(cleanup: => Unit)(implicit ec: ExecutionContext): Fox[A] =
    Fox.fromFutureBox(Fox.successful(()).flatMap(_ => fox).futureBox.andThen { case _ => cleanup })

  // run serially, return individual results in list of box
  def serialSequence[A, B](seq: Seq[A])(f: A => Fox[B])(implicit ec: ExecutionContext): Future[List[Box[B]]] = {
    def runNext(remaining: List[A], results: List[Box[B]]): Future[List[Box[B]]] =
      remaining match {
        case head :: tail =>
          for {
            currentResult <- f(head).futureBox
            results <- runNext(tail, currentResult :: results)
          } yield results
        case Nil =>
          Future.successful(results.reverse)
      }
    runNext(seq.toList, Nil)
  }

  def sequence[T](l: List[Fox[T]])(implicit ec: ExecutionContext): Future[List[Box[T]]] =
    Future.sequence(l.map(_.futureBox))

  def combined[T](seq: Seq[Fox[T]])(implicit ec: ExecutionContext): Fox[List[T]] =
    new Fox(Future.sequence(seq.map(_.futureBox)).map { results =>
      Box.combined(results).map(_.toList)
    })

  // Run serially, fail on the first failure
  def serialCombined[A, B](it: Iterable[A])(f: A => Fox[B])(implicit ec: ExecutionContext): Fox[List[B]] =
    serialCombined(it.iterator)(f)

  // Run serially, fail on the first failure
  def serialCombined[A, B](it: Iterator[A])(f: A => Fox[B])(implicit ec: ExecutionContext): Fox[List[B]] = {
    def runNext(results: List[B]): Fox[List[B]] =
      if (it.hasNext) {
        for {
          currentResult <- f(it.next())
          results <- runNext(currentResult :: results)
        } yield results
      } else {
        Fox.successful(results.reverse)
      }

    runNext(Nil)
  }

  // Run serially, fail on the first failure. Pulls elements asynchronously via FoxIterator#next(); Fox.empty ends the loop.
  def serialCombined[A, B](it: FoxIterator[A])(f: A => Fox[B])(implicit ec: ExecutionContext): Fox[List[B]] = {
    def runNext(results: List[B]): Fox[List[B]] =
      for {
        itemBox <- it.next().shiftBox
        results <- itemBox match {
          case Full(item) =>
            for {
              currentResult <- f(item)
              results <- runNext(currentResult :: results)
            } yield results
          case Empty      => Fox.successful(results.reverse)
          case f: Failure => f.toFox
        }
      } yield results

    runNext(Nil)
  }

  // Run batches in parallel. Sequentially run the elements within each batch.
  def batchCombined[A, B](seq: Seq[A], parallelity: Int)(f: A => Fox[B])(implicit ec: ExecutionContext): Fox[List[B]] =
    if (parallelity <= 0)
      Fox.failure("Fox.batchCombined must be called with positive parallelity.")
    else if (seq.isEmpty)
      Fox.successful(List.empty)
    else {
      // Calculate batch size so we end up with 'parallelity' number of batches
      val batchSize = math.max(1, math.ceil(seq.size.toDouble / parallelity).toInt)

      for {
        batchResults: Seq[List[B]] <- Fox.combined(
          seq.grouped(batchSize).toSeq.map { batch =>
            Fox.serialCombined(batch)(f)
          }
        )
      } yield batchResults.toList.flatten
    }

  // Run in parallel batches if inParallel is true, otherwise serially.
  def batchCombinedIf[A, B](inParallel: Boolean, seq: Seq[A], parallelity: Int)(f: A => Fox[B])(implicit
      ec: ExecutionContext
  ): Fox[List[B]] =
    if (inParallel) batchCombined(seq, parallelity)(f)
    else serialCombined(seq)(f)

  def foldLeft[A, B](l: List[A], initial: B)(f: (B, A) => Fox[B])(implicit ec: ExecutionContext): Fox[List[B]] =
    serialCombined(l.iterator)(a => f(initial, a))

  def foldLeft[A, B](it: Iterator[A], initial: B)(f: (B, A) => Fox[B])(implicit ec: ExecutionContext): Fox[B] = {
    def runNext(collectedResult: B): Fox[B] =
      if (it.hasNext) {
        for {
          currentResult <- f(collectedResult, it.next())
          results <- runNext(currentResult)
        } yield results
      } else {
        Fox.successful(collectedResult)
      }
    runNext(initial)
  }

  // run in sequence, drop everything that isn’t full
  def sequenceOfFulls[T](seq: Seq[Fox[T]])(implicit ec: ExecutionContext): Future[List[T]] =
    Future.sequence(seq.map(_.futureBox)).map { results =>
      results.foldRight(List.empty[T]) {
        case (_: Failure, l) => l
        case (Empty, l)      => l
        case (Full(e), l)    => e :: l
      }
    }

  def filterNot[T](l: List[T])(f: T => Fox[Boolean])(implicit ec: ExecutionContext): Fox[List[T]] =
    filter(l, inverted = true)(f)

  def filter[T](l: List[T], inverted: Boolean = false)(
      f: T => Fox[Boolean]
  )(implicit ec: ExecutionContext): Fox[List[T]] =
    for {
      results <- serialCombined(l)(f)
      zipped = results.zip(l)
    } yield zipped.filter(_._1 != inverted).map(_._2)

  def find[T](l: List[T])(f: T => Fox[Boolean])(implicit ec: ExecutionContext): Fox[T] =
    l match {
      case head :: tail =>
        for {
          currentResult <- f(head)
          remainingResult <- if (currentResult) Fox.successful(head) else find(tail)(f)
        } yield remainingResult
      case Nil => Fox.empty
    }

  def runOptional[A, B](opt: Option[A])(f: A => Fox[B])(implicit ec: ExecutionContext): Fox[Option[B]] =
    opt match {
      case Some(i) =>
        for {
          result <- f(i)
        } yield Some(result)
      case None =>
        Fox.successful(None)
    }

  def runIf[B](condition: Boolean)(f: => Fox[B])(implicit ec: ExecutionContext): Fox[Option[B]] =
    if (condition) {
      for {
        result <- f
      } yield Some(result)
    } else {
      Fox.successful(None)
    }

  def runIfOptionTrue[B](condition: Option[Boolean])(f: => Fox[B])(implicit ec: ExecutionContext): Fox[Option[B]] =
    runIf(condition.getOrElse(false))(f)

  def runIfSeqNonEmpty[A, B](list: Seq[A])(f: => B)(implicit ec: ExecutionContext): Fox[Option[B]] =
    if (list.nonEmpty) {
      Fox.successful(Some(f))
    } else {
      Fox.successful(None)
    }

  def fillOption[A](opt: Option[A])(f: => Fox[A])(implicit ec: ExecutionContext): Fox[A] =
    opt match {
      case Some(a) => Fox.successful(a)
      case None    => f
    }

  def assertTrue(fox: Fox[Boolean])(implicit ec: ExecutionContext): Fox[Unit] =
    for {
      asBoolean <- fox
      _ <- Fox.fromBool(asBoolean)
    } yield ()

  def firstSuccess[T](foxes: Seq[Fox[T]])(implicit ec: ExecutionContext): Fox[T] = {
    def runNext(remainingFoxes: Seq[Fox[T]]): Fox[T] =
      remainingFoxes match {
        case head :: tail =>
          fromFutureBox {
            for {
              resultOption <- head.toFutureOption
              nextResult <- resultOption match {
                case Some(v) => Fox.successful(v).futureBox
                case _       => runNext(tail).futureBox
              }
            } yield nextResult
          }
        case Nil =>
          Fox.empty
      }
    runNext(foxes)
  }

  def assertNoFailure(boxes: Seq[Box[?]])(implicit ec: ExecutionContext): Fox[Unit] = {
    val firstFailure = boxes.find {
      case _: Failure => true
      case _          => false
    }
    firstFailure match {
      case Some(failure) => Fox.failure(s"At least one failure contained in list of ${boxes.length} boxes: $failure")
      case None          => Fox.successful(())
    }
  }

}

class Fox[+A](val futureBox: Future[Box[A]])(implicit ec: ExecutionContext) {

  /** Add error message in case of Failure and Empty (wrapping Empty in a Failure) */
  def ?~>(msg: String): Fox[A] =
    new Fox(futureBox.map(_ ?~> msg))

  /** Add error message only in case of Failure, pass through Empty */
  def ?->(msg: String): Fox[A] =
    new Fox(futureBox.map(_ ?-> msg))

  /** Overwrite error message in case of Failure and Empty (wrapping Empty in a Failure). */
  def ??~>(msg: String): Fox[A] =
    new Fox(futureBox.map(_ ??~> msg))

  /** Add http error code in case of Failure or Empty (wrapping Empty in a Failure) */
  def ~>(errorCode: Int): Fox[A] =
    new Fox(futureBox.map(_ ~> errorCode))

  def orElse[B >: A](fox: => Fox[B]): Fox[B] =
    new Fox(futureBox.flatMap {
      case Full(_) => this.futureBox
      case _       => fox.futureBox
    })

  def getOrElse[B >: A](b: => B): Future[B] =
    futureBox.map(_.toOption.getOrElse(b))

  def flatten[B](implicit ev: A <:< Fox[B]): Fox[B] =
    new Fox(futureBox.flatMap {
      case Full(t) =>
        t.futureBox
      case Empty =>
        Future.successful(Empty)
      case fail: Failure =>
        Future.successful(fail)
    })

  def map[B](f: A => B): Fox[B] =
    new Fox(futureBox.map(_.map(f)))

  def flatMap[B](f: A => Fox[B]): Fox[B] =
    new Fox(futureBox.flatMap {
      case Full(t) =>
        f(t).futureBox
      case Empty =>
        Future.successful(Empty)
      case fail: Failure =>
        Future.successful(fail)
    })

  def filter(f: A => Boolean): Fox[A] =
    new Fox(futureBox.map(_.filter(f)))

  def foreach(f: A => ?): Unit =
    futureBox.map(_.map(f))

  def onComplete(f: Box[A] => Unit): Unit =
    futureBox.onComplete { (t: Try[Box[A]]) =>
      t match {
        case Success(resultBox)    => f(resultBox)
        case scala.util.Failure(e) => f(Failure(e.toString, Full(e), Empty))
      }
    }

  /*
   * Returns new Fox[Box[A]] that is always successful, such that the original’s box is shifted “inwards”.
   * Use to access the box.
   */
  def shiftBox: Fox[Box[A]] = Fox.fromFuture(futureBox)

  /*
   * Returns a Fox[Unit] that is always successful. If this Fox fails or is empty, onFailure receives a description
   * of it, e.g. to log it. Use for side tasks whose failure must not fail the surrounding operation.
   */
  def logFailureAndRecover(onFailure: String => Unit): Fox[Unit] =
    shiftBox.map {
      case Full(_)    => ()
      case f: Failure => onFailure(f.toString)
      case Empty      => onFailure("Empty")
    }

  def toFutureOption: Future[Option[A]] =
    futureBox.map(box => box.toOption)

  def toFutureOrThrowException(justification: String): Future[A] =
    for {
      box: Box[A] <- this.futureBox
    } yield box.get(justification)

  def toFutureWithEmptyToFailure: Future[A] =
    (for {
      box: Box[A] <- this.futureBox
    } yield box match {
      case Full(a)            => Future.successful(a)
      case Failure(msg, _, _) => Future.failed(new Exception(msg))
      case Empty              => Future.failed(new Exception("Empty"))
    }).flatMap(identity)

  /** Awaits the future and opens the box.
    */
  @deprecated(message = "Do not use this in production code", since = "forever")
  def get(justification: String, awaitTimeout: FiniteDuration = 10 seconds): A = {
    val box = await(justification, awaitTimeout)
    box.get(justification)
  }

  /** Awaits the future and returns the box.
    */
  @deprecated(message = "Do not use this in production code", since = "forever")
  def await(justification: String, awaitTimeout: FiniteDuration = 10 seconds): Box[A] =
    Await.result(futureBox, awaitTimeout)

  /** If the box is Empty this will create a Full. If The box is Full it will get emptied. Failures are passed through.
    */
  def reverse: Fox[Unit] =
    new Fox(futureBox.map {
      case Full(_)    => Empty
      case Empty      => Full(())
      case f: Failure => f
    })

  def fillEmpty[B >: A](fillValue: B) =
    new Fox(futureBox.map {
      case Full(value) => Full(value)
      case Empty       => Full(fillValue)
      case f: Failure  => f
    })

}
