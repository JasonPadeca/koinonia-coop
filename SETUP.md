# Setup

**This has already been done.** The system is live at koinoniaphx.com and has
been in use since August 2026. Nothing in this file needs running again.

It is kept for three reasons: it records *why* each account and secret is
configured the way it is, it is what you would follow to stand the system up
somewhere else, and its last section is the troubleshooting list for when
something stops working.

For how the system itself is built, read [HANDOFF.md](HANDOFF.md).

**What is already in place:**

| | |
|---|---|
| Supabase project | ref `ydmybkpojqpzvlqkpcah`, free tier |
| Migrations applied | 0001 – 0043 |
| Edge functions deployed | all 8 |
| Google sign-in | on, 3 active admins |
| Mail | Gmail SMTP from the co-op's mailbox |
| Keepalive | running, about twice a day |
| Domain | koinoniaphx.com, GitHub Pages from `main` |

---

## Before you start

Have these ready:

- The Google account that will be the **owner** of the co-op admin system.
- The email addresses of the other administrators (you can add these later).
- A domain you can add DNS records to, if you want email to come from your own
  address rather than a shared one. Optional; see step 6.

---

## 1. Create the Supabase project

1. Go to <https://supabase.com> and sign up (GitHub sign-in is fine).
2. **New project**.
   - **Name:** anything — `homeschool-coop`.
   - **Database password:** let it generate one, and save it in your password
     manager. You will almost never need it, and you cannot retrieve it later.
   - **Region:** whichever is closest to your families.
   - **Plan:** Free.
3. Wait for it to finish provisioning (a minute or two).

---

## 2. Run the database migrations

There are now **43 of them**, `0001` through `0043`, and they must all be
applied **in strict numerical order**. Each one opens with
`migration_guard('NNNN','PREV')`, which refuses to run if its predecessor has
not been applied, so the order is enforced rather than merely advised — but a
misordered run fails halfway and leaves you reading errors.

With the CLI linked, one at a time:

```bash
for f in supabase/migrations/0*.sql; do supabase db query --linked --file "$f"; done
```

Or paste each file into the Supabase dashboard's **SQL Editor** › **New query**
and press **Run**, waiting for "Success" before the next.

Then make yourself the owner. Run this with **your** Google address:

```sql
insert into public.admins (email, display_name, role)
values ('you@gmail.com', 'Your Name', 'owner');
```

This is the only row you ever need to insert by hand. Every other
administrator can be added from the Settings page once you are in.

> **Never edit a migration that has been applied.** Write a new one with the
> next number. `0043` exists only because `0042` worded an error badly.

---

## 3. Put the project keys in the site

In Supabase: **Project Settings** › **API**. You need two values:

- **Project URL** — looks like `https://abcdefghijklm.supabase.co`
- the **publishable** key — `sb_publishable_…`

Open `assets/config.js` and replace the two placeholders:

```js
export const SUPABASE_URL = "https://abcdefghijklm.supabase.co";
export const SUPABASE_ANON_KEY = "sb_publishable_...";
```

`sb_publishable_…` is Supabase's newer browser key and the direct replacement
for the legacy `anon` JWT that started `eyJ…`. It maps to the same `anon`
Postgres role the policies in `0002_authorization.sql` are written against, so
either works; new projects get the new format.

Both values are meant to be public — the key identifies the project, it does not
grant access. Every table has Row Level Security on and no policy grants an
anonymous caller anything.

**Never put the `service_role` or `sb_secret_…` key here.** Those bypass all
security. They belong only in Supabase's own secret storage (step 5).

---

## 4. Turn on Google sign-in

