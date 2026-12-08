START TRANSACTION;

do $$ begin if (select schemaVersion from webknossos.releaseInformation) <> 198 then raise exception 'Previous schema version mismatch'; end if; end; $$ language plpgsql;

ALTER TABLE webknossos.organization_notifiedEmailThresholds ADD COLUMN scansBelowRearmLevel INT NOT NULL DEFAULT 0;

UPDATE webknossos.releaseInformation SET schemaVersion = 199;

COMMIT TRANSACTION;
