START TRANSACTION;

do $$ begin if (select schemaVersion from webknossos.releaseInformation) <> 199 then raise exception 'Previous schema version mismatch'; end if; end; $$ language plpgsql;

ALTER TABLE webknossos.organization_notifiedEmailThresholds DROP COLUMN scansBelowRearmLevel;

UPDATE webknossos.releaseInformation SET schemaVersion = 198;

COMMIT TRANSACTION;
