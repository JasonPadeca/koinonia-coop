// =============================================================================
// Administration application — boot, sign-in gate, and router (§7, §27).
//
// Hash routing, because GitHub Pages serves static files and has no rewrite
// rules: /admin/#/families/<id> is one real file with a fragment, whereas
// /admin/families/<id> would be a 404.
// =============================================================================

import { auth, api, IS_CONFIGURED, needsFresh } from "../assets/api.js";
import { esc, $, render, toast, toastErr, loading } from "../assets/ui.js";

import * as Dashboard  from "./views/dashboard.js";
import * as Families   from "./views/families.js";
import * as Students   from "./views/students.js";
import * as Semesters  from "./views/semesters.js";
import * as Enrollment from "./views/enrollment.js";
import * as Volunteers from "./views/volunteers.js";
import * as PrintRoster from "./views/print-roster.js";
import * as Absences from "./views/absences.js";
import * as Applications from "./views/applications.js";
import * as Registration from "./views/registration.js";
import * as Proposals  from "./views/proposals.js";
import * as Helpers from "./views/helpers.js";
import * as HelperEmail from "./views/helper-email.js";
import * as PrintRecord from "./views/print-record.js";
import * as Website    from "./views/website.js";
import * as Exports    from "./views/exports.js";
import * as Settings   from "./views/settings.js";
import * as EmailTest from "./views/email-test.js";

const app = $("#app");

/** The signed-in admin row. Views read this for role checks. */
export let ADMIN = null;

/**
 * The same person's other hats, if they wear any.
 *
 * An administrator here is very often also a mother with children in classes,
 * and sometimes teaches one as well. Both other sections already link across to
 * each other and to here; this side had no way back, so the only route out of
 * administration was editing the address bar.
 */
let ME = null;

// -----------------------------------------------------------------------------
// Routes. Each pattern is matched in order; :params are captured.
// -----------------------------------------------------------------------------
const ROUTES = [
  ["#/",                       Dashboard.show],
  ["#/families",               Families.list],
  ["#/families/:id",           Families.detail],
  ["#/students",               Students.show],
  ["#/semesters",              Semesters.list],
  ["#/semesters/:id",          Semesters.detail],
  ["#/periods/:id",            Semesters.periodDetail],
  ["#/classes/:id",            Semesters.classDetail],
  ["#/classes/:id/print",      PrintRoster.show],
  ["#/absences",               Absences.show],
  ["#/applications",           Applications.show],
  ["#/semesters/:id/rosters",  PrintRoster.all],
  ["#/registration",           Registration.show],
  ["#/registration/:family/:semester/print", PrintRecord.registration],
  ["#/applications/:id/print",  PrintRecord.application],
  ["#/proposals",              Proposals.show],
  ["#/proposals/print",        PrintRecord.proposalsBatch],
  ["#/proposals/:id/print",    PrintRecord.proposal],
  ["#/enrollment",             Enrollment.show],
  ["#/volunteers",             Volunteers.show],
  ["#/helpers",                Helpers.show],
  ["#/helpers/email",          HelperEmail.show],
  ["#/website",                Website.show],
  ["#/website/:page",          Website.page],
  ["#/exports",                Exports.show],
  ["#/settings",               Settings.show],
  ["#/settings/email",         EmailTest.show],
  ["#/audit",                  Settings.audit],
];

const NAV = [
  ["#/",           "Dashboard"],
  ["#/applications", "Applications"],
  ["#/families",   "Families"],
  ["#/students",   "Students"],
  ["#/semesters",  "Semesters"],
  ["#/registration", "Registration"],
  ["#/enrollment", "Class Sign-up"],
  ["#/proposals",  "Proposals"],
  ["#/absences",   "Absences"],
  ["#/volunteers", "Volunteers"],
  ["#/helpers",    "Class Helpers"],
  ["#/website",    "Website"],
  ["#/exports",    "Exports"],
  ["#/settings",   "Settings"],
];

// =============================================================================
// Boot
// =============================================================================
(async function boot() {
  // Newest things this build calls. If the browser handed us a cached api.js
  // from before they existed, needsFresh reloads once rather than letting a
  // page fail with "api.something is not a function".
  if (needsFresh(["registrationReport", "sendRegistrationNotice", "registerFamily",
                   "emailDiagnose", "students", "notifyTeacherAssigned",
                   "communityHelpers"])) return;

  if (!IS_CONFIGURED) {
    return render(app, `<div class="centered">
      <h1>Not configured</h1>
      <p class="muted mt">This site has not been connected to a Supabase project yet.
      Fill in <code>coop/assets/config.js</code> — see <code>coop/SETUP.md</code>.</p>
    </div>`);
  }

  try {
    ADMIN = await auth.currentAdmin();
  } catch (e) {
    return renderSignIn(e.message);
  }

  if (!ADMIN) {
    const session = await auth.session();
    // Two very different situations that look the same from here: nobody has
    // signed in yet, or someone signed in whom nobody has authorised (§27).
    return renderSignIn(null, !!session);
  }

  // Not fatal: an administrator with no family record is perfectly ordinary,
  // and a failure here should cost them the two links, not the whole section.
  try {
    ME = await auth.establishSession();
  } catch { ME = null; }

  $("#topbar").hidden = false;
  renderCrossLinks();
  $("#signout").addEventListener("click", async () => {
    await auth.signOut();
    location.reload();
  });

  window.addEventListener("hashchange", route);
  await route();
})();

