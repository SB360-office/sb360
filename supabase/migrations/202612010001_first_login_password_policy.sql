-- SB 360 first-login password policy
-- Employee profile rows default to requiring a password change.
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS must_change_password boolean NOT NULL DEFAULT true;

-- The existing admin account should not be forced through the employee first-login flow.
UPDATE public.profiles
SET must_change_password = false
WHERE role = 'admin';

-- No client-side UPDATE policy is added: the Edge Function uses the service role
-- only after validating the caller's Supabase access token, and updates that user's own row.
