# Inventra — secure version: setup steps

Do these steps **in order**. Until step 2 is done, the new pages can't log anyone in.

## 1. Run the database setup (Supabase → SQL Editor)
1. Open your Supabase project → **SQL Editor** → New query.
2. Paste all of `supabase/01_setup.sql` → **Run**.
   - Your old `products`, `sales` and `users` tables are **renamed** to `legacy_products`, `legacy_sales` and `legacy_users`. Nothing is deleted.
   - The plain-text password column is removed from `legacy_users`.
3. Paste `supabase/03_import_old_data.sql` → **Run**. This copies the old products and receipts into the new tables.

## 2. Create the super admin (the developer)
1. Supabase → **Authentication → Users → Add user → Create new user**.
   Use the developer's email (`moduledevsphere@gmail.com` unless you change it) and a **new, strong password**. Tick **Auto Confirm User**.
2. Open `supabase/02_make_super_admin.sql`. Check the email in it, then run it in SQL Editor.
   It should show one row with `super_admin`.
3. Log in to Inventra with that account. Open **Users**, create the shop owner as **Admin**, then create the cashiers as **User**.

The old logins (`123456`, `user123`) **no longer work**. Everyone gets a new account in step 2.3.

## 3. Supabase Auth settings
- **Authentication → URL Configuration**: set *Site URL* to the address you open Inventra from (e.g. `http://localhost/Inventra/index.html`) and add it to *Redirect URLs*. Password-reset emails link back to this address.
- **Authentication → Providers → Email**:
  - Leave **Allow new users to sign up** ON. The Users page uses it to create accounts. Anyone who signs up on their own is **inactive** and has no access until an admin activates them.
  - **Confirm email** ON: new staff must click the email link before their first login. OFF: they can log in straight away.

## 4. Stock take
The old system never reduced stock in the database when items were sold, so the imported quantities are too high.
Count the shelves. On the **Stock** page, click **Adjust** on each product and enter the counted quantity with the reason "Opening stock take".

## Who can do what
| | Super Admin (developer) | Admin (owner) | User (cashier) |
|---|---|---|---|
| Sell, view stock, receive debt payments | ✅ | ✅ | ✅ |
| See buying prices & profit | ✅ | ✅ | ❌ |
| Add/edit products, receive stock, stock take | ✅ | ✅ | ❌ |
| Void a sale (returns stock) | ✅ | ✅ | ❌ |
| Create / deactivate cashiers | ✅ | ✅ | ❌ |
| Create / change admins | ✅ | ❌ | ❌ |
| Activity log | ✅ | ❌ | ❌ |
| Be changed or deactivated from the app | never (SQL only) | by super admin | by admin |

## Notes
- M-Pesa: after the customer pays, type the **M-Pesa transaction code** from the SMS. A sale paid by M-Pesa can't be saved without it. Automatic confirmation would need the Daraja callback in your `stkpush` Edge Function.
- No internet: sales are kept on the device and sent automatically when the connection returns. The server ignores a sale it already has. Reports and debts need internet.
- The original files are in the `_backup_original` folder. They still contain the old default passwords, so move that folder out of `htdocs` once you're happy.
