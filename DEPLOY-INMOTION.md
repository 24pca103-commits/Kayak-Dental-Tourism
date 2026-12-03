# Deploying to InMotion Hosting (cPanel)

| What | URL | Lives on the server at |
|---|---|---|
| Website (React) | https://kayaldentalcare.com | `~/public_html` |
| Admin panel (React) | https://admin.kayaldentalcare.com | `~/admin.kayaldentalcare.com` |
| API (Node.js + MySQL) | https://kayaldentalcare.com/api | `~/kayal-api` (cPanel "Setup Node.js App") |

`~` means your cPanel home folder, `/home/<cpanel-user>`.

---

## 0. Before you start

- **DNS:** point `kayaldentalcare.com` at InMotion. Either set the nameservers to the ones in your InMotion welcome email (AMP), or add an A record for `@`, `www` and `admin` with your server's IP address.
- **SSL:** after DNS resolves, open cPanel → **SSL/TLS Status** → **Run AutoSSL** so `kayaldentalcare.com`, `www.` and `admin.` all get certificates.
- In cPanel → **File Manager** → **Settings**, tick **Show Hidden Files**, so you can see the `.htaccess` and `.env` files.

## 1. Build the upload packages (on your PC)

```powershell
npm run package:inmotion
```

This builds everything and creates three files in `deploy-build\`:

- `public_html.zip`: the website
- `admin.zip`: the admin panel
- `kayal-api.zip`: the API

## 2. Create the MySQL database

cPanel → **MySQL Database Wizard**:

1. Database: `kayal` (cPanel names it `<cpaneluser>_kayal`).
2. User: `kayal` with a strong password (cPanel names it `<cpaneluser>_kayal`).
3. Grant **ALL PRIVILEGES**.

Your connection string is:

```
DATABASE_URL="mysql://<cpaneluser>_kayal:<PASSWORD>@localhost:3306/<cpaneluser>_kayal"
```

If the password contains special characters, URL-encode them: `@` → `%40`, `#` → `%23`, `/` → `%2F`, `:` → `%3A`.

## 3. Set up the API (Node.js app)

1. cPanel → **Setup Node.js App** → **Create Application**:
   - **Node.js version:** 20 or newer (18.18 is the minimum)
   - **Application mode:** Production
   - **Application root:** `kayal-api`
   - **Application URL:** `kayaldentalcare.com` / `api`
   - **Application startup file:** `dist/index.js`
   - Click **Create**.

   cPanel creates `~/public_html/api/.htaccess` to route `/api` to Node. **Don't delete the `public_html/api` folder.**
2. **File Manager** → open `~/kayal-api` → upload `kayal-api.zip` → **Extract**. You should now see `dist/`, `prisma/`, `data/` and `package.json`.
3. Upload `server/.env.production` from your PC into `~/kayal-api`, then **rename it to `.env`**. Edit it and set:
   - `DATABASE_URL`: the connection string from step 2
   - `NODE_ENV=production`
   - `CORS_ORIGINS=https://kayaldentalcare.com,https://www.kayaldentalcare.com,https://admin.kayaldentalcare.com`
   - `JWT_SECRET`, `ADMIN_EMAIL` and `ADMIN_PASSWORD`: required
4. Back in **Setup Node.js App**, click **Run NPM Install**. It can take a few minutes.
5. Open cPanel → **Terminal**. Paste the "Enter to the virtual environment" command shown at the top of the Node.js app page. It looks like `source /home/<cpaneluser>/nodevenv/kayal-api/20/bin/activate && cd /home/<cpaneluser>/kayal-api`. Then run:
   ```bash
   npx prisma generate     # builds the database client for this server (required)
   npx prisma db push      # creates the database tables
   ```
   Run these from `~/kayal-api` itself. cPanel's **Run NPM Install** runs inside `~/nodevenv/...`, where the `prisma/` folder doesn't exist, so it can't do this step for you.

   If you can't use the Terminal: create the tables in phpMyAdmin (select the `<cpaneluser>_kayal` database → **Import** → `server/prisma/schema.sql`). Then ask InMotion support to run `npx prisma generate` in `~/kayal-api` for you, because the API can't start without it.
6. Click **Restart** on the Node.js app.
7. Open https://kayaldentalcare.com/api/health. You should see `{"status":"OK",...}`.

On its first start against the empty database, the API automatically creates the admin user from `ADMIN_EMAIL`/`ADMIN_PASSWORD` and imports the doctors, services, FAQs and testimonials from `data/*.json`.

## 4. Upload the website

1. **File Manager** → `~/public_html`. Delete InMotion's placeholder files (`default.htm`, `index.php`, etc.), but **keep the `api` folder** and `.well-known`.
2. Upload `public_html.zip` → **Extract** → delete the zip.
3. Check that `public_html/.htaccess` exists. It routes React pages, forces HTTPS, and redirects `www` to the bare domain.

## 5. Upload the admin panel

1. cPanel → **Domains** → **Create A New Domain**:
   - Domain: `admin.kayaldentalcare.com`
   - **Untick** "Share document root"
   - Document root: `admin.kayaldentalcare.com` (outside `public_html`)
2. **File Manager** → `~/admin.kayaldentalcare.com` → upload `admin.zip` → **Extract** → delete the zip.
3. Run AutoSSL again (see step 0) so the admin subdomain gets a certificate.
4. Log in at https://admin.kayaldentalcare.com with `ADMIN_EMAIL` / `ADMIN_PASSWORD`.

## 6. Check email

Appointment and feedback emails are sent through the SMTP settings in `.env` (currently Gmail). Book a test appointment. If no email arrives and `~/kayal-api/stderr.log` shows a connection timeout, the host is blocking outgoing SMTP. In that case, create a mailbox in cPanel → **Email Accounts** (for example `noreply@kayaldentalcare.com`) and switch to it:

```
SMTP_HOST=mail.kayaldentalcare.com
SMTP_PORT=587
SMTP_USER=noreply@kayaldentalcare.com
SMTP_PASS=<mailbox password>
```

Then restart the Node.js app.

---

## Updating the site later

1. Run `npm run package:inmotion`.
2. **Website / admin:** extract the new zip over the old files. The old hashed files in `assets/` can be deleted.
3. **API:** extract `kayal-api.zip` over `~/kayal-api` (your `.env` is never inside the zip, so it is kept) → **Restart**. If `package.json` changed, click **Run NPM Install** first, then run `npx prisma generate` in the Terminal. If `prisma/schema.prisma` changed, run `npx prisma generate && npx prisma db push`.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `/api/health` shows a 503 or "Incomplete response" | Read `~/kayal-api/stderr.log`. The usual cause is a missing `.env` value or a skipped **Run NPM Install**. |
| API log says `Database offline — using JSON file storage` | `DATABASE_URL` is wrong (user, password, database name or encoding), or the user wasn't granted privileges. |
| Website pages show 404 on refresh | `public_html/.htaccess` is missing. Re-extract the zip with hidden files shown. |
| `/api/...` returns the website instead of JSON | The Node.js app isn't running, or its Application URL isn't `api`. |
| Admin login says "network error" / CORS | Check that `CORS_ORIGINS` in `.env` includes `https://admin.kayaldentalcare.com`, then restart. |
| `npm install` killed / out of memory | Shared hosting has memory limits. Click **Run NPM Install** again. |
