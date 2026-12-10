// =============================================================================
// The helper board.
//
// One rectangle per parent. Red until they are placed in enough classes, green
// once they are — the number comes from Settings rather than being baked in,
// because "two" is this co-op's answer this year and not a law.
//
// The colour is the whole point of the screen. Somebody allocating sixty
// parents across twenty classes is not reading; they are scanning for red. So
// the state has to be legible at arm's length and must not require counting.
//
// Beside it, every class with what it wants and what it has. Both halves come
// from ONE call, so they cannot disagree about a number — a board saying a
// parent is placed while the pane says the class is empty would be worse than
// either alone.
// =============================================================================

import { api } from "../../assets/api.js";
import {
  esc, $, $$, render, plural, toastOk, toastErr, formDialog,
} from "../../assets/ui.js";
import { refresh } from "../app.js";

export async function show(app) {
  let semesters = [];
  try {
    semesters = await api.semesters();
  } catch (e) {
    return render(app, `<div class="wrap page">
      <div class="note note-danger">${esc(e.message)}</div></div>`);
  }

  const q = new URLSearchParams(location.hash.split("?")[1] ?? "");
  const semesterId = q.get("semester") ?? semesters[0]?.id;
  const semester = semesters.find((s) => s.id === semesterId);
  const filter = q.get("show") ?? "all";

  if (!semester) {
    return render(app, `<div class="wrap page"><div class="empty">
      <h3>No semesters yet</h3>
      <p>Create one under <a href="#/semesters">Semesters</a> first.</p>
    </div></div>`);
  }

  let board;
  try {
    board = await api.helperBoard(semester.id);
  } catch (e) {
    return render(app, `<div class="wrap page">
      <div class="note note-danger">${esc(e.message)}</div>
      <p class="muted mt">If this says the function does not exist, the database
      update that adds it has not been run yet.</p></div>`);
  }

  const target = board.target ?? 2;
  const parents = board.parents ?? [];
  // Adults from outside the enrolled families. Kept apart from the parents
  // above, not mixed in: they were never sent the interest email, so "no reply
  // yet" would be a lie about them, and the target that turns a parent's
  // rectangle green is a share of the work they were never asked to take.
  const others = board.others ?? [];
  const count = (p) => Object.keys(p.assigned ?? {}).length;
  const done = parents.filter((p) => count(p) >= target).length;
  const replied = parents.filter((p) => p.replied).length;

  const shown = filter === "unplaced" ? parents.filter((p) => count(p) < target)
    : filter === "silent" ? parents.filter((p) => !p.replied)
    : parents;

  render(app, `<div class="wrap page helper-page">
    <div class="page-head">
      <div>
        <h1>Class helpers</h1>
        <div class="sub">Placing parents in ${esc(semester.name)}</div>
      </div>
      ${semesters.length > 1 ? `<div class="btn-row">
        <select id="sem">${semesters.map((s) => `<option value="${esc(s.id)}"
          ${s.id === semester.id ? "selected" : ""}>${esc(s.name)}</option>`).join("")}</select>
      </div>` : ""}
    </div>

    <div class="stats">
      <div class="stat ${done < parents.length ? "attn" : ""}">
        <span class="n">${done}/${parents.length}</span>
        <div class="l">Parents placed</div></div>
      <div class="stat"><span class="n">${replied}</span>
        <div class="l">Replied to the email</div></div>
      <div class="stat"><span class="n">${target}</span>
        <div class="l">Classes each</div></div>
      ${others.length ? `<div class="stat"><span class="n">${others.length}</span>
        <div class="l">Helpers from outside</div></div>` : ""}
    </div>

    <div class="btn-row mt">
      ${[["all", `Everybody (${parents.length})`],
         ["unplaced", `Still to place (${parents.length - done})`],
         ["silent", `No reply (${parents.length - replied})`]]
        .map(([k, label]) => `<a class="btn btn-sm ${filter === k ? "btn-primary" : ""}"
          href="#/helpers?semester=${esc(semester.id)}&show=${k}">${esc(label)}</a>`).join("")}
      <div class="spacer"></div>
      <button class="btn btn-sm" id="addother">+ Add a helper</button>
      <a class="btn btn-sm" href="#/helpers/email?semester=${esc(semester.id)}">Email parents…</a>
    </div>

    <div class="helper-layout mt">
      <div class="helper-board">
        ${shown.length ? shown.map((p) => rect(p, board, target)).join("")
          : `<div class="empty"><h3>Nobody here</h3>
             <p>No parents match this filter.</p></div>`}

        <!-- Always shown, whatever the filter above says: the filters are
             questions about who has answered the email and who still owes the
             co-op classes, and neither question applies to these people. -->
        ${others.length ? `<div class="helper-others">
          <h3>Helpers from outside the co-op families</h3>
          <p class="tiny muted">Not parents of enrolled children, and not
            teachers — placed by hand, with no sign-in of their own.</p>
          ${others.map((o) => rect(o, board, target, "community")).join("")}
        </div>` : ""}
      </div>

      <aside class="helper-ref">
        <h3>Classes this semester</h3>
        <p class="tiny muted">Helpers, and student places.</p>
        ${refPane(board.classes ?? [])}
      </aside>
    </div>
  </div>`);

  $("#sem", app)?.addEventListener("change", (e) => {
    location.hash = `#/helpers?semester=${e.target.value}`;
  });

  $$("[data-assign]", app).forEach((sel) =>
    sel.addEventListener("change", () => assign(sel, semester)));

  $("#addother", app)?.addEventListener("click", () => addOther());

  $$("[data-editother]", app).forEach((b) =>
    b.addEventListener("click", () =>
      editOther(others.find((o) => o.id === b.dataset.editother))));
}

