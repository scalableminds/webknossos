START TRANSACTION;

do $$ begin if (select schemaVersion from webknossos.releaseInformation) <> 199 then raise exception 'Previous schema version mismatch'; end if; end; $$ language plpgsql;

-- Per (annotation, tracingId, domain), the largest id handed out to a client so far, in blocks of reserved ids.
-- It only goes down when the unused ids of the most recent block are given back, so ids that were used or are still held by a client are never handed out again.
CREATE TABLE webknossos.annotation_id_counters(
  _annotation TEXT NOT NULL CONSTRAINT _annotation_objectId CHECK (_annotation ~ '^[0-9a-f]{24}$'),
  tracingId TEXT NOT NULL, -- empty string for annotation-scoped ids (domain Bookmark)
  domain webknossos.ANNOTATION_ID_DOMAIN NOT NULL,
  largestReservedId BIGINT NOT NULL,
  lastReservationId TEXT, -- random id of the most recent reservation, needed to give back its unused ids
  PRIMARY KEY (_annotation, tracingId, domain)
);

ALTER TABLE webknossos.annotation_id_counters
  ADD CONSTRAINT annotation_ref FOREIGN KEY(_annotation) REFERENCES webknossos.annotations(_id) ON DELETE CASCADE DEFERRABLE;

INSERT INTO webknossos.annotation_id_counters(_annotation, tracingId, domain, largestReservedId)
  SELECT _annotation, tracingId, domain, MAX(id)
  FROM webknossos.annotation_reserved_ids
  GROUP BY _annotation, tracingId, domain;

DROP TABLE webknossos.annotation_reserved_ids;

UPDATE webknossos.releaseInformation SET schemaVersion = 200;

COMMIT TRANSACTION;
