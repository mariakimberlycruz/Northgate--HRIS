# Demo walkthrough: Northgate HRIS on your own computer and on a phone (iPhone and Android)

This guide takes you from nothing to a working demo company, step by step, and shows HR, leave, attendance, a payroll run and the privacy screens, on the computer and on an iPhone or Android phone (step 5A). You do not need to be a developer, but you will copy a few commands into a terminal.

**Everything here is made up.** The company ("Acme Demo Corporation"), the 14 people, their salaries, bank accounts and government numbers are fake and belong to nobody. The Philippine statutory rules (SSS, PhilHealth, tax) come from the project's Country Pack and are marked **unverified**: no payroll specialist has checked them, so the pay figures you see are for demonstration only and must never be used to pay anyone. The screens say so.

Time needed: about 15 minutes for the setup (the first start downloads a lot), then as long as you like for the tour.

---

## 1. What you need on the computer

1. **Docker Desktop**, running (the whale icon is steady). https://www.docker.com/products/docker-desktop/
2. **Node.js 22 or newer** (https://nodejs.org, the "LTS" download). It runs the web pages.
3. **An authenticator app on your phone** (Microsoft Authenticator, Google Authenticator, or any app that makes six-digit codes). The company's owner, HR, payroll and privacy roles are protected by two-step verification, and the app asks for it the first time each one signs in (step 5 shows how).
4. A terminal open in the project folder: on Windows, open the folder `HRIS` in File Explorer, click the address bar, type `powershell` and press Enter.

## 2. Start the system

Copy each command, press Enter, and wait for it to finish.

```bash
docker compose up -d --build
```

The first time this takes several minutes (it builds the program and downloads the database, mail catcher and storage). When it returns, check that everything is up:

```bash
docker compose ps
```

You should see `api`, `worker`, `scheduler`, `postgres`, `redis`, `seaweedfs`, `mailpit` and `clamav` as "Up" (the `api` line should say "healthy"). The virus scanner (`clamav`) needs a few more minutes to get ready; this tour does not need it.

Now start the web pages (leave this window open; closing it stops the web pages):

```bash
corepack enable
pnpm install
pnpm --filter @northgate/web dev
```

When it prints `Local: http://localhost:5173/`, open **http://localhost:5173** in your browser. You should see "Sign in to Northgate HRIS".

Two other pages are useful: **http://localhost:8025** is a "mail catcher" (every e-mail the system sends lands there, none leaves your computer) and **http://localhost:3000/health** answers "ok" when the API is up.

## 3. Load the demo company

Open a **second** terminal in the project folder and run:

```bash
docker compose run --rm demo seed
```

After about a minute it prints something like this (your password is different every time):

```
Demo company created: acme-demo (14 fake employees). Pay period to run: 2026-10-01 to 2026-10-15, pay date 2026-10-20.
Every account below has the same password, shown only now:  Demo-xxxxxxxxxxxx-1a

Company code (the 'Company' box on the sign-in page): acme-demo   |   platform company code: acme-demo-platform
  owner                    Olivia Santos              owner@acme-demo.test
  hr_admin                 Liza Ramos                 liza.ramos@acme-demo.test
  payroll_officer          Paolo Cruz                 paolo.cruz@acme-demo.test
  payroll_approver         Grace Villanueva           grace.villanueva@acme-demo.test
  manager                  Ben Aquino                 ben.aquino@acme-demo.test
  data_protection_officer  Rina Bautista              rina.bautista@acme-demo.test
  employee                 Ana Reyes                  ana.reyes@acme-demo.test
  ... (and platform_super_admin root1 and root2, payroll_specialist)
```

**Copy the password and the pay period now**: the password is not stored anywhere and is not shown again. If you lose it, remove the demo (step 9) and load it again.

What the command created: one company with 4 departments, 14 employees (monthly, daily and hourly paid), sign-in accounts for the roles above, the Philippine Country Pack installed and published (unverified), a semi-monthly pay group with its pay components, a day shift and half a month of clock-in/clock-out records (with some late arrivals, overtime and absences), vacation and sick leave with a yearly allowance, one leave request waiting for a manager, and one privacy request waiting for the data protection officer.

The command refuses to run twice. To start over, do step 9, then run the seed again.

## 4. How to sign in

On the sign-in page enter three things: **Company ID** `acme-demo`, the **Work email** from the list, and the **Password**. To sign in as someone else, use the menu to sign out first. Using one browser window per person (or a private window) saves time.

The pay period dates and the people are used again below, so keep the list handy.

## 5. First sign-in for a protected role (once per person)

The owner, HR, payroll officer, payroll approver and data protection officer must switch on two-step verification the first time. After you sign in with the password, the page asks you to set it up:

1. Open the authenticator app on the phone and choose to add an account, then "enter a setup key" (or scan the code if the page shows one).
2. Type the **setup key** shown on the page into the app. Name it something like "Demo Liza".
3. The app shows a six-digit code. Type it into the page and continue.
4. The page shows **recovery codes once**. For a demo you can ignore them; in real life they would be stored safely.

**No phone?** The page shows the setup key as text (and an `otpauth://` link; there is no QR code). Any free authenticator that can enter a key by hand works, on a phone or on the computer. The project also has a small script that does what an authenticator app does with that key: in a terminal in the project folder run `node scripts/demo-totp.mjs "<the setup key>"` (add `--watch` to keep printing the current code). It does not switch off or skip the check: the page still asks for the code and the server still verifies it. Treat the key like a password and use it only for these fake demo accounts.

From then on that person signs in with the password and the current six-digit code. (One phone can hold all the demo accounts. Give each its own name in the app.) Ben Aquino (the manager) and Ana Reyes (an employee) do not need this.

## 5A. Open it on a phone (iPhone and Android)

Northgate has **no app in the App Store or Google Play**. It is a web app built to work on phones (a "PWA", decision D11): the same screens open in the phone's browser and can be added to the home screen like an app. One version serves iPhone, Android and the computer.

**What you need:** the phone and the computer on the **same Wi-Fi**, and the system started as in step 2.

1. **Let the phone reach the web pages.** In the web pages window from step 2, press Ctrl+C to stop it, then start it again with `--host` added:

   ```bash
   pnpm --filter @northgate/web dev --host
   ```

   It now prints two addresses, for example `Local: http://localhost:5173/` and `Network: http://192.168.1.25:5173/`. The **Network** one is for the phone. If Windows asks whether Node.js may use the network, allow it on **private networks** only.
2. **Open it on the phone.** Type the Network address (for example `http://192.168.1.25:5173`) into Safari on an iPhone or Chrome on Android. You should see "Sign in to Northgate HRIS". Sign in as in step 4.
3. **Put it on the home screen (optional).**
   - **iPhone (Safari):** tap the Share button, then **Add to Home Screen**, then **Add**.
   - **Android (Chrome):** tap the three-dot menu, then **Add to Home screen** (or **Install app** if it is offered).

   The Northgate icon then opens the app full screen. On this demo (a plain `http://` address) the phone may treat it as a shortcut rather than a fully installed app; the full install, and the start-up screen that still opens on a poor connection, need the real `https://` address of a hosted system (see `docs/web-hosting.md`).
4. **Two-step verification on the phone.** If the authenticator app is on the same phone, open it, read the six-digit code and switch back to the browser to type it. Codes change every 30 seconds.

**Try this on the phone (about 5 minutes):**

1. As **Ana Reyes** (employee): the home page shows her leave balance and latest payslip. **Request leave** for two days and send.
2. As **Ben Aquino** (manager), on the same phone after signing out or on a second phone: **Approvals**, open Ana's request, **Approve** with a comment.
3. Back as Ana: the request shows **Approved** (refresh after a few seconds) and the balance dropped. Open **Payslips** after the payroll run in step 8, and **Directory** and **Notifications**.
4. Optional: as **Paolo Cruz** (payroll officer) open **Pay runs**. The staff screens also fit a phone, but HR and payroll work is easier on a computer.

### What the phone version does and does not do

| Works on the phone | Not built (or not possible this way) |
|---|---|
| Sign in with two-step verification | A store app (App Store / Google Play): by design, one web app instead |
| Leave balance, request and cancel leave | **Push notifications** to the phone (cut, D36): notices show inside the app and by e-mail |
| Manager approvals with a comment | SMS (cut until a gateway is chosen, D36) |
| Payslips (list and download after the pay date) | **Clock in and out from the phone**: attendance comes from imported punches, not the phone |
| My team, directory, notifications, my data (privacy) | Fingerprint or Face ID sign-in, camera, location (would need a native app, D11) |
| Every staff screen fits a 375-pixel-wide screen | Offline use of data: on purpose, pay and leave data are never kept on the phone (a shared phone must not hold them); only the app's start-up screen is kept |

### What has and has not been tested for phones

- **Tested:** the screens at a phone width (375 x 812) in a Chrome-engine browser: the leave flow end to end, the payroll officer's screens, no sideways scrolling, buttons big enough to tap (44 px), a visible focus ring (D106, D137).
- **Not tested yet:** a **real iPhone or Android phone**, **Safari** (every browser on an iPhone uses Safari's engine, so the iPhone experience is unproven), the home-screen install and the service worker, and a screen reader (VoiceOver on iPhone, TalkBack on Android; checklist in `outputs/screen-reader-checklist.md`). Please note anything odd you see on your phone; it is the first real-phone test.

---

## 6. Tour A: HR (sign in as Liza Ramos, HR)

1. **Employees** (`#/people`): 14 people. Search a name; filter by status. Open **Ana Reyes**.
2. On Ana's profile look at the tabs: personal details, employment history, compensation history, documents. Government numbers and the bank account are **hidden by default**. Choose to reveal one: the page asks for a **reason** and the look-up is written to a log. (Liza may be allowed to see some of these and not others; that is the role rules at work.)
3. **Organization** (`#/org`): the departments and positions, and the reporting lines (Ben Aquino manages Operations).
4. **Employees > New employee**: add a new fake person (any made-up name, a work e-mail ending in `.test`, any hire date). It appears in the list. (The pay group does not include them until someone adds them, which is step 8 below if you want to try it.)
5. **Users and roles** (as the owner, Olivia Santos): see everyone's account, roles and seats used. Try **Invite user**: enter a made-up person; the system **e-mails** the activation link, it does not show it. Open the mail catcher at http://localhost:8025 to see the e-mail and its link.

## 7. Tour B: leave and attendance

**Leave**

1. As **Liza Ramos**: **Leave setup** (`#/leave-admin`) shows the two leave types (Vacation, Sick) and their yearly allowances (made-up company policies, not the law). **Balances and ledger** shows each person's balance and every entry that made it.
2. Sign in as **Ana Reyes** (employee): the home page shows her leave balance. Choose **Request leave**, pick Vacation and two days next month, and send. (The seed already created one such request for her.)
3. Sign in as **Ben Aquino** (her manager): open **Approvals**. Ana's request is waiting. **Approve** it. Ben cannot approve his own requests; the system refuses that.
4. Back as Ana: the request now shows **Approved** and her balance dropped. (The system finishes this in the background within a few seconds; refresh once if needed.) The **Leave calendar** shows it.

**Attendance**

1. As **Liza Ramos**: **Shifts and schedules** (`#/shifts`) shows the Day shift (08:00 to 17:00, one hour break) that everyone is on.
2. **Attendance** (`#/attendance`): pick a person and the pay period dates from step 3. Each day shows clock-in and clock-out, minutes worked, late minutes and flags (late, undertime, overtime, absent).
3. **Overtime and corrections** (`#/attendance/requests`): where an employee asks for overtime or a corrected punch, and a manager approves.

## 8. Tour C: a payroll run

Payroll is deliberately split between people. **Paolo Cruz** (payroll officer) prepares the run; **Grace Villanueva** (payroll approver) approves and locks it. The system will not let the preparer approve their own run.

1. Sign in as **Paolo Cruz**. Open **Pay groups** (`#/payroll/groups`): "Semi-monthly" with all 14 people. **Components** (`#/payroll/components`): the lines on a payslip: SSS, PhilHealth, withholding tax, a rice allowance. Each statutory component names the **rule** and rule version it uses. Notice the banner on every payroll page: **the rules are unverified, output is for development only**.
2. **Pay runs** (`#/payroll`): under **Start a pay run** choose pay group **Semi-monthly**, enter the **period start**, **period end** and **pay date** printed by the seed command in step 3 (for example 2026-10-01, 2026-10-15, 2026-10-20), and choose **Start run**.
3. On the run page choose **Compute**. The page should say it worked out **14** people with no errors. Click a person to see the **pay breakdown**: basic pay from their attendance, the allowance, each deduction with the rule version and formula behind it, and net pay. **Variance** compares with the previous run (there is none yet).
4. Choose **Mark as reviewed…**, write a comment, confirm. The run is now "reviewed". Notice the line: you prepared this run, so someone else must approve it.
5. Sign out and sign in as **Grace Villanueva**. Open the same run (Pay runs > the run). Choose **Approve**, then **Lock run…** and confirm. A locked run is **read only for ever**: nothing in it can be changed, which is the audit promise.
6. Still as Grace, **Mark as paid…** (type any reference, for example `DEMO-0001`) and **Post to accounts**. Open **Run outputs** to generate payslips, the payroll register, a bank file and the statutory remittance data (sample outputs of the unverified rules).
7. Sign in as **Ana Reyes**: **Payslips** now lists the payslip, and only hers.

## 9. Tour D: privacy screens

Sign in as **Rina Bautista** (data protection officer; two-step verification the first time, see step 5).

1. **Privacy** (`#/privacy`): the list of requests from people about their data. One is waiting: **Jun Dela Cruz** asked for a copy of his data. Open it: you see the timeline, the due date (the clock starts when it was received), who handles it, and the buttons that move it along: verify identity, note, **export the person's data** (a file of what the system holds about them), decide, and so on.
2. **Retention and purge**: how long each kind of data is kept, and the weekly **dry run** that lists what could be removed; actually removing anything needs a second person to approve. (The demo has nothing old enough to remove.)
3. **Consent and legal basis**: find a person and see on what basis their data is held and what they agreed to.
4. **Breach register**: record a data incident and see the 72-hour clock the law gives to report it.
5. Sign in as **Ana Reyes** and open **My data** (`#/my-data`): she can download her own data, ask a question about it and follow her requests.

(Erasing a person is possible from a request's page, but it is permanent and the system keeps only a minimal record that it happened. Do not try it on a person you still want in the demo.)

## 10. Extra: platform staff and the Country Pack

The seed also made a tiny "platform" company, `acme-demo-platform`, standing in for the vendor (this is how a real vendor would publish rules for all customers). Sign in with Company ID `acme-demo-platform` as `root1@acme-demo.test` (platform administrator) or `specialist@acme-demo.test` (payroll specialist, who verifies rules); the password is the one from step 3 and two-step verification applies. **Country Pack (platform)** (`#/admin/country-pack`) shows the rules installed for the demo company. Publishing requires two different administrators and verifying a rule is the specialist's act, which is why it is shown, not done, in this demo: **verifying rules is a professional's job and the demo's rules must stay unverified**.

## 11. Remove the demo

When you are done:

```bash
docker compose run --rm demo cleanup
```

It removes the demo company and the platform stand-in, every row of their data (including locked payroll, which nothing else is allowed to remove), and every stored file, and prints how many it removed. Nothing else in the system is touched. It is safe to run twice. It refuses, and changes nothing, if the database is not on your own computer, or if either company is not marked as the demo (only the seed can create a company with that mark), so it cannot be turned against a real company; it says why in plain words (D167). After it, run `docker compose run --rm demo seed` again for a fresh demo.

To stop the system: close the web page window (press Ctrl+C), then `docker compose down`. To wipe the whole system, including everything you stored, add `-v`: `docker compose down -v`.

## If something goes wrong

| What you see | What to do |
|---|---|
| `docker compose` is not found or cannot connect | Start Docker Desktop and wait until it says it is running |
| Sign-in page says wrong details | The Company ID is `acme-demo` (not the company's long name); the e-mail is the one printed by the seed |
| "Unknown company" or the page cannot reach the API | Check http://localhost:3000/health says ok; the web window (step 2) must be running |
| The seed says the demo already exists | Run `docker compose run --rm demo cleanup` first |
| Lost the demo password | Run the cleanup and then the seed again |
| An approved leave request still says waiting | Wait a few seconds and refresh: the background worker finishes it. If it stays, check `docker compose ps` shows `worker` as Up |
| Invitation e-mail does not arrive | Open http://localhost:8025 (the mail catcher): that is where all e-mail goes |
| Compute says errors | Open the exception list on the run page; every error names the person and the reason |
| The phone cannot open the page | Same Wi-Fi on both? Was the web window started with `--host`, and are you using the **Network** address, not `localhost`? Allow Node.js through the Windows firewall on private networks. Office or guest Wi-Fi sometimes blocks phones from reaching computers: try a home network or the computer's phone hotspot |

## What this demo does not show

Real statutory data (verified by a payroll specialist), real e-mail or SMS delivery, push notifications or clock-in on a phone, a store app, a real bank file, the weekly purge in action, and production hosting. Those need the people and accounts the project does not have yet (see `progress.md` and `decisions.md`).
