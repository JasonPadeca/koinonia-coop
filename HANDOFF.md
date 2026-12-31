# Hand-off: how this system works

For an AI assistant picking this project up cold, or working alongside another
one. Read this before touching anything. It is written to be true as of
**31 December 2026**; where it states a number or a fact, that fact was checked
against the running system on that date rather than remembered.

If something here contradicts the code, the code is right and this file is
stale. Fix it.

---

## 1. What this is

A class registration and roster system for **Koinonia Homeschool Group**, a
homeschool co-op that is a ministry of North Mountain Church in Phoenix. It is
live at **koinoniaphx.com** and real people use it every day.

Three groups of people depend on it:

- **Administrators** — currently three. They run registration, place children
  in classes, keep the family records, and edit the public website's wording.
  Two of them are not technical. They are using the admin screens while you
  work; edits appearing in the database that you did not make are normal.
- **Teachers** — currently sixteen. Parents, mostly. They see their own class
  rosters, take attendance, post announcements, and (since migration 0042) edit
  their own class details.
- **Families** — currently twenty-five, with sixty-six children on file. They
  sign children up for classes, report absences, and propose classes.

Current state: one active semester, **Spring 2027**, 23 classes across 3
periods, first class day 28 January 2027. Registration has **never been
opened** — `semesters.registration_open_at` is still null — which is why every
class shows zero registered students. That is expected, not a bug.

**This is production, with children's names and birth dates in it.** There is
no staging copy. Everything in §9 about working safely is not boilerplate.

---

## 2. Stack

No build step. No framework. No bundler. No npm install.

| Layer | What it is |
|---|---|
| Hosting | GitHub Pages, from `main`, repo `JasonPadeca/koinonia-coop`, custom domain via the root `CNAME`. `.nojekyll` is present, so files are served exactly as committed. |
| Front end | Hand-written ES modules, loaded by plain `<script type="module">`. Vanilla DOM. One stylesheet. |
| Database | Supabase (hosted Postgres), project ref `ydmybkpojqpzvlqkpcah`. 34 tables, all with Row Level Security on. 91 functions in `public`. |
| Server code | 8 Supabase Edge Functions (Deno/TypeScript) under `supabase/functions/`. |
| Email | Gmail SMTP via denomailer, from the co-op's own mailbox. Not a transactional provider. |
| Scheduled jobs | Two GitHub Actions workflows (§7). |

The absence of a build step is a deliberate constraint, not an oversight. The
person who maintains this wants to be able to read the deployed file. Do not
introduce a bundler, TypeScript compilation for the front end, or a framework
without being asked.

### Repository layout

```
index.html, about/, calendar/, contact/, …   public pages (static, generated — see §7)
site/                                        mirrored CSS/fonts/images for those pages
assets/
  config.js          Supabase URL + publishable key. Both public by design.
  api.js             everything that talks to Supabase. ~1280 lines.
  ui.js              esc, linkify, formDialog, render, toasts, classNotes
  app.css            the whole stylesheet, ~1670 lines
  class-fields.js    the class form, shared by admin and teacher
  proposal-fields.js the class-proposal form, shared the same way
admin/    app.js + index.html + views/*.js   (19 files)
portal/   families
teacher/  teachers
register/ the class sign-up page families reach by invitation link
apply/    the public membership application
supabase/
  migrations/   0001 … 0043, applied in order, never edited after the fact
  functions/    8 edge functions + _shared/
  tests/        22 SQL files (19 are suites, 3 are setup) + run-tests.sh
tools/
  publish-site.py   bakes admin wording edits into the public HTML
  mirror-site.py    obsolete, see §11
```

---

## 3. How a person gets in — three separate doors

This is the part most worth understanding before you change anything. The three
paths share almost nothing, and a change that looks right for one will often be
wrong or irrelevant for the others.

### Door 1 — Administrators: Google

`auth.signInWithGoogle()` → Supabase Auth OAuth → back to `admin/`, then
`establish_session()`, then `bind_admin_identity()`.

Google proves **who** someone is. The `admins` table decides **whether** they
may do anything. The join is on either `auth_user_id` or, failing that, a
case-insensitive email match:

```sql
-- current_admin_id()
select a.id from public.admins a
 where a.active
   and (a.auth_user_id = auth.uid()
        or lower(a.email) = lower(coalesce(auth.jwt() ->> 'email','')));
```

An authenticated Google user who is not in `admins` gets a valid session and
can read nothing — every RLS policy on admin data is gated on
`is_active_admin()`.

### Door 2 — Families and teachers: a code by email

