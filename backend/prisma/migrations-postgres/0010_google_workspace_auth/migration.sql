-- 0010: Google Workspace sign-in for students and staff (forward-only; existing rows unchanged).

-- Students created through Google are recorded as such.
ALTER TABLE student_profiles DROP CONSTRAINT IF EXISTS student_profiles_identity_source_check;
ALTER TABLE student_profiles ADD CONSTRAINT student_profiles_identity_source_check CHECK (identity_source IN ('provisioned','entra_oidc','mailbox_verification','google_workspace'));

-- Linking a Google identity to an EXISTING account is never automatic: the server stores the identity
-- it verified from Google's ID token next to a single-use token emailed to the account's address.
-- The identity is never taken from a request.
ALTER TABLE email_verifications DROP CONSTRAINT IF EXISTS email_verifications_purpose_check;
ALTER TABLE email_verifications ADD CONSTRAINT email_verifications_purpose_check CHECK (purpose IN ('student_registration','google_link'));
ALTER TABLE email_verifications ADD COLUMN link_issuer text;
ALTER TABLE email_verifications ADD COLUMN link_subject text;
ALTER TABLE email_verifications ADD CONSTRAINT email_verifications_google_link_identity CHECK (purpose <> 'google_link' OR (link_issuer IS NOT NULL AND link_subject IS NOT NULL));