// -----------------------------------------------------------------------------
// Adding somebody who is not in the system at all
//
// The co-op has always had these people — a grandmother who comes every week,
// a church member who runs the woodwork table — and until now the only way to
// record one was to invent a family for them, which put a family that does not
// exist into the family list, the counts and every export. So they get a
// record of their own, holding nothing but a name and a way to reach them.
// -----------------------------------------------------------------------------
const OTHER_FIELDS = (v = {}) => [
  { name: "first_name", label: "First name", required: true, value: v.first_name,
    placeholder: "Michael" },
  { name: "last_name", label: "Surname", value: v.last_name, placeholder: "Rodriguez" },
  { name: "email", label: "Email", type: "email", value: v.email,
    hint: "Optional, and it grants nothing — there is no sign-in for a helper. "
        + "It is only so somebody can reach them." },
  { name: "phone", label: "Phone", value: v.phone },
  { name: "notes", label: "Note", type: "textarea", value: v.notes,
    hint: "Anything worth knowing: who they are to the co-op, which hours suit them." },
];

async function addOther() {
  const v = await formDialog({
    title: "Add a helper",
    submitLabel: "Add",
    fields: OTHER_FIELDS(),
  });
  if (!v) return;
  try {
    const made = await api.createCommunityHelper(v);
    toastOk(`${made.first_name} added. Place them in a class below.`);
    await refresh();
  } catch (e) {
    toastErr(e.message);
  }
}

async function editOther(person) {
  if (!person) return;
  // The board only carries what it draws, so fetch the record itself rather
  // than editing a half-copy and writing the missing half back as blank.
  let full;
  try {
    full = (await api.communityHelpers({ includeInactive: true }))
      .find((h) => h.id === person.id);
  } catch (e) {
    return toastErr(e.message);
  }
  if (!full) return toastErr("That helper is no longer on file.");

  const placed = Object.keys(person.assigned ?? {});
  const v = await formDialog({
    title: `Edit ${full.first_name}`,
    submitLabel: "Save",
    fields: [
      ...OTHER_FIELDS(full),
      { name: "active", type: "checkbox", value: full.active,
        checkLabel: "Still helping with the co-op",
        hint: placed.length
          ? `Unticking takes them off the board and out of the `
            + `${plural(placed.length, "class", "classes")} they are in.`
          : "Unticking takes them off the board. Their record is kept." },
    ],
  });
  if (!v) return;

  try {
    // Order matters: clear the placements first. Deactivating leaves a person
    // in a class while hiding them from the only screen that could take them
    // out again, and a class that silently counts a helper nobody can see is
    // worse than one that is honestly short.
    if (!v.active && placed.length) {
      for (const periodId of placed) await api.removeCommunityHelper(full.id, periodId);
    }
    await api.updateCommunityHelper(full.id, v);
    toastOk(v.active ? "Saved."
      : `${full.first_name} taken off the board${
          placed.length ? ` and out of ${plural(placed.length, "class", "classes")}` : ""}.`);
    await refresh();
  } catch (e) {
    toastErr(e.message);
  }
}