`request-signin` edge function → Supabase OTP email → `verifyCode()` →
`establish_session()`.

Two deliberate choices here, both documented at length in `assets/api.js`:

- It does **not** use `supabase.auth.signInWithOtp` directly. That would create
  an auth user for any address handed to it, turning the co-op's Gmail into an
  open mail relay, and would tell a parent who mistyped their address to "check
  your email" for a message that was never sent. The edge function checks the
  address against family, parent and admin records first and answers
  `not_recognised` when it is not on file.
- The email carries **a code, not a link**. Tapping a link in a phone's mail app
  opens it in that app's embedded browser, signing the parent in somewhere they
  will not be a minute later.

Identity resolves through `family_users` (for families) and `teachers` (for
teachers), by the same `auth_user_id`-or-email pattern as admins. One person can
be more than one thing; see the `write_audit` wrinkle in §4.

### Door 3 — Class sign-up: an invitation token, no session at all

`register/` has **no Supabase session**. The token arrives in the URL
**fragment** — `#token=…` — because fragments are never sent to a server, so the
token stays out of access logs, referrer headers and browser history. The page
stashes it in `sessionStorage` and POSTs it, in the request body, to two edge
functions:

- `family-session` → everything that page needs to draw, and nothing else
- `family-submit` → commits the registration

The token is hashed in the database and resolved server-side on every single
request. The browser never touches a table.

---

## 4. The database

### Row Level Security

Every one of the 34 tables has RLS enabled. The anon key in `assets/config.js`
is public on purpose: no policy grants an anonymous caller anything, so holding
it reads exactly nothing. The one exception is `site_content`, which is
deliberately anonymous-readable because it holds the words printed on a public
website — see the note in `0021_site_content.sql`.

Policies are written against a small set of `SECURITY DEFINER` helpers, all
`stable`, all with `set search_path = public`, all revoked from `public, anon`
and granted to `authenticated`:

| Helper | Answers |
|---|---|
| `is_active_admin()` / `current_admin_id()` | is this an admin? |
| `is_teacher()` / `current_teacher_id()` | is this a teacher? |
| `is_family_member()` / `current_family_ids()` | which families is this person in? |
| `current_taught_class_ids()` | which classes does this teacher teach? |
| `current_child_ids()`, `current_taught_child_ids()`, `current_family_class_ids()` | the corresponding row scopes |
| `is_member()` | any of the three |

A typical table carries an `admin_all` policy (`ALL`, gated on
`is_active_admin()`) plus narrower read policies for families and teachers. For
example `classes` has `admin_all`, `member_reads_catalogue`
(`is_family_member()`), and `teacher_reads_taught`
(`id = any(current_taught_class_ids())`).

**Admins write tables directly** through PostgREST; RLS is the whole safety
story. **Teachers and families write almost nothing directly** — they go
through `SECURITY DEFINER` RPCs that re-check entitlement themselves. When you
add a capability for a teacher or a family, follow that pattern: an RPC that
validates, not a new UPDATE policy.

### The migration ledger

Migrations are numbered `NNNN_name.sql` and form a **chain**. Each one opens
with a guard naming itself and its predecessor, and closes by recording itself:

```sql
select public.migration_guard('0043', '0042');
...
select public.record_migration('0043');
```

`migration_guard` refuses to run a migration twice and refuses to run one whose
predecessor has not been applied. The ledger lives in `schema_migrations`, which
currently holds **43 rows — 0001 through 0043, all applied**.

Consequences you must respect:

- **Never edit an applied migration.** Write a new one. 0043 exists only to fix
  a message in 0042.
- **The number is a claim.** Two people writing `0044` at once produces a
  conflict that cannot be resolved by merging — one of them has to be renumbered
  and re-run. See §10.

Applying one to production:

```bash
supabase db query --linked --file supabase/migrations/0044_whatever.sql
```

This connects **without a JWT**, as a superuser. That matters: a
`SECURITY DEFINER` function gated on `is_active_admin()` will raise
`Not authorized` when called this way, because there is no `auth.uid()`. To
exercise those you need a real token (§9).

### A known wrinkle: `write_audit` and dual-role people

`write_audit(p_action, p_entity_type, p_entity_id, p_details, p_actor_type,
p_actor_label)` always fills `actor_id` from `current_admin_id()`. So when a
person who is *both* an admin and a teacher acts as a teacher, the audit row
says `actor_type = 'teacher'` but carries their **admin** id. Verified, harmless
today because nothing joins on `actor_id`, and worth remembering before anything
starts to.

---

## 5. Edge functions

