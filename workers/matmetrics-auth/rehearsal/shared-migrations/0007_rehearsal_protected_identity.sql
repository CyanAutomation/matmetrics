-- Rehearsal only. The Data Worker owns migrations; do not apply the duplicate
-- legacy schema migrations to the shared app database a second time.
CREATE TABLE rehearsal_protected_identity (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE
) STRICT;

-- Only the isolated operator may change the application route during rehearsal.
CREATE TABLE rehearsal_route_control (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  mode TEXT NOT NULL CHECK (mode IN ('pilot', 'rollback'))
) STRICT;
INSERT INTO rehearsal_route_control (id, mode) VALUES (1, 'pilot');

CREATE TRIGGER rehearsal_protect_user_insert BEFORE INSERT ON user
WHEN EXISTS (SELECT 1 FROM rehearsal_protected_identity
  WHERE id = NEW.id OR email = trim(NEW.email) COLLATE NOCASE)
BEGIN SELECT RAISE(ABORT, 'REHEARSAL_IDENTITY_PROTECTED'); END;
CREATE TRIGGER rehearsal_protect_user_update BEFORE UPDATE ON user
WHEN EXISTS (SELECT 1 FROM rehearsal_protected_identity
  WHERE id IN (OLD.id, NEW.id) OR email = trim(NEW.email) COLLATE NOCASE)
BEGIN SELECT RAISE(ABORT, 'REHEARSAL_IDENTITY_PROTECTED'); END;
CREATE TRIGGER rehearsal_protect_user_delete BEFORE DELETE ON user
WHEN EXISTS (SELECT 1 FROM rehearsal_protected_identity WHERE id = OLD.id)
BEGIN SELECT RAISE(ABORT, 'REHEARSAL_IDENTITY_PROTECTED'); END;

CREATE TRIGGER rehearsal_protect_account_insert BEFORE INSERT ON account
WHEN EXISTS (SELECT 1 FROM rehearsal_protected_identity WHERE id = NEW.userId)
BEGIN SELECT RAISE(ABORT, 'REHEARSAL_IDENTITY_PROTECTED'); END;
CREATE TRIGGER rehearsal_protect_account_update BEFORE UPDATE ON account
WHEN EXISTS (SELECT 1 FROM rehearsal_protected_identity WHERE id IN (OLD.userId, NEW.userId))
BEGIN SELECT RAISE(ABORT, 'REHEARSAL_IDENTITY_PROTECTED'); END;
CREATE TRIGGER rehearsal_protect_account_delete BEFORE DELETE ON account
WHEN EXISTS (SELECT 1 FROM rehearsal_protected_identity WHERE id = OLD.userId)
BEGIN SELECT RAISE(ABORT, 'REHEARSAL_IDENTITY_PROTECTED'); END;

CREATE TRIGGER rehearsal_protect_session_insert BEFORE INSERT ON session
WHEN EXISTS (SELECT 1 FROM rehearsal_protected_identity WHERE id = NEW.userId)
BEGIN SELECT RAISE(ABORT, 'REHEARSAL_IDENTITY_PROTECTED'); END;
CREATE TRIGGER rehearsal_protect_session_update BEFORE UPDATE ON session
WHEN EXISTS (SELECT 1 FROM rehearsal_protected_identity WHERE id IN (OLD.userId, NEW.userId))
BEGIN SELECT RAISE(ABORT, 'REHEARSAL_IDENTITY_PROTECTED'); END;
CREATE TRIGGER rehearsal_protect_session_delete BEFORE DELETE ON session
WHEN EXISTS (SELECT 1 FROM rehearsal_protected_identity WHERE id = OLD.userId)
BEGIN SELECT RAISE(ABORT, 'REHEARSAL_IDENTITY_PROTECTED'); END;

CREATE TRIGGER rehearsal_protect_passkey_insert BEFORE INSERT ON passkey
WHEN EXISTS (SELECT 1 FROM rehearsal_protected_identity WHERE id = NEW.userId)
BEGIN SELECT RAISE(ABORT, 'REHEARSAL_IDENTITY_PROTECTED'); END;
CREATE TRIGGER rehearsal_protect_passkey_update BEFORE UPDATE ON passkey
WHEN EXISTS (SELECT 1 FROM rehearsal_protected_identity WHERE id IN (OLD.userId, NEW.userId))
BEGIN SELECT RAISE(ABORT, 'REHEARSAL_IDENTITY_PROTECTED'); END;
CREATE TRIGGER rehearsal_protect_passkey_delete BEFORE DELETE ON passkey
WHEN EXISTS (SELECT 1 FROM rehearsal_protected_identity WHERE id = OLD.userId)
BEGIN SELECT RAISE(ABORT, 'REHEARSAL_IDENTITY_PROTECTED'); END;
