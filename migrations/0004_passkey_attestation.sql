-- AlumniGrad — passkey attestation provenance (migration 0004)
--
-- Targets: MySQL 8.0.16+/MariaDB 10.5+, PostgreSQL 13+, SQLite 3.35+ (PRAGMA foreign_keys = ON).
-- Portability rules (same as 0001/0002/0003): primary keys are application-generated
-- UUIDv7 strings (CHAR(36)); enumerations are VARCHAR + CHECK; booleans are
-- SMALLINT 0/1 + CHECK; no AUTO_INCREMENT / SERIAL / ENUM.
--
-- WebAuthn attestation is now verified at registration (see
-- `src/server/auth/passkey.ts` `verifyAttestation`): the attestation format and
-- the authenticator AAGUID are stored on the credential for audit, so an
-- administrator can see which authenticator model and attestation path a
-- passkey came from. Both columns are nullable: credentials registered before
-- this migration have no attestation provenance (their attestation statement
-- was never verified), and `fmt: "none"` registrations carry an AAGUID but no
-- certificate chain.
ALTER TABLE passkeys ADD COLUMN aaguid CHAR(36);
ALTER TABLE passkeys ADD COLUMN attestation_fmt VARCHAR(32);