**In Google Cloud Console** (<https://console.cloud.google.com>):

1. Create a project, or reuse one.
2. **APIs & Services** › **OAuth consent screen**. External. Fill in the app
   name and your email. You do not need to submit it for verification —
   while it is in "Testing", add each administrator's Google address under
   **Test users**. (Or publish it; with only a sign-in scope, publishing is
   not subject to review.)
3. **Credentials** › **Create credentials** › **OAuth client ID** › **Web application**.
4. Under **Authorised redirect URIs**, add exactly:

   ```
   https://YOUR-PROJECT-REF.supabase.co/auth/v1/callback
   ```

5. Copy the **Client ID** and **Client secret**.

**In Supabase:** **Authentication** › **Sign In / Providers** › **Google**.
Enable it, paste the Client ID and Client secret, and save.

Then **Authentication** › **URL Configuration**:

- **Site URL:** `https://koinoniaphx.com/admin/`
- **Redirect URLs:** add `https://koinoniaphx.com/admin/**`

---

## 5. Deploy the Edge Functions

The **eight** functions in `supabase/functions/` handle everything that needs a
secret or must not be done in a browser: checking a sign-in address against the
membership, validating family invitation links, committing registrations,
sending email, and the keepalive ping.

Install the Supabase CLI:

```bash
brew install supabase/tap/supabase
```

Then, from the repository root:

```bash
supabase login
```

```bash
supabase link --project-ref YOUR-PROJECT-REF
```

```bash
supabase functions deploy --project-ref YOUR-PROJECT-REF
```

Run that from the repository root — the directory holding `supabase/`.
`--workdir` looks like it should let you run it from elsewhere and does not:
the CLI then searches for `supabase/functions/...` *inside* the path you gave
and reports "Entrypoint path does not exist" for every function, having already
printed "Deploying Function" for each one.

If you would rather not install the CLI, you can paste each function's code
into **Edge Functions** › **Deploy a new function** in the dashboard instead —
but the CLI handles the shared `_shared/` files for you, so it is the easier path.

### Function secrets

**Project Settings** › **Edge Functions** › **Secrets**. Add:

| Name | Value |
|---|---|
| `SMTP_USER` | the co-op's email address — see step 6 |
| `SMTP_PASSWORD` | a 16-character App Password, **not** the account password |
| `ALLOWED_ORIGINS` | `https://koinoniaphx.com` |
| `KEEPALIVE_SECRET` | any long random string you invent — used in step 7 |

Optional, only if you are not using Gmail:

| Name | Default |
|---|---|
| `SMTP_HOST` | `smtp.gmail.com` |
| `SMTP_PORT` | `465` (implicit TLS; use `587` for STARTTLS) |

`SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are provided automatically; you
do not add those.

---

## 6. Set up email

Mail is sent straight from the co-op's own mailbox over SMTP. There is no
third-party relay, no sender-verification process to get stuck in, and nothing
to sign up for — and because the mail genuinely originates from the address
families already recognise, it is far less likely to be treated as spam than
anything sent on your behalf by a bulk provider.

Gmail allows 500 recipients a day on a free account, and 2,000 on Workspace. A
co-op sending a few dozen invitations twice a year is nowhere near either.

**To generate the App Password**, signed in as the co-op's Google account:

1. <https://myaccount.google.com/security> — turn on **2-Step Verification** if
   it is not already on. App Passwords do not exist without it.
2. <https://myaccount.google.com/apppasswords> — create one, name it anything
   (`Co-op registration` is a good choice).
3. Google shows 16 characters in four groups. Copy it into the `SMTP_PASSWORD`
   secret from step 5, and put the account's own address in `SMTP_USER`.

An App Password is a credential for that mailbox. It belongs only in Supabase's
secret storage — never in this repository, never in a file, never in a chat.
You can revoke it from the same page at any time without touching the account
password.

Then in the co-op admin site, **Settings** › **Program** › **Edit**. What is
configured now:

| Field | Current value |
|---|---|
| Program name | `Koinonia Homeschool Co-op` |
| Registration link address | `https://koinoniaphx.com/register/` |
| Teacher link address | `https://koinoniaphx.com/teacher/` |
| Sending address | set; must match `SMTP_USER` |
| Sender name | `Koinonia Homeschool Group` |
| Reply-to address | set |
| Time zone | `America/Phoenix` |

**The sending address must match `SMTP_USER`** (or be one of its verified
"Send mail as" aliases in Gmail). Gmail refuses to send as anything else, and
the semester page will show that refusal against each family.

**The registration link address must be exactly right.** It is what every
family's personalised link is built from; if it is wrong, every invitation
email points somewhere broken.

---

## 7. Turn on the keepalive

Free Supabase projects pause after a stretch of inactivity, and a paused project
means a family clicking their link gets an error.
`.github/workflows/keepalive.yml` pings it on a six-hour cron. GitHub's shared
runners actually deliver about two of those four daily runs, which is ample.

On GitHub: **Settings** › **Secrets and variables** › **Actions** › **New repository secret**.

| Name | Value |
|---|---|
| `COOP_KEEPALIVE_URL` | `https://YOUR-PROJECT-REF.supabase.co/functions/v1/keepalive` |
| `COOP_KEEPALIVE_SECRET` | the same string you used for `KEEPALIVE_SECRET` |

Then **Actions** › **Co-op keepalive** › **Run workflow** to check it works. The
Settings page in the admin site will show the time of the last successful ping.

> GitHub **disables a scheduled workflow after 60 days with no repository
> activity** and emails you about it. A push resets that clock; a push does
> *not* re-enable a workflow already disabled — you have to press **Enable
> workflow** in the Actions tab. This happened in December 2026 to a stale
> duplicate of this workflow that was still sitting in the old repository.

---

## 8. Commit and push

```bash
git add -A && git commit -m "Add homeschool co-op registration system"
```

```bash
git push
```

GitHub Pages publishes within a minute or two. Then visit
<https://koinoniaphx.com/admin/> and sign in with the Google account you made
the owner in step 2.

In this project, **Claude commits and Ben pushes** from GitHub Desktop —
`git push` cannot authenticate from the working shell.

---

## First run

1. **Settings** — add the other administrators by their Google addresses.
2. **Families** — add each family, its parents, and its children. Birth dates
   matter: age eligibility is calculated from them.
3. **Semesters** — create the semester, set its **first class date** (ages are
   calculated as of that day), add the periods, then the classes.
4. **Open Registration** — the preflight check will tell you about missing
   emails, teacherless classes, and children without birth dates before anything
   is sent. Every active family then gets their own link by email.

Send yourself a test first: add a family with your own email address, open
registration, and click your own link. It is much easier to fix a wrong sending
address before forty families have it.

---

## Running the database tests

If you change a migration, verify before pushing:

```bash
cd supabase/tests && ./run-tests.sh
```

It builds a scratch Postgres, applies every migration from nothing, and runs
**477 checks across 19 suites** covering eligibility, capacity, waitlists,
overrides, RLS boundaries, and a 40-way concurrent race for 5 seats. It never
touches your Supabase project.

It prints a completion marker per suite, and says how many to expect. Fewer
markers than expected means a suite stopped early and its remaining checks never
ran — which is not the same as passing.

Needs a local Postgres 15+ (`brew install postgresql@16`).

Note that migrations **0038–0043 have no tests yet**; see HANDOFF.md §8.

---

## Backups

Supabase's free tier keeps daily backups, but take your own before anything
significant — opening registration, or a big roster change:

**Database** › **Backups** › **Download**, or from the CLI:

```bash
supabase db dump --project-ref YOUR-PROJECT-REF -f coop-backup-$(date +%F).sql
```

Keep those somewhere off Supabase. They contain children's names and birth
dates, so treat them accordingly — not a shared drive, not email.

---

## If something goes wrong

**"You do not have access to this administration system."**
You signed in with a Google account that is not an active row in `admins`. Check
the address matches exactly, and that `active` is true.

**Nobody receives invitation emails.**
Check that `SMTP_USER` and `SMTP_PASSWORD` are set as function secrets, and that
the sending address in Settings matches `SMTP_USER`. The semester page shows a
specific error against each family whose email failed — "username and password
not accepted" means the App Password is wrong or 2-Step Verification is off.

**Families see "This link is not valid."**
Usually the registration link address in Settings is wrong or was changed after
invitations went out. Fix it, then use **Resend** on the semester page.

**The admin page hangs on "Loading…".**
Usually the Supabase project has paused. Open the Supabase dashboard to wake it,
then check the keepalive workflow in step 7 is actually running and has not been
disabled for inactivity.

**"api.something is not a function."**
A cached module. The browser is holding a ten-minute-old `assets/api.js`
alongside a new page script. The page should reload itself once and recover; if
it does not, the function name is probably missing from that page's
`needsFresh([...])` list. See HANDOFF.md §6.
