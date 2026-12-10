// =============================================================================
// Students — one flat, sortable list of every child on record.
//
// The Families page answers "who is in this family?". This page answers the
// other question, the one that was previously only answerable by opening thirty
// family pages and writing on paper: "who are the eleven-year-old girls?",
// "which students have no birth date on file?", "print me everyone, youngest
// first".
//
// Two controls that look similar do different jobs, and the difference is the
// whole design:
//
//   * A FILTER removes students from the list. "Girls" means the boys are gone.
//   * A SORT reorders the list and keeps everyone. "Girls first" means the
//     girls come first and the boys follow underneath.
//
// Sorts stack, and the stack is ordered, because the useful questions are
// compound. "Girls first, then youngest first" and "youngest first, then girls
// first" are different lists, and which one you want depends on what you are
// doing, so the order is something you move around rather than something this
// page decides for you.
//
// Name, A → Z is always the last word, applied after every sort in the stack
// has had its say. That is what makes the plain list alphabetical with no sorts
// in play at all, and what stops rows from shuffling between redraws.
// =============================================================================

import { api } from "../../assets/api.js";
import {
  esc, $, on, render, ageAt, fmtDate, toastOk, toastErr, downloadCSV, plural,
  debounce,
} from "../../assets/ui.js";

// -----------------------------------------------------------------------------
// The sorts on offer.
//
// `asc` and `desc` are the two directions, written out as the label the reader
// sees rather than as "ascending" — nobody asks for students in ascending
// gender. Each sort's `value` is built so that plain ascending order of the
// values *is* the `asc` label: that is why age returns a negated date (the
// youngest child has the largest birth date, and youngest-first is the natural
// first choice for a children's program).
// -----------------------------------------------------------------------------
const SORTS = {
  name: {
    label: "Name", asc: "A → Z", desc: "Z → A",
    value: (s) => nameOf(s).toLowerCase(),
  },
  // Whole years, deliberately, not the exact birth date. The column prints
  // "10", so two children shown as 10 must count as equal here — otherwise a
  // second sort stacked underneath Age would appear to do nothing at all,
  // because almost no two children share a birth date. Calendar order is what
  // the Birthday sort is for.
  age: {
    label: "Age", asc: "Youngest first", desc: "Oldest first",
    value: (s) => s._age ?? null,
  },
  birthday: {
    label: "Birthday", asc: "January → December", desc: "December → January",
    value: (s) => (s.birth_date ? Number(String(s.birth_date).slice(5, 7)) * 100
                                  + Number(String(s.birth_date).slice(8, 10)) : null),
  },
  sex: {
    label: "Gender", asc: "Girls first", desc: "Boys first",
    value: (s) => (s.sex === "female" ? 0 : s.sex === "male" ? 1 : null),
  },
  family: {
    label: "Family", asc: "A → Z", desc: "Z → A",
    value: (s) => (s.families?.display_name ?? "").toLowerCase() || null,
  },
  status: {
    label: "Status", asc: "Active first", desc: "Archived first",
    value: (s) => ({ active: 0, inactive: 1, archived: 2 }[statusOf(s)]),
  },
};

/** The columns, in the order they are printed, and the sort each one offers. */
const COLUMNS = [
  ["name",     "Name"],
  ["age",      "Age"],
  ["birthday", "Birthday"],
  ["sex",      "Gender"],
  ["family",   "Family"],
  ["status",   "Status"],
];

const STATUS_LABEL = { active: "Active", inactive: "Inactive", archived: "Archived" };

// -----------------------------------------------------------------------------
// Small helpers
// -----------------------------------------------------------------------------
const nameOf = (s) => `${s.first_name ?? ""} ${s.last_name ?? ""}`.trim();

/**
 * A child is active, inactive, or archived — three states out of two columns.
 * Archiving wins: an archived record's `active` flag is whatever it was on the
 * day it was put away, and should not be read as present-tense truth.
 */
