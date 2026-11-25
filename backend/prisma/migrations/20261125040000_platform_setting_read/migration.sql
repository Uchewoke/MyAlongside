-- Settings (feature flags, config overrides, job leases) contain no personal
-- data. Allowing SELECT in every RLS context lets code that is already inside a
-- user-context transaction read settings through that same transaction instead
-- of opening a second one (which needs a second pool connection and can time
-- out under load). Writes remain ADMIN/SYSTEM only (privileged_all).
CREATE POLICY public_read ON "PlatformSetting" FOR SELECT USING (true);
