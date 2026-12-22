# TeachConnect

A job portal that connects teachers with schools. One backend, one client codebase that ships as
the **website**, the **Android app** and the **iOS app**.

Four account types: **Teacher**, **School**, **Work Agency**, **College**.

## What it does

| Area | Behaviour |
|---|---|
| Teacher profile | Name, father's/mother's name, mobile, email, address with GPS pin, qualifications, work experience (place + duration), subjects, additional information |
| School / Agency / College profile | Name, address, mobile, website, email; board (school) or university (college) with affiliation no. |
| Agencies and colleges | Add and manage teachers using the same profile form, see each teacher's eligible vacancies, apply on their behalf |
| Vacancies | Schools post title, subject, qualification and experience requirements, salary, time schedule, perks |
| Matching | A teacher is eligible when their highest education level, teaching qualification, total experience and subjects meet the vacancy's requirements (`server/src/matching.js`) |
| Updates | Every eligible teacher (or their agency/college) gets the new vacancy in Updates; also application status, interviews, reminders |
| Dashboard | Teachers see the vacancies they are eligible for, and upcoming interviews |
| Search | Open to everyone, no account needed (`/jobs`). Keyword, subject, school, board, city/area, minimum salary, distance radius and nearest-first sorting. Distance is measured from the visitor's current location (shared from the browser or app) or, for signed-in teachers, from their profile's GPS pin. Signed-in teachers can also filter to vacancies they're eligible for. Applying needs an account |
| Job alerts by email | Teachers who sign up can turn on email alerts (on the sign-up form or in Updates). Each new vacancy they're eligible for is then emailed to them, as well as shown in Updates. Needs `SMTP_URL`; links in the email use `SITE_URL` (on Netlify the site address is used automatically) |
| Apply / interview | Teachers apply; schools view full applicant profiles, shortlist, select, reject, schedule or reschedule interviews |
| Our Faculty (schools) | Every teaching position at the school with its requirements, and who holds it. Add several identical positions at once and enter current staff. Hiring an applicant puts them in a position; removing a teacher re-posts the vacancy with the same requirements in one step (`/positions` routes in `server/src/app.js`) |
| Sign-up with OTP | Teachers, schools, colleges and agencies sign up with name, email, mobile number and password, then enter two 6-digit codes, one emailed and one sent by SMS. The account is created only when both match. Codes are stored hashed and expire after 10 minutes; 5 wrong tries cancel the sign-up; a new code can be requested after 30 seconds (5 per sign-up); each email or number gets at most 5 codes an hour (`server/src/otp.js`). Teachers added by an agency or college need no codes |
| Approval | New schools and colleges can sign up, fill in their profile, post vacancies, set up Our Faculty and add students straight away, but nothing of theirs is online until an administrator approves them: their vacancies don't appear in search, dashboards or Updates, and a college can't apply for jobs. On approval their open vacancies go live and eligible teachers are told. The administrator can also decline with a reason or withdraw approval later; the organisation sees the reason and can ask for another review. Agencies need no approval. |
| Administrator | Logs in on the normal login page with `ADMIN_EMAIL` / `ADMIN_PASSWORD` and gets the Approvals page (`/admin` routes in `server/src/app.js`) |
| 30-day check | 30 days after listing the school is asked "still available?" (Updates + email). No answer within 5 days moves it to **Outdated**; the school can re-list it (`server/src/lifecycle.js`) |

## Run it

Requires Node.js 22.5 or newer.

```bash
cd server && npm install && npm run seed && npm start
```

```bash
cd client && npm install && npm run dev
```

Open http://localhost:5173. Demo logins (password `password123`): `teacher@demo.com`, `school@demo.com`,
`agency@demo.com`, `college@demo.com`.

Tests: `cd server && npm test`.

## Deploy the website

`cd client && npm run build`, then run the server: it serves `client/dist` and the API from one port.

Server environment variables:

