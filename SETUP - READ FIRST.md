# Inventra — setup (multi-business version)

Inventra is now one system that many businesses can use: agrovets, chemists, supermarkets, general shops, kiosks and hardware stores.
Each business sees only its own data, can have several branches, and is approved by you, the super admin (developer).

## 1. Database (Supabase → SQL Editor), in this order
| Step | File | Notes |
|---|---|---|
| 1 | `supabase/01_setup.sql` | Skip if you already ran it successfully. |
| 2 | `supabase/02_make_super_admin.sql` | First create the developer's account in **Authentication → Users → Add user** (tick *Auto Confirm*). Skip if already done. |
| 3 | `supabase/03_import_old_data.sql` | Copies the old single-shop data. Skip if already done, or if you have no old data. |
| 4 | **`supabase/04_multi_business.sql`** | The upgrade. Your existing shop becomes business #1, "ADONAI AGROVET", with a **Main Branch**. Its stock, sales and staff move with it, and its admins become **owners**. Safe to re-run. |

| 5 | `supabase/05_mpesa.sql` | M-Pesa basics. Skip if already run. |
| 6 | **`supabase/06_mpesa_branches.sql`** | M-Pesa per branch, payments sent straight to the Till/Paybill, and faster page loads. Existing M-Pesa settings move across automatically. Safe to re-run. |

After step 4, files 01 and 03 refuse to run again. That's deliberate: running them again would undo the upgrade.

## 2. Supabase Auth settings
- **URL Configuration**: set the Site URL and Redirect URLs to the address of Inventra (e.g. `http://localhost/Inventra/index.html`, or your hosted address).
- **Email provider**: keep **Allow new users to sign up** ON. New businesses register themselves, and managers create staff accounts this way.
  - **Confirm email** ON: people must click the email link before their first login.
  - **Confirm email** OFF: they can log in straight away.

## 3. How businesses join
1. The owner opens **register.html** ("Register your business" on the login page) and fills in the account and business details.
2. The business shows as **pending** on your **Platform** page. Click **Approve**.
3. The owner logs in and works through these pages:
   - **Settings**: receipt details, KRA PIN, VAT registration, branches.
   - **Users**: managers and cashiers. Each cashier is assigned to one branch.
   - **Stock**: add products and their packs, then **Receive** the opening stock.

From the Platform page you can also **suspend** a business, or **Open (support)** it to work inside it and help its staff. A purple bar shows you're in support mode, and every action you take there is logged.

## 4. What each kind of business gets
| Need | How Inventra handles it |
|---|---|
| Chemist | Batches with expiry dates, oldest-expiry-first selling, expired stock can't be sold, **Write off** expired batches, prescription-only (Rx) products need a prescription number, batch numbers printed on receipts |
| Supermarket / minimart | Barcode scanning at the till (scanner + Enter), several barcodes per product (piece, pack, carton), VAT per product (standard / zero-rated / exempt), compact till screen |
| Agrovet | Bags, kg and loose quantities (0.5 kg), wholesale prices, expiry tracking for drugs and feeds |
| Small shop / kiosk | Simple pieces, cash or M-Pesa, debts book |
| Several branches | Separate stock per branch, **Transfer** between branches, reports per branch or for all branches, cashiers limited to their own branch |

### Packs and pieces
Each product's stock is counted in one **base unit**, such as tablet, piece or kg. You then add packs, for example:
- **Strip** = 10 tablets
- **Box** = 100 tablets
- **Crate** = 24 bottles
- **Bag** = 50 kg

Each pack has its own retail price, wholesale price and barcode. Stock goes in through **Receive** in any pack, and you can sell in any pack. The stock page shows quantities both ways, e.g. "235 tablet = 2 Box + 3 Strip + 5 tablet".

### Correct costs and profit
Every delivery is a batch with its own buying price, so profit uses the **real cost of the batch sold**, not an estimate.

### VAT
Turn on *Registered for VAT* in Settings. Prices are VAT-inclusive. Receipts and reports show the VAT included.

