-- Legacy private-deployment data fix. Intentionally a no-op in generic
-- installations: fresh installs never contain that invite row.
UPDATE business_membership_invites SET email = email WHERE false;