// -----------------------------------------------------------------------------
// One person — a parent, or an adult from outside the co-op families
//
// The same rectangle draws both, because the thing it is for is the same: a
// name, and a dropdown per period. What differs is everything that depends on
// the interest email. A parent was asked, so the board can say whether they
// answered, what they offered, and whether they have taken their share. None
// of that was ever asked of a community helper, so none of it is shown, and
// their rectangle is neutral rather than red — red means "still owes the
// co-op classes", which is not true of somebody doing it as a favour.
// -----------------------------------------------------------------------------
function rect(p, board, target, kind = "parent") {
  const community = kind === "community";
  const assigned = p.assigned ?? {};
  const n = Object.keys(assigned).length;
  const state = community ? "is-other"
    : n >= target ? "is-done" : n > 0 ? "is-part" : "is-none";

  const wantedIn = new Set((p.wants ?? []).map((w) => String(w.class_id)));
  const sub = community
    ? [p.email, p.phone].filter(Boolean).join(" · ") || "No contact details on file"
    : `${p.family ?? ""}${p.email ? ` · ${p.email}` : ""}`;

  return `<div class="helper-rect ${state}" data-person="${esc(p.id)}"
              data-kind="${esc(kind)}">
    <div class="hr-head">
      <div>
        <strong>${esc(p.name)}</strong>
        <div class="tiny muted">${esc(sub)}</div>
      </div>
      ${community
        ? `<button class="btn btn-sm btn-ghost" data-editother="${esc(p.id)}">Edit</button>`
        : `<span class="hr-count">${n}/${target}</span>`}
    </div>

    ${community
      ? (n ? `<div class="hr-wants muted">${plural(n, "class", "classes")} this semester.</div>`
           : `<div class="hr-wants muted">Not placed in anything yet.</div>`)
      : p.replied
        ? ((p.wants ?? []).length
            ? `<div class="hr-wants">Offered:
                ${p.wants.map((w) => `<span class="chip-sm">${esc(w.class)}</span>`).join("")}</div>`
            : `<div class="hr-wants muted">Replied — not this semester.</div>`)
        : `<div class="hr-wants muted">No reply to the email yet.</div>`}

    ${p.note ? `<div class="hr-note">“${esc(p.note)}”</div>` : ""}

    <div class="hr-slots">
      ${(board.periods ?? []).map((per) => {
        const cur = assigned[per.id];
        return `<label class="hr-slot">
          <span class="tiny muted">${esc(per.name)}</span>
          <select data-assign data-person="${esc(p.id)}" data-kind="${esc(kind)}"
                  data-period="${esc(per.id)}">
            <option value="">—</option>
            ${per.classes.map((c) => `<option value="${esc(c.id)}"
              ${cur && cur.class_id === c.id ? "selected" : ""}>${
                esc(c.name)}${wantedIn.has(String(c.id)) ? " ★" : ""}</option>`).join("")}
          </select>
        </label>`;
      }).join("")}
    </div>
    ${community ? "" : `<div class="tiny faint">★ marks a class they offered to take.</div>`}
  </div>`;
}

// -----------------------------------------------------------------------------
// The reference pane
// -----------------------------------------------------------------------------
function refPane(classes) {
  const byPeriod = {};
  for (const c of classes) (byPeriod[c.period] ??= []).push(c);

  return Object.entries(byPeriod).map(([period, list]) => `
    <div class="ref-period">
      <h4>${esc(period)}</h4>
      <table class="ref-table">
        <thead><tr><th>Class</th><th class="num">Helpers</th><th class="num">Students</th></tr></thead>
        <tbody>${list.map((c) => {
          const hFull = c.helpers_wanted > 0 && c.helpers_have >= c.helpers_wanted;
          const hNone = c.helpers_have === 0 && c.helpers_wanted > 0;
          const sFull = c.student_capacity != null && c.students_taken >= c.student_capacity;
          return `<tr>
            <td>${esc(c.name)}</td>
            <td class="num ${hFull ? "ok" : hNone ? "bad" : "warn"}">
              ${c.helpers_have}/${c.helpers_wanted}</td>
            <td class="num ${sFull ? "warn" : ""}">${c.students_taken}/${
              c.student_capacity ?? "∞"}</td>
          </tr>`;
        }).join("")}</tbody>
      </table>
    </div>`).join("");
}

async function assign(sel, semester) {
  const personId = sel.dataset.person;
  const periodId = sel.dataset.period;
  const classId = sel.value;
  const community = sel.dataset.kind === "community";

  try {
    const res = classId
      ? community ? await api.assignCommunityHelper(personId, classId)
                  : await api.assignAdultHelper(personId, classId)
      : community ? await api.removeCommunityHelper(personId, periodId)
                  : await api.removeAdultHelper(personId, periodId);

    if (!res?.ok) {
      if (res?.error === "class_full") {
        toastErr(`That class already has its ${plural(res.wanted, "helper")}. ` +
                 "Raise its limit on the class page, or choose another.");
      } else {
        toastErr("Could not place them there.");
      }
      return refresh();   // put the dropdown back to the truth
    }
    toastOk(classId ? "Placed." : "Removed.");
    await refresh();
  } catch (e) {
    toastErr(e.message);
    await refresh();
  }
}
