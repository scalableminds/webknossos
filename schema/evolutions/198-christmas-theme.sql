START TRANSACTION;

do $$ begin if (select schemaVersion from webknossos.releaseInformation) <> 197 then raise exception 'Previous schema version mismatch'; end if; end; $$ language plpgsql;

ALTER TYPE webknossos.THEME ADD VALUE IF NOT EXISTS 'christmas';

UPDATE webknossos.releaseInformation SET schemaVersion = 198;

COMMIT TRANSACTION;
