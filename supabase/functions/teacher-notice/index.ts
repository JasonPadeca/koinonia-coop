// =============================================================================
// Telling a teacher they have a class (§23, §24, §26).
//
// Being added to a class is the one event in this system that hands a person
// both a job and an account at the same moment, and it used to do it in
// silence. The row went into class_teachers, the teacher pages opened up to
// them, and nothing told them any of it had happened.
//
// POST { action: "send", class_id, teacher_id }
//   Mail that one teacher the particulars of that one class.
//
// Two rules hold this to being a notification rather than a way to send mail
// to arbitrary addresses:
//
//   * The caller must be an active administrator. Reaching this URL proves
//     nothing (§24).
//   * The class_teachers row must already exist. The function will not tell
//     somebody they teach a class they have not been given, which also makes
//     it safe to offer as a "send it again" button.
//
// It deliberately does not create the assignment. That is an ordinary insert
// the browser makes under RLS, and it must not be undone because a mail server
// was briefly unreachable: a teacher who has the class but not the email is a
// phone call, while a teacher who has the email but not the class is a bug
// report. The admin side reports the two outcomes separately.
// =============================================================================

import { json, preflight, requireAdmin, serviceClient } from "../_shared/deps.ts";
import { teacherAssignedEmail, sendEmail } from "../_shared/email.ts";

/** "9:00 – 10:15 AM", or the period's name, or both. */
function whenText(
  period: { display_name?: string | null; period_number?: number | null;
            start_time?: string | null; end_time?: string | null } | null,
): string | null {
  if (!period) return null;
  const name = period.display_name
    || (period.period_number != null ? `Period ${period.period_number}` : null);
  const times = timeRange(period.start_time, period.end_time);
  return [name, times].filter(Boolean).join(", ") || null;
}

/** "9:00 AM – 10:15 AM" from two `HH:MM:SS` times. */
function timeRange(a?: string | null, b?: string | null): string | null {
  const one = clock(a);
  const two = clock(b);
  if (one && two) return `${one} – ${two}`;
  return one ?? two ?? null;
}

function clock(t?: string | null): string | null {
  if (!t) return null;
  const [h, m] = String(t).split(":").map(Number);
  if (Number.isNaN(h)) return null;
  const suffix = h < 12 ? "AM" : "PM";
  const hour = h % 12 === 0 ? 12 : h % 12;
  return `${hour}:${String(m ?? 0).padStart(2, "0")} ${suffix}`;
}

/** "Ages 11–14", "Girls · Ages 12 and up", or nothing worth printing. */
function ageText(c: {
  sex_requirement?: string | null; age_min?: number | null; age_max?: number | null;
}): string | null {
  const bits: string[] = [];
  if (c.sex_requirement === "female") bits.push("Girls");
  if (c.sex_requirement === "male") bits.push("Boys");
  if (c.age_min != null && c.age_max != null) bits.push(`Ages ${c.age_min}–${c.age_max}`);
  else if (c.age_min != null) bits.push(`Ages ${c.age_min} and up`);
  else if (c.age_max != null) bits.push(`Ages ${c.age_max} and under`);
  return bits.join(" · ") || null;
}

/** A date-only column as "September 3, 2026", in the co-op's own time zone. */
function longDate(d: string | null | undefined, tz: string): string | null {
  if (!d) return null;
  const [y, m, day] = String(d).slice(0, 10).split("-").map(Number);
  if (!y) return null;
  try {
    // Noon UTC, not midnight: a date-only value rendered in a western time zone
    // from midnight comes out as the day before.
    return new Date(Date.UTC(y, m - 1, day, 12)).toLocaleDateString("en-US", {
      timeZone: tz, month: "long", day: "numeric", year: "numeric",
    });
  } catch {
    return new Date(Date.UTC(y, m - 1, day, 12)).toLocaleDateString("en-US", {
      month: "long", day: "numeric", year: "numeric",
    });
  }
}

Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;

  const db = serviceClient();
  const admin = await requireAdmin(req, db);
  if (!admin) return json(req, { ok: false, error: "Not authorised" }, 403);

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { body = {}; }

  if (String(body.action ?? "send") !== "send") {
    return json(req, { ok: false, error: "Unknown action" }, 400);
  }

  const classId = String(body.class_id ?? "");
  const teacherId = String(body.teacher_id ?? "");
  if (!classId || !teacherId) {
    return json(req, { ok: false, error: "A class and a teacher are required" }, 400);
  }

  // The assignment must exist. This is what keeps the function a notification
  // about something that happened rather than a mail gun pointed at any
  // address in the teachers table.
  const { data: link } = await db.from("class_teachers")
    .select("id").eq("class_id", classId).eq("teacher_id", teacherId).maybeSingle();
  if (!link) {
    return json(req, { ok: false,
      error: "That teacher is not assigned to that class." }, 409);
  }

  const { data: teacher } = await db.from("teachers")
    .select("id, email, display_name, active").eq("id", teacherId).maybeSingle();
  if (!teacher?.email) {
    return json(req, { ok: false, error: "That teacher has no email address." }, 400);
  }

  const { data: cls } = await db.from("classes")
    .select(`id, name, location, age_min, age_max, sex_requirement,
             periods(display_name, period_number, start_time, end_time),
             semesters(name, class_start_date)`)
    .eq("id", classId).maybeSingle();
  if (!cls) return json(req, { ok: false, error: "No such class." }, 404);

  const { data: s } = await db.from("settings").select("*").eq("id", 1).single();
  const tz = s?.timezone || "America/Chicago";

  // Supabase returns an embedded one-to-one as an object, but the generated
  // types say it may be an array; normalise rather than trusting either.
  const period = Array.isArray(cls.periods) ? cls.periods[0] : cls.periods;
  const semester = Array.isArray(cls.semesters) ? cls.semesters[0] : cls.semesters;

  const email = teacherAssignedEmail({
    programName: s?.program_name ?? "Homeschool Co-op",
    // Their own name if we have it. Falling back to the address is better than
    // "Hello ," and better than inventing "Teacher".
    teacherName: teacher.display_name || teacher.email,
    className: cls.name,
    semesterName: semester?.name ?? "this semester",
    whenText: whenText(period ?? null),
    location: cls.location,
    ages: ageText(cls),
    startsOn: longDate(semester?.class_start_date, tz),
    teacherUrl: s?.teacher_base_url || null,
  });

  const result = await sendEmail(db, { ...email, to: teacher.email,
                                       toName: teacher.display_name ?? undefined });

  // Logged either way. "Did she ever actually get told?" is the question this
  // record exists to answer, and a failure is the more useful half of it.
  // Not awaited for its result: a failed note about a sent email must not turn
  // a successful send into an error at the caller. write_audit cannot see who
  // is calling (service_role carries no admin JWT), so the actor is named here.
  await db.rpc("write_audit", {
    p_action: result.ok ? "teacher_notified" : "teacher_notify_failed",
    p_entity_type: "class",
    p_entity_id: classId,
    p_details: {
      teacher_id: teacherId,
      email: teacher.email,
      class_name: cls.name,
      error: result.ok ? null : (result.error ?? null),
    },
    p_actor_label: admin.display_name || admin.email,
  });

  return result.ok
    ? json(req, { ok: true, sent_to: teacher.email })
    : json(req, { ok: false, error: result.error ?? "Could not send" }, 502);
});
