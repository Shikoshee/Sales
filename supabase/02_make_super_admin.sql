-- =====================================================================
--  INVENTRA — make the developer's account the SUPER ADMIN
--
--  1. Supabase → Authentication → Users → "Add user" → "Create new user".
--     Enter the developer's email and a strong password, and tick
--     "Auto Confirm User".
--  2. Change the email below if it is not the developer's, then run this
--     in SQL Editor.
--
--  The super_admin role can only be given here, with SQL. Nobody can
--  grant it, remove it, or deactivate this account from inside the app.
-- =====================================================================

update public.staff_profiles
   set role = 'super_admin', active = true, full_name = coalesce(full_name, 'System Developer'), updated_at = now()
 where email = lower('moduledevsphere@gmail.com');

-- Should show one row with role = super_admin and active = true.
select id, email, role, active from public.staff_profiles where role = 'super_admin';

-- ---------------------------------------------------------------------
-- Optional: the shop owner's admin account. Create it in Authentication
-- first (step 1 above), put the email here, then run.  The super admin
-- can also do this later from the Users page in the app.
-- ---------------------------------------------------------------------
-- update public.staff_profiles set role = 'admin', active = true, updated_at = now()
--  where email = lower('owner@example.com');
