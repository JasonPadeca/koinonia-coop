# Working in this repository

**Read [HANDOFF.md](HANDOFF.md) before changing anything.** It explains the
whole system: the three sign-in paths, the RLS model, the migration ledger, the
front-end conventions, and what is already known to be stale or untested.

The rules below are repeated here because they are the ones that cause real
damage if missed.

- **This is production.** koinoniaphx.com is live, three administrators use it
  daily, and the database holds children's names and birth dates. There is no
  staging copy. `supabase db query --linked` is the real database.
- **Never commit roster data.** The repository is public.
- **No secrets in the repo.** The service-role key, database password, Google
  OAuth secret and Gmail app password live only in Supabase and GitHub Actions
  secrets. The two values in `assets/config.js` are public by design.
- **Never edit an applied migration.** They form a guarded chain
  (`migration_guard('NNNN','PREV')`). Write a new one. Latest applied: 0043.
- **Claim a migration number out loud** before writing one — a second assistant
  may be working in this repo at the same time.
- **Add new `api.js` function names to the calling page's `needsFresh([...])`.**
  There is no build step and GitHub Pages caches modules for ten minutes.
- **Escape everything from a person** with `esc()`, or `linkify()` where links
  should work.
- **Claude commits; Ben pushes** from GitHub Desktop. `git push` cannot
  authenticate from this shell. Database changes are live immediately, site
  changes only once Ben pushes — say which is which.
- **Run the tests** before handing over work that touches SQL:
  `cd supabase/tests && ./run-tests.sh` (477 passing, 0 failing, 19 completion
  markers as of 31 December 2026).