## 5. Roles
| | Super Admin (you) | Owner | Manager | Cashier |
|---|---|---|---|---|
| Approve / suspend businesses, support access | ✅ | | | |
| Business settings, branches, VAT | ✅ (support) | ✅ | view only | |
| Create managers | ✅ (support) | ✅ | | |
| Create cashiers, products, prices, receive/adjust/transfer/write-off stock, void sales, see profit | ✅ (support) | ✅ | ✅ | |
| Sell, take debt payments, view stock and sales | ✅ (support) | ✅ (any branch) | ✅ (any branch) | ✅ (own branch) |
| Activity log | all businesses | own business | | |

## 6. M-Pesa: one Paybill/Till for the whole business, or one per branch

### a) Deploy the Edge Function `payhook` once (for all businesses)
The code is in `supabase/functions/payhook/index.ts`.

It's called "payhook" and not "mpesa" because Safaricom refuses callback addresses that contain words like M-PESA, Safaricom, exec, cmd, SQL or query.

Deploy it with **either** option:
- **Dashboard:**
  1. Supabase → **Edge Functions → Deploy a new function → Via Editor**.
  2. Name it exactly `payhook`, paste the whole of `index.ts`, and click **Deploy**.
  3. In the function's **Settings**, turn **OFF** "Enforce JWT verification". Safaricom's messages arrive without a Supabase login; the function checks logins itself for everything else.
- **CLI:** `supabase functions deploy payhook --no-verify-jwt --project-ref quhorqxtzhpuxeujgxfw`

If you deployed a function called `mpesa` earlier, delete it, and the old `stkpush` too. Neither is used any more.

### b) The owner adds the account(s) in Settings → M-Pesa
1. Click **Add M-Pesa account** and choose who uses it:
   - **All branches**: one Paybill/Till for the whole business.
   - **A particular branch**: that branch gets its own Paybill/Till. Any branch without its own account uses the "All branches" one.
2. Fill in the details from the **Daraja portal** (developer.safaricom.co.ke):
   - Paybill number, or for a Till the Store (head-office) number plus the Till number.
   - Consumer key, consumer secret and passkey.
3. Choose Sandbox to test or Production for real money, and **Save**.
4. Click **Test** to check the credentials with Safaricom.
5. Click **Turn on direct payments** (needed once per account). This tells Safaricom to report every payment made to that Paybill/Till, including ones the customer makes from their own phone without a prompt.
   - In **production**, Safaricom keeps the first registration. If a number was registered to another system before, remove the old links in the Daraja portal (**Self Services → URL Management**) first, then click the button again.

The secret and passkey are never shown again or sent to anyone's browser. Leave those boxes blank when editing to keep the saved values.

### c) At the till
- **Customer pays the Till/Paybill from their own phone:**
  - Within about 5 seconds a pop-up appears on the Sell page with the **customer's name, the amount and the M-Pesa code**, and a short beep.
  - Click **Use for this sale**: the payment method, code and amount fill in by themselves. The customer doesn't need to show their SMS.
  - Payments not yet used on a sale are also listed under **"Received, not yet used on a sale"**.
- **Prompt:** type the customer's number and click **Send M-Pesa Prompt**. The code fills in when they enter their PIN.
- The Sell page shows **"Customer pays to: Till …"** for the branch, so the cashier gives the right number.

### d) Protection
- The same M-Pesa code can't be used twice.
- A payment can't be used for more than was actually paid.
- Fake notices are ignored, because each account's address carries its own secret.
- Reports show how many payments came from Safaricom and how many were typed by hand.
- Tick **"Only accept M-Pesa payments received from Safaricom"** to refuse hand-typed codes completely. This is safe once direct payments are on, because Till payments then arrive by themselves.
- A voided sale frees its M-Pesa payment to be used again.

## 7. Speed
- Pages now open straight away using details saved on the device. The details are checked with the server in the background, and the server still checks every action.
- Stock lists show the saved copy at once and update a moment later.
- The app's files are kept on the device and refreshed in the background.
- **When you put a new version of Inventra on the server,** change `CACHE_NAME` in `sw.js` (e.g. `inventra-v6` → `inventra-v7`). Each device picks up the new files once and uses them from the next page opened.

## Notes
- **Offline:** sales made without internet are kept on the device and sent automatically when the connection returns.
- **Backups:** the original files are in `_backup_original`. Move that folder out of `htdocs`.