function statusOf(s) {
  if (s.archived_at) return "archived";
  return s.active ? "active" : "inactive";
}

/** Today, in the local calendar, as yyyy-mm-dd. */
function todayISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`
       + `-${String(d.getDate()).padStart(2, "0")}`;
}

/** "Mar 14, 2013" — short enough for a table, with the year, which matters. */
function fmtBirth(d) {
  if (!d) return "";
  const [y, m, day] = String(d).slice(0, 10).split("-").map(Number);
  if (!y) return "";
  return new Date(y, m - 1, day)
    .toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

// -----------------------------------------------------------------------------
// Comparison
// -----------------------------------------------------------------------------
/**
 * Compare two students by one sort.
 *
 * Blanks sort last whichever way the column runs. Flipping "youngest first" to
 * "oldest first" should not drag the children with no birth date on file from
 * the bottom of the list to the top of it; they are not the oldest students,
 * they are the unknown ones, and they belong at the end either way.
 */
function cmpBy(a, b, key, dir) {
  const spec = SORTS[key];
  if (!spec) return 0;
  const va = spec.value(a);
  const vb = spec.value(b);
  const blankA = va == null || va === "";
  const blankB = vb == null || vb === "";
  if (blankA && blankB) return 0;
  if (blankA) return 1;
  if (blankB) return -1;

  const r = typeof va === "string"
    ? va.localeCompare(vb, undefined, { numeric: true, sensitivity: "base" })
    : (va < vb ? -1 : va > vb ? 1 : 0);
  return dir === "desc" ? -r : r;
}

/** A comparator for one sort stack, with name A → Z always underneath it. */
function sorter(stack) {
  return (a, b) => {
    for (const s of stack) {
      const r = cmpBy(a, b, s.key, s.dir);
      if (r) return r;
    }
    return cmpBy(a, b, "name", "asc")
        || cmpBy(a, b, "family", "asc")
        || String(a.id).localeCompare(String(b.id));
  };
}

// -----------------------------------------------------------------------------
// State, carried in the address bar
//
// So that a view somebody built is bookmarkable, sharable, and survives a
// reload or a trip into a family record and back. The admin who wants "active
// girls, oldest first" every Monday morning should be able to keep that link.
// -----------------------------------------------------------------------------
function readState() {
  const p = new URLSearchParams(location.hash.split("?")[1] ?? "");
  const stack = (p.get("sort") ?? "").split(",").filter(Boolean).map((bit) => {
    const [key, d] = bit.split(":");
    return SORTS[key] ? { key, dir: d === "desc" ? "desc" : "asc" } : null;
  }).filter(Boolean);

  // One key cannot appear twice — a hand-edited link might say so, and two
  // copies of the same sort would give the second one nothing to do.
  const seen = new Set();
  return {
    q: p.get("q") ?? "",
    status: ["active", "inactive", "archived", "all"].includes(p.get("status"))
      ? p.get("status") : "active",
    sex: ["all", "female", "male"].includes(p.get("sex")) ? p.get("sex") : "all",
    ageMin: p.get("amin") ?? "",
    ageMax: p.get("amax") ?? "",
    stack: stack.filter((s) => !seen.has(s.key) && seen.add(s.key)),
  };
}

function writeState(st) {
  const p = new URLSearchParams();
  if (st.q) p.set("q", st.q);
  if (st.status !== "active") p.set("status", st.status);
  if (st.sex !== "all") p.set("sex", st.sex);
  if (st.ageMin !== "") p.set("amin", st.ageMin);
  if (st.ageMax !== "") p.set("amax", st.ageMax);
  if (st.stack.length) p.set("sort", st.stack.map((s) => `${s.key}:${s.dir}`).join(","));
  const qs = p.toString();
  // replaceState rather than assigning location.hash: assigning it fires
  // hashchange, which would send the router round again and rebuild the whole
  // page — losing the cursor in the search box on every keystroke.
  history.replaceState(null, "", `#/students${qs ? `?${qs}` : ""}`);
}