All eight run with `verify_jwt = false`, deliberately — see the long note in
`supabase/config.toml`. The anon key *is* a valid JWT and ships in the page
source, so `verify_jwt` would admit anyone who can view-source while breaking
the two functions that legitimately have no JWT. The real controls are
per-function.

| Function | Who may call it | What it does |
|---|---|---|
| `request-signin` | anyone | checks an address against the membership before any mail goes out |
| `family-session` | invitation token | returns exactly what the sign-up page needs |
| `family-submit` | invitation token | commits a registration, **then** tries to email |
| `admin-invites` | re-verified admin JWT | opens registration, mints and mails invitations, resends |
| `submit-application` | anyone | the public membership application; writes with the service role |
| `teacher-notice` | re-verified admin JWT | tells a teacher they have been given a class |
| `test-email` | admin | the Settings → Email diagnostics page |
| `keepalive` | shared secret | one row touched, so the free project is not paused |

One ordering rule runs through the lot: **the database transaction commits
first, the browser is told it succeeded, and only then is mail attempted.** A
bounced confirmation email is an annoyance to be sorted out from the admin
screen. It is never a reason to un-enroll a child.

Deploying them:

```bash
supabase functions deploy --project-ref ydmybkpojqpzvlqkpcah
```

Run it from the repository root — the directory holding `supabase/`. The
`--workdir` flag looks like it should help and does not; it makes the CLI search
for `supabase/functions/…` *inside* the path you gave and fail on every
function after printing "Deploying Function" for each.

---

## 6. Front-end conventions

### Stale-module protection — read this before adding an API call

There is no build step, so every module is fetched by its own URL and GitHub
Pages serves them with `cache-control: max-age=600`. A browser can hold a
**new** page script and a **ten-minute-old** `api.js`, producing
`api.something is not a function`. A developer would hard-refresh; a registrar
on a phone will not.

So each app declares what it needs at startup:

```js
needsFresh(["teacherClass", "teacherUpdateClass"]);
```

If the cached `api.js` cannot provide one of those, the page reloads once,
bypassing the cache, guarded by `sessionStorage` so a genuinely missing function
fails loudly instead of looping.

**When you add a function to `api.js` and call it from a page, add its name to
that page's `needsFresh` list.** Forgetting this is the single easiest way to
ship a change that works on your machine and breaks for everyone for ten
minutes.

### Routing

Hash-based, hand-rolled, one table per app: `ROUTES` in `admin/app.js` (27
routes), `PAGES` + `currentPath()` in `portal/app.js`, similar in `teacher/`.
Adding a page means adding a row and a module.

### Escaping, and `linkify`

`esc()` in `ui.js` escapes HTML. Use it on **everything** that came from a
person. `linkify()` escapes *and* turns web and email addresses into links; it
is used for the four hand-written class boxes — description, prerequisites,
materials, class fee.

The safety invariant in `linkify` is that **every character on the way out goes
through `esc()`** — the text between matches, the link text, and the href. It
matches only `http://`, `https://`, bare `www.`, and email addresses, so there
is no `javascript:` or `data:` to find. A bare domain is deliberately not
matched: these boxes are full of "Week 1-3. Hand stitches" and "$15.00", and
anything-with-a-dot would turn those into links to someone else's website.

`.desc` and `.classnote` carry `white-space: pre-wrap`, so line breaks people
type are shown as typed.

### Dialogs

`formDialog({title, fields, submitLabel})` in `ui.js`. Field types: `select`,
`textarea`, `checkbox`, `number`, `date`, `datetime-local`, `time`, plain
inputs. It returns the collected values, or null if cancelled — booleans for
checkboxes, trimmed strings or null otherwise.

**It closes on submit.** If the server then refuses, the user's typing is gone.
The teacher class form works around this with a retry loop (`openClassForm` in
`teacher/app.js`) that re-opens the dialog seeded with what they typed. The
admin's Edit Class dialog still has the original behaviour and loses the
typing — a known, pre-existing wart.

### Shared field definitions

`assets/class-fields.js` defines the class form once and is used by both the
admin and the teacher; `classFields(existing, {nextOption, terse})`, where
`terse: true` drops the explanatory hints. Its `CLASS_COLUMNS` mirrors the
allowlist inside `teacher_update_class`. **If you add a class column, both have
to change, plus the SQL allowlist.** `proposal-fields.js` does the same job for
class proposals.

---

## 7. The public website and the publish pipeline

The pages at the top of the repo (`index.html`, `about/`, `calendar/`, …) are
static HTML. Administrators edit their wording from **Admin → Website**, which
writes to the `site_content` table (173 rows).

