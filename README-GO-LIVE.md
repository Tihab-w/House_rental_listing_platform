# Go-live guide — House Rental Platform

What this pack does, in one line: **removes everything that was only safe for a demo, makes payments
manual (you verify each one), and lets the site run online with real data that survives restarts.**

## 1. What changed (and why)

| Problem found in the demo version | Fix |
|---|---|
| Card / PayPal were marked "paid" instantly with a fake reference (anyone could get a free booking/listing) | **Every payment is pending until the admin verifies it** (CBE / Telebirr + transaction reference) |
| Checkout and Add Property asked for a card number + CVC | Removed completely |
| Demo users with public passwords (`admin@demo.com / admin123`) | No demo data. Admin is created from environment variables. Production refuses to start if demo users exist |
| Upload URLs hard-coded to `http://localhost:5000`; anyone could upload anything | Relative `/uploads/...` URLs; only logged-in owners; only JPG/PNG/WEBP; 5 MB each |
| Database + photos next to the code (lost on most hosts) | One folder `DATA_DIR` for database, photos, backups |
| Same payment reference could be reused | A reference works once (database rule) |
| Public property API showed owners' emails and unpublished listings | Fixed |
| No protection from password guessing | Rate limits + secure headers |
| Unpaid bookings could block dates forever | Unpaid bookings older than 2 days release the dates |
| Owner could press "Accept" without the fee being verified | Blocked |
| Deleting a listing with bookings crashed | It is hidden instead |

**Money model I assumed (tell me if you want it different):** the customer pays **only the 5 % service fee** to your
CBE/Telebirr; the **rent is paid directly to the owner**. Owners pay a one-time **100 ETB listing fee**
to you before a listing goes live.

## 2. Put the files in your project

Copy this pack over your project folder, keeping the same paths (replace when asked):

```
package.json                      (new, in the project ROOT next to backend/ and frontend/)
.gitignore                        (replace — now also protects real data)
backend/config.js                 (new)
backend/db.js  server.js          (replace)
backend/routes/payments.js admin.js properties.js bookings.js   (replace)
backend/scripts/*                 (new)
backend/.env.example              (new)
frontend/src/api.js socket.js     (replace)
frontend/src/components/ManualPayment.jsx   (new)
frontend/src/pages/Checkout.jsx AddProperty.jsx AdminDashboard.jsx OwnerBookings.jsx OwnerProperties.jsx  (replace)
```

Install two new backend packages:

```
cd backend
npm install helmet express-rate-limit
```

Edit `frontend/vite.config.js` — add the `server` block so `npm run dev` still reaches the backend:

```js
export default defineConfig({
  plugins: [ /* keep what you already have */ ],
  server: {
    proxy: {
      '/api': 'http://localhost:5000',
      '/uploads': 'http://localhost:5000',
      '/socket.io': { target: 'http://localhost:5000', ws: true }
    }
  }
})
```

## 3. Test on your computer first

1. Copy `backend/.env.example` to `backend/.env` and fill it (use your real CBE account — you will test with it).
2. Start fresh. The old `backend/rental.db` has the demo users; the new version uses `backend/data/` so you start clean.
3. `cd backend && node server.js` (you should see "Admin account created"), then in another terminal `cd frontend && npm run dev`.
4. Log in as the admin email you chose.
5. Register a test **owner** and a test **customer** (two browsers or one normal + one private window).
6. Owner: Add property → My Listings → **Pay listing fee**. Send 100 ETB for real (or use a made-up reference just to test), submit the reference.
7. Admin: Service Fees → Verify. The listing becomes live. Customer books it → pays fee → admin verifies → booking confirmed.

## 4. Put it online

**Important:** the database is a file, so the host needs a **persistent disk/volume**. Free tiers lose it
(Render's free web service wipes local files on every restart/redeploy). Cheapest working options:

* **Railway — Hobby plan, about $5/month**, with a Volume (Hobby volumes are 5 GB).
* **Render — a paid web service with a Persistent Disk** (about $7/month plus disk).

Both need an international payment card. Prices change — check the host's pricing page.

Steps (same idea on both):

1. Push the project to GitHub (the new `.gitignore` keeps data and secrets out). **Keep the repo private** if you can.
2. Create a new service from the GitHub repo.
   * Build command: `npm run build`
   * Start command: `npm start`
3. Add a **volume/disk** mounted at `/data`.
4. Set environment variables:
   * `NODE_ENV=production`
   * `DATA_DIR=/data`
   * `JWT_SECRET` = long random text (command is in `.env.example`)
   * `ADMIN_EMAIL`, `ADMIN_PASSWORD` (10+ characters), `ADMIN_USERNAME`
   * `PAY_CBE_ACCOUNT`, `PAY_CBE_NAME`, `PAY_TELEBIRR_NUMBER`, `PAY_TELEBIRR_NAME`
5. Deploy. Open the address the host gives you, log in as admin, then **remove `ADMIN_PASSWORD`** from the environment.

The website and the API live at the same address, so there is nothing else to configure.

## 5. Real data

* **Real owners register themselves** and add their own houses with their own photos (best).
* **You collect listings from landlords/brokers** — use the bulk importer:
  1. Ask each owner to register as an owner on your site first.
  2. Copy `backend/scripts/listings-template.csv`, one row per house; put the photos in a folder.
  3. Check: `node scripts/import-listings.js my.csv --photos ./photos --dry-run`
  4. Import: `node scripts/import-listings.js my.csv --photos ./photos`
  
  Run it where the data lives (on your computer, then upload the data folder, or on the host's shell).

Only publish houses that really exist, with the owner's permission and photos they allow you to use.
Do not copy photos or listings from other websites. Never publish sample or stock-photo houses — customers pay you
a fee for them.

## 6. Every day as admin

Open **Admin → Service Fees**. For each pending row: find the same **amount + reference** in your CBE app / Telebirr
messages. Match → **Verify**. No match → **Reject** and write why (the user can submit again).

## 7. Backups

* The server saves a copy of the database daily in `DATA_DIR/backups` (last 14 kept).
* **Admin → Download database backup** gives you a copy — do it weekly and keep it on your phone/Drive.
* Photos live in `DATA_DIR/uploads`; ask your host how to back up the volume.

## 8. Forgot the admin password

`node scripts/set-admin-password.js you@example.com "new-long-password"`

## 9. Honest limits

* One server, one SQLite file: fine for a launch with real users; move to PostgreSQL if you grow a lot.
* Verification is manual, so payments confirm only when you check them.
* No password-reset-by-email for normal users yet.
* Check with a local advisor what business registration / tax rules apply before you collect fees.