// -----------------------------------------------------------------------------
// The page
// -----------------------------------------------------------------------------
export async function show(app) {
  const students = await api.students();
  const st = readState();
  const today = todayISO();

  // Computed once per load rather than inside the comparator, which would ask
  // the same question a few thousand times over while sorting.
  for (const s of students) s._age = ageAt(s.birth_date, today);

  render(app, `<div class="wrap page studentpage">
    <div class="page-head">
      <div>
        <h1>Students</h1>
        <div class="sub" id="count"></div>
      </div>
      <div class="btn-row">
        <button class="btn btn-sm" id="print">Print</button>
        <button class="btn btn-sm" id="csv">Download this list</button>
      </div>
    </div>

    <!-- Only ever seen on paper. A printed list with no caption is a mystery
         page: six columns of children and nothing saying which children, in
         what order, or when it was run off. -->
    <div class="printhead" id="printhead"></div>

    <div class="card no-print">
      <div class="field" style="margin-bottom:.75rem">
        <input type="search" id="q" value="${esc(st.q)}" autocomplete="off"
               placeholder="Search by student or family name…">
      </div>

      <div class="filterbar">
        <div class="filtergroup">
          <span class="filterlabel">Show</span>
          <div class="btn-row" role="group">
            ${seg("status", [["active", "Active"], ["inactive", "Inactive"],
                             ["archived", "Archived"], ["all", "Everyone"]], st.status)}
          </div>
        </div>

        <div class="filtergroup">
          <span class="filterlabel">Gender</span>
          <div class="btn-row" role="group">
            ${seg("sex", [["all", "Everyone"], ["female", "Girls"], ["male", "Boys"]], st.sex)}
          </div>
        </div>

        <div class="filtergroup">
          <span class="filterlabel">Ages</span>
          <div class="agerange">
            <input type="number" id="amin" min="0" max="25" inputmode="numeric"
                   placeholder="any" value="${esc(st.ageMin)}" aria-label="Youngest age">
            <span class="faint">to</span>
            <input type="number" id="amax" min="0" max="25" inputmode="numeric"
                   placeholder="any" value="${esc(st.ageMax)}" aria-label="Oldest age">
          </div>
        </div>

        <div class="filtergroup">
          <button class="btn btn-sm" id="clear">Clear filters</button>
        </div>
      </div>
    </div>

    <div class="card mt no-print" id="sortpanel"></div>

    <div id="results" class="mt"></div>
  </div>`);

  // ---------------------------------------------------------------------------
  // Drawing
  // ---------------------------------------------------------------------------
  function matching() {
    const t = st.q.trim().toLowerCase();
    const min = st.ageMin === "" ? null : Number(st.ageMin);
    const max = st.ageMax === "" ? null : Number(st.ageMax);

    return students.filter((s) => {
      if (st.status !== "all" && statusOf(s) !== st.status) return false;
      if (st.sex !== "all" && s.sex !== st.sex) return false;
      // An age filter is a question about age, so a child whose age nobody
      // knows cannot answer it and is not included. "Everyone" plus the
      // Birth date column is how you find those children instead.
      if (min != null && (s._age == null || s._age < min)) return false;
      if (max != null && (s._age == null || s._age > max)) return false;
      if (t && !(nameOf(s).toLowerCase().includes(t)
                 || (s.families?.display_name ?? "").toLowerCase().includes(t)
                 || (s.families?.primary_email ?? "").toLowerCase().includes(t))) return false;
      return true;
    }).sort(sorter(st.stack));
  }

  function drawSorts() {
    const unused = Object.keys(SORTS).filter((k) => !st.stack.some((s) => s.key === k));

    render("#sortpanel", `<div class="card-head" style="margin-bottom:.5rem">
        <div>
          <h3>Sort order</h3>
          <div class="small muted">${st.stack.length
            ? "Applied top to bottom. Move a sort up to give it priority."
            : "Nothing stacked, so the list is plain alphabetical by name."}</div>
        </div>
        ${unused.length ? `<select id="addsort" class="addsort">
          <option value="">+ Add a sort…</option>
          ${unused.map((k) => `<option value="${k}">${esc(SORTS[k].label)}</option>`).join("")}
        </select>` : ""}
      </div>

      ${st.stack.length ? `<ol class="sortstack">
        ${st.stack.map((s, i) => `<li class="sortrow">
          <span class="sortrank">${i + 1}</span>
          <span class="sortname">${esc(SORTS[s.key].label)}</span>
          <select class="sortdir" data-i="${i}" aria-label="Direction for ${esc(SORTS[s.key].label)}">
            <option value="asc"  ${s.dir === "asc"  ? "selected" : ""}>${esc(SORTS[s.key].asc)}</option>
            <option value="desc" ${s.dir === "desc" ? "selected" : ""}>${esc(SORTS[s.key].desc)}</option>
          </select>
          <span class="sortmove">
            <button class="btn btn-sm" data-move="up"   data-i="${i}" ${i === 0 ? "disabled" : ""}
                    title="Move up" aria-label="Move ${esc(SORTS[s.key].label)} up">↑</button>
            <button class="btn btn-sm" data-move="down" data-i="${i}"
                    ${i === st.stack.length - 1 ? "disabled" : ""}
                    title="Move down" aria-label="Move ${esc(SORTS[s.key].label)} down">↓</button>
            <button class="btn btn-sm btn-danger" data-drop="${i}"
                    title="Remove" aria-label="Remove the ${esc(SORTS[s.key].label)} sort">×</button>
          </span>
        </li>`).join("")}
      </ol>
      <div class="small faint mt">Then by name, A → Z.</div>` : ""}`);
  }

  // ---------------------------------------------------------------------------
  // The printed caption
  //
  // Everything the screen says through the state of its controls has to be said
  // in words on paper, because none of those controls are printed. A sheet that
  // just lists children, with no note of which children or in what order, is
  // worse than useless at a planning meeting — somebody will read it as the
  // whole program.
  // ---------------------------------------------------------------------------
  function describe() {
    const bits = [{
      active: "Active students", inactive: "Inactive students",
      archived: "Archived students", all: "Every student on record",
    }[st.status]];
    if (st.sex !== "all") bits.push(st.sex === "female" ? "girls only" : "boys only");
    if (st.ageMin !== "" && st.ageMax !== "") bits.push(`ages ${st.ageMin} to ${st.ageMax}`);
    else if (st.ageMin !== "") bits.push(`aged ${st.ageMin} and up`);
    else if (st.ageMax !== "") bits.push(`aged ${st.ageMax} and under`);
    if (st.q.trim()) bits.push(`matching “${st.q.trim()}”`);
    return bits.join(" · ");
  }

  function sortSentence() {
    // Written exactly as the panel writes it on screen, labels and all, so the
    // sheet and the page it came off cannot be read as saying different things.
    const parts = st.stack.map((s) => `${SORTS[s.key].label} — ${SORTS[s.key][s.dir]}`);
    // The standing tiebreaker, unless the reader already sorted by name and
    // would be told the same thing twice.
    if (!st.stack.some((s) => s.key === "name")) parts.push(`Name — ${SORTS.name.asc}`);
    return parts.length === 1
      ? "In alphabetical order by name."
      : `Sorted by ${parts.join("; then ")}.`;
  }

  function drawPrintHead(n) {
    render("#printhead", `<img src="../assets/koinonia-logo.jpg" alt=""
        class="sheet-mark" width="44" height="44">
      <div>
        <h2>Students</h2>
        <div class="printsub">${esc(describe())}</div>
        <div class="printsub">${esc(sortSentence())}</div>
        <div class="printsub">${plural(n, "student", "students")}
          · printed ${esc(fmtDate(today))}</div>
      </div>`);
  }

  function drawTable() {
    const rows = matching();
    const shown = st.status === "all" ? "student" : `${st.status} student`;
    render("#count", `${plural(students.length, "student on record", "students on record")}
      · showing ${rows.length.toLocaleString()}`);
    drawPrintHead(rows.length);

    if (!rows.length) {
      return render("#results", `<div class="empty">
        <h3>No students match</h3>
        <p>${students.length
          ? "Widen a filter, or clear them all."
          : "There are no students on record yet."}</p>
      </div>`);
    }

    render("#results", `<div class="card tablecard" style="padding:0">
      <div class="table-scroll"><table class="studenttable">
        <thead><tr>${COLUMNS.map(([key, label]) => {
          const at = st.stack.findIndex((s) => s.key === key);
          const dir = at >= 0 ? st.stack[at].dir : null;
          return `<th${key === "age" ? ' class="num"' : ""}>
            <button class="sorthead${at >= 0 ? " is-sorted" : ""}" data-sort="${key}"
                    title="Sort by ${esc(SORTS[key].label.toLowerCase())}">
              ${esc(label)}${at >= 0
                ? `<span class="sortmark">${dir === "desc" ? "▼" : "▲"}${
                    st.stack.length > 1 ? at + 1 : ""}</span>` : ""}
            </button></th>`;
        }).join("")}</tr></thead>
        <tbody>${rows.map(rowHTML).join("")}</tbody>
      </table></div>
    </div>
    <div class="small faint mt no-print">Click a column heading to sort by it, or
      to put an existing sort in first place. Click it again to turn it round.
      ${shown === "student" ? "" : `Only ${esc(shown)}s are listed.`}</div>`);
  }

  function rowHTML(s) {
    const status = statusOf(s);
    const badge = { active: "badge-ok", inactive: "badge-warn", archived: "" }[status];
    // Colour never carries anything on its own here — the Gender column says
    // the same thing in words, and a child whose gender is not recorded gets
    // no stripe rather than a third colour nobody would be able to name.
    const tint = s.sex === "female" ? " g-female" : s.sex === "male" ? " g-male" : "";
    return `<tr class="srow${tint}">
      <td>
        <a href="#/families/${esc(s.family_id)}">${esc(nameOf(s)) || "<em>No name</em>"}</a>
        ${s.allergies || s.medical_notes
          ? `<span class="badge badge-danger" title="${esc(
               [s.allergies, s.medical_notes].filter(Boolean).join(" · "))}">Medical</span>` : ""}
      </td>
      <td class="num">${s._age == null
        ? `<span class="faint" title="No birth date on file">—</span>` : s._age}</td>
      <td class="nowrap">${s.birth_date
        ? esc(fmtBirth(s.birth_date))
        : `<span class="faint">no birth date</span>`}</td>
      <td>${s.sex === "female" ? "Girl" : s.sex === "male" ? "Boy"
        : `<span class="faint">not recorded</span>`}</td>
      <td>
        <a href="#/families/${esc(s.family_id)}">${esc(s.families?.display_name ?? "—")}</a>
        ${s.families?.archived_at ? `<span class="badge">Family archived</span>` : ""}
      </td>
      <td><span class="badge ${badge}">${STATUS_LABEL[status]}</span>${
        status === "inactive" && s.inactive_reason
          ? `<div class="tiny faint">${esc(s.inactive_reason)}</div>` : ""}</td>
    </tr>`;
  }

  function redraw() {
    writeState(st);
    drawSorts();
    drawTable();
  }

  // ---------------------------------------------------------------------------
  // Wiring
  // ---------------------------------------------------------------------------
  $("#q").addEventListener("input", debounce((e) => {
    st.q = e.target.value;
    writeState(st);
    drawTable();
  }));

  for (const id of ["amin", "amax"]) {
    $(`#${id}`).addEventListener("input", debounce((e) => {
      st[id === "amin" ? "ageMin" : "ageMax"] = e.target.value;
      writeState(st);
      drawTable();
    }));
  }

  on(app, "change", "input[name='f-status']", (e) => {
    st.status = e.target.value;
    writeState(st);
    drawTable();
  });

  on(app, "change", "input[name='f-sex']", (e) => {
    st.sex = e.target.value;
    writeState(st);
    drawTable();
  });

  $("#clear").addEventListener("click", () => {
    st.q = ""; st.status = "active"; st.sex = "all"; st.ageMin = ""; st.ageMax = "";
    $("#q").value = "";
    $("#amin").value = "";
    $("#amax").value = "";
    const statusBtn = $("input[name='f-status'][value='active']");
    if (statusBtn) statusBtn.checked = true;
    const sexBtn = $("input[name='f-sex'][value='all']");
    if (sexBtn) sexBtn.checked = true;
    redraw();
  });

  // The sort panel is rebuilt on every change, so its own controls are reached
  // by delegation from the page rather than bound to elements that get thrown
  // away.
  on(app, "change", "#addsort", (e) => {
    const key = e.target.value;
    if (!key || !SORTS[key]) return;
    st.stack.push({ key, dir: "asc" });
    redraw();
  });

  on(app, "change", ".sortdir", (e, el) => {
    const i = Number(el.dataset.i);
    if (st.stack[i]) st.stack[i].dir = el.value === "desc" ? "desc" : "asc";
    redraw();
  });

  on(app, "click", "[data-move]", (e, el) => {
    const i = Number(el.dataset.i);
    const to = el.dataset.move === "up" ? i - 1 : i + 1;
    if (to < 0 || to >= st.stack.length) return;
    [st.stack[i], st.stack[to]] = [st.stack[to], st.stack[i]];
    redraw();
  });

  on(app, "click", "[data-drop]", (e, el) => {
    st.stack.splice(Number(el.dataset.drop), 1);
    redraw();
  });

  // A column heading is a shortcut to first place. Clicking one that is already
  // in first place turns it round, which is what every spreadsheet does and so
  // what everyone expects; clicking one further down the stack promotes it,
  // which is the "move sort by age into first position" move without going to
  // the panel to do it.
  on(app, "click", "[data-sort]", (e, el) => {
    const key = el.dataset.sort;
    const at = st.stack.findIndex((s) => s.key === key);
    if (at === 0) {
      st.stack[0].dir = st.stack[0].dir === "asc" ? "desc" : "asc";
    } else if (at > 0) {
      const [moved] = st.stack.splice(at, 1);
      st.stack.unshift(moved);
    } else {
      st.stack.unshift({ key, dir: "asc" });
    }
    redraw();
  });

  $("#print").addEventListener("click", () => window.print());

  $("#csv").addEventListener("click", () => {
    const rows = matching();
    if (!rows.length) return toastErr("Nothing to download — no students match.");
    try {
      downloadCSV(`students-${today}.csv`, [
        ["Student", "Age", "Birthday", "Gender", "Status", "Reason",
         "Family", "Family email", "Family phone",
         "Student email", "Student phone", "Allergies", "Medical notes"],
        ...rows.map((s) => [
          nameOf(s), s._age ?? "", s.birth_date ?? "",
          s.sex === "female" ? "Girl" : s.sex === "male" ? "Boy" : "",
          STATUS_LABEL[statusOf(s)], s.inactive_reason ?? "",
          s.families?.display_name ?? "", s.families?.primary_email ?? "",
          s.families?.primary_phone ?? "",
          s.email ?? "", s.phone ?? "", s.allergies ?? "", s.medical_notes ?? "",
        ]),
      ]);
      toastOk(`${plural(rows.length, "student", "students")} downloaded, in this order.`);
    } catch (err) {
      toastErr(err.message);
    }
  });

  redraw();
}

/** A segmented control: radio buttons wearing the site's pill styling. */
function seg(name, options, current) {
  return options.map(([value, label]) => `<label class="pill">
    <input type="radio" name="f-${name}" value="${esc(value)}"
           ${value === current ? "checked" : ""}>
    <span>${esc(label)}</span>
  </label>`).join("");
}
