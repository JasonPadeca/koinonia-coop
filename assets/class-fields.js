// =============================================================================
// What a class is.
//
// One definition of the form, used by the office on the Semesters screen and
// by a teacher editing their own class. Two copies would drift, and the drift
// would show up as a teacher who cannot set the thing the office can see —
// or worse, a field that quietly means something different on one screen.
//
// Not in here, deliberately: which semester and which period the class falls
// in, and whether it is cancelled. Those are not fields on this form for the
// office either — moving a class between hours and cancelling it are separate
// controls, because they ripple out into the timetable, the rosters and the
// helper board rather than just describing the class.
// =============================================================================

/** The sex requirement, as it is stored and as it reads on screen. */
export const SEX_OPTIONS = [
  { value: "any", label: "Anyone" },
  { value: "female", label: "Girls only" },
  { value: "male", label: "Boys only" },
];

/**
 * Every column on a class that a form may write, in the order they appear.
 * The database's allowlist for a teacher is built from this same order, so a
 * field added here and nowhere else is simply not saveable rather than
 * saveable by the wrong person.
 */
export const CLASS_COLUMNS = [
  "name", "teacher_name", "location", "description",
  "prerequisites", "materials", "class_fees",
  "capacity", "adult_helper_limit",
  "age_min", "age_max", "sex_requirement", "option_number",
];

/**
 * The fields for formDialog().
 *
 * @param {object|null} existing  The class being edited, or null to add one.
 * @param {object} opts
 * @param {number} opts.nextOption  Default order for a new class.
 * @param {boolean} opts.terse      Drop the hints aimed at the office. A
 *   teacher editing one class they already know does not need to be told
 *   what "Location" means; the office, setting up twenty-three of them in a
 *   row, sometimes does.
 */
export function classFields(existing, { nextOption = 1, terse = false } = {}) {
  const hint = (text) => (terse ? undefined : text);
  return [
    { name: "name", label: "Class name", value: existing?.name, required: true },
    { name: "teacher_name", label: "Teacher", value: existing?.teacher_name,
      placeholder: "Jane Smith",
      hint: hint("Free text — \"Jane Smith & Bob Jones\" is fine.") },
    { name: "location", label: "Location", value: existing?.location,
      placeholder: "Fellowship Hall",
      hint: hint("Where the class meets. Appears on the printed roster.") },
    { name: "description", label: "Description", type: "textarea",
      value: existing?.description,
      hint: "Families see this on the class sign-up page." },
    // No hints on these three. The labels say what they are, and a
    // paragraph of explanation under each box was three paragraphs of
    // noise between the description and the capacity.
    { name: "prerequisites", label: "Prerequisites", type: "textarea",
      value: existing?.prerequisites },
    { name: "materials", label: "Materials", type: "textarea",
      value: existing?.materials },
    { name: "class_fees", label: "Class fees", type: "textarea",
      value: existing?.class_fees },
    { name: "capacity", label: "Capacity", type: "number", min: 0,
      value: existing?.capacity,
      hint: hint("Leave blank for no limit. Enforced by the database, not the browser.") },
    { name: "adult_helper_limit", label: "Adult helpers wanted", type: "number", min: 0,
      value: existing?.adult_helper_limit ?? 2,
      hint: hint("How many parents this class needs. Shown as 1/2 on the class page, "
               + "and the Class Helpers screen will not place more than this.") },
    { name: "age_min", label: "Minimum age", type: "number", min: 0,
      value: existing?.age_min,
      hint: hint("Age on the semester's first class day. Blank means no minimum.") },
    { name: "age_max", label: "Maximum age", type: "number", min: 0,
      value: existing?.age_max },
    { name: "sex_requirement", label: "Open to", type: "select",
      value: existing?.sex_requirement ?? "any", options: SEX_OPTIONS },
    { name: "option_number", label: "Order in period", type: "number", min: 1,
      value: existing?.option_number ?? nextOption },
  ];
}