function renderSignIn(error, authenticatedButUnauthorised = false) {
  $("#topbar").hidden = true;

  if (authenticatedButUnauthorised) {
    render(app, `<div class="centered">
      <h1>No access</h1>
      <p class="muted mt">You do not have access to this administration system.</p>
      <p class="faint tiny mt">If you believe this is a mistake, ask the co-op's
      site owner to add this address as an administrator.</p>
      <div class="btn-row mt2" style="justify-content:center">
        <!-- Most people who land here are parents who followed a link or typed
             the address. Signing them out is the wrong first offer; they are
             signed in perfectly well, just not as an administrator. -->
        <a class="btn btn-primary" href="../portal/">Go to the family portal</a>
        <button class="btn" id="out">Sign out</button>
      </div>
    </div>`);
    $("#out").addEventListener("click", async () => {
      await auth.signOut();
      location.reload();
    });
    return;
  }

  render(app, `<div class="centered">
    <h1>Co-op Administration</h1>
    <p class="muted mt">Sign in with the Google account your co-op has authorized.</p>
    ${error ? `<div class="note note-danger mt2">${esc(error)}</div>` : ""}
    <div class="btn-row mt2" style="justify-content:center">
      <button class="btn btn-primary" id="signin">Continue with Google</button>
    </div>
  </div>`);

  $("#signin").addEventListener("click", async (e) => {
    e.target.disabled = true;
    try {
      await auth.signInWithGoogle();
    } catch (err) {
      e.target.disabled = false;
      toastErr(err.message);
    }
  });
}

// =============================================================================
// Router
// =============================================================================

function match(hash) {
  for (const [pattern, handler] of ROUTES) {
    const p = pattern.split("/");
    const h = hash.split("/");
    if (p.length !== h.length) continue;

    const params = {};
    let ok = true;
    for (let i = 0; i < p.length; i++) {
      if (p[i].startsWith(":")) params[p[i].slice(1)] = decodeURIComponent(h[i]);
      else if (p[i] !== h[i]) { ok = false; break; }
    }
    if (ok) return { handler, params };
  }
  return null;
}

async function route() {
  const hash = location.hash || "#/";

  // Match on the path only. Several views carry state in a query string —
  // #/families?archived=1, #/absences?past=1 — and match() compares segments
  // literally, so "families?archived=1" never equalled "families" and every one
  // of those links rendered "Page not found". Views read the query for
  // themselves from location.hash, so nothing else needs to change.
  const path = hash.split("?")[0] || "#/";
  const found = match(path);

  renderNav(path);
  loading(app);

  if (!found) {
    return render(app, `<div class="wrap page"><div class="empty">
      <h3>Page not found</h3><p><a href="#/">Back to the dashboard</a></p>
    </div></div>`);
  }

  try {
    await found.handler(app, found.params);
  } catch (e) {
    console.error(e);
    render(app, `<div class="wrap page">
      <div class="note note-danger"><strong>Could not load this page.</strong>
      <div class="mt tiny">${esc(e.message)}</div></div>
      <div class="btn-row mt"><button class="btn" onclick="location.reload()">Try again</button></div>
    </div>`);
  }
}

// Period and class pages are reached by drilling into a semester, so they should
// keep Semesters lit rather than leaving the nav with nothing highlighted.
const NAV_ALIASES = { "#/periods": "#/semesters", "#/classes": "#/semesters", "#/audit": "#/settings" };

/** Links to the other sections this person belongs to, if any. */
function renderCrossLinks() {
  const el = $("#crosslinks");
  if (!el) return;

  const hasFamily = (ME?.families ?? []).length > 0;
  const teaches = (ME?.teaches ?? []).length > 0;

  el.innerHTML = [
    hasFamily ? `<a class="btn btn-sm" href="../portal/">My Family</a>` : "",
    teaches ? `<a class="btn btn-sm" href="../teacher/">Teaching</a>` : "",
  ].join("");
}

function renderNav(hash) {
  let top = "#/" + (hash.split("/")[1] ?? "");
  top = NAV_ALIASES[top] ?? top;
  render("#nav", NAV.map(([href, label]) =>
    `<a href="${href}" class="${href === top ? "active" : ""}">${esc(label)}</a>`
  ).join(""));
}

/** Views call this after a mutation that changes what the current page shows. */
export function refresh() {
  return route();
}

export function go(hash) {
  location.hash = hash;
}