`.github/workflows/publish-site.yml` then runs `tools/publish-site.py` every ten
minutes, rewrites the matching blocks in the real HTML files, and commits only
if something actually differs.

Baking rather than fetching at page load is deliberate: a visitor gets a plain
static page with the current wording already in it — no request to Supabase, no
dependency on it being awake, and no flash of the old text. The cost is that an
edit takes a few minutes to appear, which the admin screen says out loud.

The job needs no secret, because `site_content` is the one anonymous-readable
table.

The other workflow, `keepalive.yml`, pings the `keepalive` edge function on a
six-hour cron so the free Supabase project is not paused for inactivity. In
practice GitHub's shared runners deliver about two of the four daily runs, which
is plenty.

---

## 8. Tests

There is a real SQL test suite, and it passes.

```bash
cd supabase/tests && ./run-tests.sh
```

It builds a throwaway local Postgres cluster, applies every migration from
scratch, runs 19 suites, and tears down. It touches nothing real. Supabase's own
pieces — the `anon`/`authenticated`/`service_role` roles, `auth.uid()`,
`auth.jwt()` — are stubbed in `00_supabase_stub.sql` so the migrations run
unmodified. Needs a local Postgres 15+; written against Homebrew's
`postgresql@16`.

**Verified on 31 December 2026: 477 passing, 0 failing, all 19 completion
markers present.** The suite prints a completion marker per file precisely so a
suite that dies early cannot masquerade as a suite with no failures — if the
marker count drops below 19, something stopped early.

**Coverage gap, stated plainly:** the suite was last extended on 7 October 2026.
Migrations **0038 through 0043 have no tests at all** — community helpers, class
prerequisites, class fees and materials, and the whole teacher-edits-own-class
feature. Those were verified by hand against the live database instead. If you
are looking for a contained, useful job that does not touch anyone's live data,
this is it.

---

## 9. Working safely on a live system

1. **`supabase db query --linked` is production.** There is no staging. Read
   freely; write deliberately.
2. **Two administrators are using the system while you work.** Row counts change
   under you. Do not treat an unexpected change as evidence your code did
   something.
3. **Clean up test data, and check that you did.** The pattern that has worked:
   create test rows with an obvious prefix, verify counts before and after,
   delete in dependency order, re-count.
4. **Do not delete from `audit_log`.** It is the record of who did what.
5. **Never commit real roster data.** The repository is public and the roster
   has children's names and birth dates in it. `.gitignore` already blocks the
   known filenames; do not add more.
6. **Secrets are not in this repo and must not enter it.** The service-role key,
   database password, Google OAuth secret and the Gmail app password live only
   in Supabase's secret storage and GitHub Actions secrets. `config.js` holds
   only the two values that are public by design.
7. **Testing an admin-gated RPC needs a real token.** `supabase db query`
   connects with no JWT, so anything gated on `is_active_admin()` will refuse.
   Mint one by generating a magic link for an admin address with the service-role
   key and exchanging the OTP for an access token, then call the RPC over REST.
   The CLI returns key values **quoted** — strip the quotes.

### Git workflow — important

**The AI commits. Ben pushes, from GitHub Desktop.** `git push` cannot
authenticate from this shell and there is no `gh`. So:

- Commit your work. Say clearly that it is committed and waiting.
- Never assume a commit is live. Check `git log --oneline @{u}..HEAD`.
- Changes to the database take effect **immediately**; changes to the site take
  effect **when Ben pushes**. These two drift apart constantly, and it is the
  most common source of "why can't the admins see it yet". Say which is which.

---

## 10. Two assistants at once

This file exists because Ben wants two assistants able to work on this. The
things that will actually collide:

**Migration numbers.** The chain in §4 makes this a hard conflict, not a merge.
Before writing a migration, run
`ls supabase/migrations/ | tail -3` *and* check the other assistant's
uncommitted work. Claim the number out loud in your first message about the
change. If you are second, renumber — do not "fix it later", because
`migration_guard` names its predecessor and the file will simply refuse to run.

**The shared front-end files.** `assets/api.js`, `assets/ui.js` and
`assets/app.css` are touched by nearly every feature, and `app.css` is appended
to at the bottom by convention. Two assistants appending at once will conflict.
Prefer to split work by *feature area* (one takes teacher-side, one takes
admin-side) rather than by layer.

**The same checkout.** Both assistants running in `~/koinonia-coop` share one
working tree and one index. `git add -A` by one will stage the other's
half-finished work. Either stage files explicitly by name — which is what has
been done here — or give the second assistant its own worktree.