| Variable | Purpose |
|---|---|
| `JWT_SECRET` | Required in production (`NODE_ENV=production`) |
| `PORT` | Default 4000 |
| `DB_PATH` | SQLite file, default `server/data/teachconnect.db` |
| `SMTP_URL`, `MAIL_FROM` | Enables email for reminders and interview invitations; without it mail is only logged |
| `REMINDER_AFTER_DAYS`, `REMINDER_GRACE_DAYS` | Default 30 and 5 |
| `SMS_PROVIDER` | `android-sms-gateway`, `textbee` or `webhook`; see "Sign-up codes" below |
| `SITE_URL` | The website's address, for links in alert emails, e.g. `https://teachconnect-portal.netlify.app` |
| `OTP_DEFAULT_COUNTRY_CODE` | Added to 10-digit mobile numbers, default `91` |
| `OTP_REQUIRE_DELIVERY` | `1` turns off demo mode, so sign-up fails instead of showing codes on screen when email or SMS isn't set up |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | The administrator who approves schools and colleges. Without both there is no administrator, and new schools and colleges stay waiting. New-signup alerts are emailed to `ADMIN_EMAIL` when `SMTP_URL` is set |

### Sign-up codes (email and SMS)

Everything used is open source. Until a channel is set up, it runs in **demo mode**: the code is
shown on the sign-up screen with a notice, so sign-up keeps working.

- **Email** goes through Nodemailer with any SMTP account: set `SMTP_URL` (for example
  `smtps://you%40gmail.com:APP_PASSWORD@smtp.gmail.com:465` with a Gmail app password, or Brevo's
  free SMTP) and `MAIL_FROM`.
- **SMS** goes through an Android phone with a SIM card, so each code costs only a normal SMS on
  that SIM's plan. Pick one:
  - [SMS Gateway for Android](https://github.com/capcom6/android-sms-gateway) (Apache-2.0):
    install the app, turn on *Cloud server*, then set `SMS_PROVIDER=android-sms-gateway`,
    `SMS_GATEWAY_USERNAME` and `SMS_GATEWAY_PASSWORD` from the app. Messages go through the
    project's relay `https://api.sms-gate.app/3rdparty/v1`; to self-host, set `SMS_GATEWAY_URL` to
    your own server.
  - [textbee](https://github.com/vernu/textbee) (AGPL-3.0): `SMS_PROVIDER=textbee`,
    `SMS_GATEWAY_API_KEY`, optionally `SMS_GATEWAY_DEVICE_ID`, and `SMS_GATEWAY_URL` if self-hosted
    (default `https://api.textbee.dev/api/v1`).
  - Anything else (Gammu, Jasmin, Kannel, a paid API behind your own script):
    `SMS_PROVIDER=webhook`, `SMS_WEBHOOK_URL`, optional `SMS_WEBHOOK_TOKEN`. It receives
    `POST {"to": "+919876543210", "message": "..."}`.

Check the settings by sending yourself one real code (with the same environment variables set):
`cd server && npm run test-sms -- +919876543210 you@example.com` (the email is optional).

### Netlify (demo hosting)

The repo is ready for Netlify: `netlify.toml` builds the website and `netlify/functions/api.mjs` runs
the API as a function. Import the repo in Netlify and it deploys on every push. Set `ADMIN_EMAIL` and
`ADMIN_PASSWORD` under Project configuration → Environment variables (scope: Functions) so someone can
approve new schools and colleges, and the email/SMS settings above to send real sign-up codes. The database file is kept in Netlify Blobs and starts with the demo
accounts above (`server/src/serverless.js`). This is fine for trying the portal out, but simultaneous
writes can overwrite each other, so use a host with a persistent disk for real traffic.

## Build the mobile apps

The native projects are in `client/android` and `client/ios` (Capacitor). They load the same client,
so they need the address of your deployed server:

```bash
cd client && echo "VITE_API_URL=https://your-server.example.com" > .env && npm run sync
```

Then `npm run android` (opens Android Studio) or `npm run ios` (opens Xcode, macOS only) to run on a
device and produce the store builds. Set your own app ID in `capacitor.config.json` before publishing.
