START TRANSACTION;

do $$ begin if (select schemaVersion from webknossos.releaseInformation) <> 198 then raise exception 'Previous schema version mismatch'; end if; end; $$ language plpgsql;

-- Users who picked the Christmas theme fall back to the dark theme it is based on.
UPDATE webknossos.multiUsers SET selectedTheme = 'dark' WHERE selectedTheme = 'christmas';

-- Recreate the enum type without the new value by temporarily casting to text.
-- The views that select the column have to be dropped while its type changes.
DROP VIEW webknossos.userInfos;
DROP VIEW webknossos.multiUsers_;
ALTER TABLE webknossos.multiUsers ALTER COLUMN selectedTheme DROP DEFAULT;
ALTER TABLE webknossos.multiUsers ALTER COLUMN selectedTheme TYPE VARCHAR(255);
DROP TYPE webknossos.THEME;
CREATE TYPE webknossos.THEME AS ENUM ('light', 'dark', 'auto');
ALTER TABLE webknossos.multiUsers ALTER COLUMN selectedTheme TYPE webknossos.THEME USING selectedTheme::webknossos.THEME;
ALTER TABLE webknossos.multiUsers ALTER COLUMN selectedTheme SET DEFAULT 'auto';

CREATE VIEW webknossos.multiUsers_ AS SELECT * FROM webknossos.multiUsers WHERE NOT isDeleted;
CREATE VIEW webknossos.userInfos AS
SELECT
u._id AS _user, m.email, m.firstName, m.lastName, o.name AS organization_name,
u.isDeactivated, u.isDatasetManager, u.isAdmin, m.isSuperUser,
u._organization, o._id AS organization_id, u.created AS user_created,
m.created AS multiuser_created, u._multiUser, m._lastLoggedInIdentity, u.lastActivity, m.isEmailVerified
FROM webknossos.users_ u
JOIN webknossos.organizations_ o ON u._organization = o._id
JOIN webknossos.multiUsers_ m on u._multiUser = m._id;

UPDATE webknossos.releaseInformation SET schemaVersion = 197;

COMMIT TRANSACTION;
