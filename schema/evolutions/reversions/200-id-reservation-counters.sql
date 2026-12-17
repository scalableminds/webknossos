START TRANSACTION;

do $$ begin if (select schemaVersion from webknossos.releaseInformation) <> 200 then raise exception 'Previous schema version mismatch'; end if; end; $$ language plpgsql;

-- Reserved ids can't be restored from the counters, so the old table starts empty.
CREATE TABLE webknossos.annotation_reserved_ids(
  _annotation TEXT NOT NULL CONSTRAINT _annotation_objectId CHECK (_annotation ~ '^[0-9a-f]{24}$'),
  tracingId TEXT NOT NULL, -- empty string for annotation-scoped ids (domain Bookmark)
  domain webknossos.ANNOTATION_ID_DOMAIN NOT NULL,
  _user TEXT NOT NULL CONSTRAINT _user_objectId CHECK (_user ~ '^[0-9a-f]{24}$'),
  id BIGINT NOT NULL,
  PRIMARY KEY (_annotation, tracingId, domain, id)
);

ALTER TABLE webknossos.annotation_reserved_ids
  ADD CONSTRAINT annotation_ref FOREIGN KEY(_annotation) REFERENCES webknossos.annotations(_id) ON DELETE CASCADE DEFERRABLE,
  ADD CONSTRAINT user_ref FOREIGN KEY(_user) REFERENCES webknossos.users(_id) ON DELETE CASCADE DEFERRABLE;

DROP TABLE webknossos.annotation_id_counters;

UPDATE webknossos.releaseInformation SET schemaVersion = 199;

COMMIT TRANSACTION;