**Unpushed commits pile up.** Because Ben pushes manually, a stack of commits
from two sources can sit unpushed for days. Check what is already waiting before
assuming the live site matches `main`.

**The live database is shared state.** If both of you are creating test rows at
once, use distinguishable prefixes, and never do a blanket cleanup by pattern
without checking what you would catch.

---

## 11. Known gaps, stale things, and open questions

Honest list. None of these is urgent; all of them will waste your time if you
meet them without warning.

- **The `§` references go nowhere.** There are **147 references** to numbered
  sections — `§2` through `§51` — scattered across the migrations, the edge
  functions, the admin views and both markdown files. **Nothing in the repository
  defines them.** They point at a design document that was never committed. Some
  are inferable from context (`§25` is the commit-then-email ordering, `§27` is
  Google-says-who-the-admins-table-says-whether, `§31` is the keepalive), but
  most are not. Do not pretend to follow one. Either ask Ben for the document or
  treat the surrounding comment as the whole of the explanation.
- **`SETUP.md` is first-time setup and is partly stale.** It was written when
  this lived inside another repository, so every path in it begins `coop/`, its
  URLs are the old `jasonpadeca.com/coop/…` ones, it says there are four edge
  functions when there are eight, and it shows the old `eyJhbGciOi…` anon-key
  format rather than the `sb_publishable_…` key now in use. The *procedures* are
  still broadly right; the paths and counts are not.
- **`tools/mirror-site.py` is obsolete.** It mirrors the live `koinoniaphx.com`
  into the project — which is now this repository, so it mirrors the site into
  itself. It dates from when the public pages were a WordPress site being copied.
  Retiring it is an open question Ben has not answered.
- **No tests for 0038–0043** (§8).
- **The admin Edit Class dialog loses typing on a server error** (§6).
- **`admin/views/proposals.js:86`** renders a parent-submitted proposal
  description with `esc()` rather than `linkify()`. Deliberate — it is untrusted
  input read by an admin — but inconsistent with the four class boxes.
- **No length caps in the class form.** The server refuses a description over
  4000 characters; the browser does not stop anyone typing one. The teacher side
  degrades gracefully via the retry loop; the admin side does not.
- **`tools/publish-site.py`'s docstring** still names
  `coop-publish-site.yml`, the workflow in the old repository. The one here is
  `publish-site.yml`.
- **Two privacy items in live data**, flagged to Ben and left alone: the Creative
  Space class description contains a helper's personal Gmail address and a
  `usp=sharing` Google Doc link, both on the public sign-up page. Unchanged in
  substance by the linkify work, but one tap away now rather than a copy-paste.
- **Open decisions Ben has not made:** whether the public contact address moves
  from the Gmail one to `koinonia@northmountainchurch.org`; whether to clear the
  audit log; whether to retire `mirror-site.py`.

---

## 12. Recipes

**Add a column to `classes`:** new migration (allowlist it in
`teacher_update_class` if teachers may set it) → `assets/class-fields.js`
(`CLASS_COLUMNS` and `classFields`) → the render in `admin/views/semesters.js`,
`teacher/app.js`, `portal/week.js`, `register/app.js` → `classNotes()` in
`ui.js` if it belongs with prerequisites/materials/fee. `api.classes()` uses
`select("*")`, so no API change is needed.

**Add an admin page:** module in `admin/views/`, a row in `ROUTES`, a row in
`NAV`, and whatever `api.*` calls it needs — plus those names in the page's
`needsFresh`.

**Give teachers a new ability:** a `SECURITY DEFINER` RPC that re-checks
`current_teacher_id()` and `current_taught_class_ids()` itself. Do **not** add a
teacher UPDATE policy to a table. Mirror the shape of `teacher_update_class` in
`0042`: explicit allowlist, refuse unknown keys *by name*, validate before
writing, compute a diff, write an audit row, no-op cleanly when nothing changed.

**Change how something looks:** `assets/app.css`, appended at the bottom, with a
comment block saying why. The file is organised as a running commentary; match
that.

**Check your work in a browser:** there is a preview config at
`~/.claude/launch.json` named `koinonia-coop`, serving the repo on port 8777.
Pages that need a signed-in user cannot be driven that way directly; the pattern
that has worked is a throwaway HTML harness in the repo that stubs `window.fetch`
by URL pattern, imports `assets/api.js` first and monkey-patches `auth.session`
and the `api.*` calls (ES modules give live bindings), then imports the page
module. Delete it afterwards and confirm `git status` is clean.
