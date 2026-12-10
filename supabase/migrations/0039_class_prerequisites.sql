-- =============================================================================
-- 0039_class_prerequisites.sql
-- "What a child needs before they can take this."
--
-- The description says what a class is. This says what it asks of the child
-- beforehand, which is a different question and was being answered in the
-- wrong place — crammed into the end of a description, or not written down at
-- all and remembered by whoever set the class up.
--
-- Deliberately free text, and deliberately not enforced. Age and sex are
-- checked by the database because they are facts the database holds. "Has a
-- ten foot arm", "must be able to read music", "bring your own machine" are
-- things only a parent can judge, and a system that tried to decide them
-- would be wrong more often than the parent is.
--
-- It rides alongside the description everywhere the description already goes:
-- the sign-up page where a parent is choosing, the class card in the portal,
-- and the class page in the office.
-- =============================================================================

select public.migration_guard('0039', '0038');

alter table public.classes
  add column if not exists prerequisites text;

comment on column public.classes.prerequisites is
  'Free text shown to families beside the description: what a child needs '
  'before taking the class. Never enforced — age_min/age_max/sex_requirement '
  'are the only requirements the database checks.';

-- -----------------------------------------------------------------------------
-- Carry it into the three payloads that already carry the description.
--
-- Rewritten from what is actually live rather than retyped here. These
-- functions are long, two of them have been replaced more than once, and
-- copying a body into a migration to add one key is how a function quietly
-- loses an unrelated fix somebody made last month. Each replacement below
-- asserts that it changed exactly one thing.
-- -----------------------------------------------------------------------------
do $$
declare
  r      record;
  src    text;
  before text;
  after  text;
  specs  text[][] := array[
    ['family_class_view',
     '''description'', v_class.description,',
     '''description'', v_class.description, ''prerequisites'', v_class.prerequisites,'],
    ['teacher_class_view',
     '''description'', v_class.description,',
     '''description'', v_class.description, ''prerequisites'', v_class.prerequisites,'],
    -- The class one only. This function also emits a semester description,
    -- and semesters have no prerequisites.
    ['family_registration_payload',
     '''id'', c.id, ''name'', c.name, ''description'', c.description,',
     '''id'', c.id, ''name'', c.name, ''description'', c.description, ''prerequisites'', c.prerequisites,']
  ];
  i int;
begin
  for i in 1 .. array_length(specs, 1) loop
    before := specs[i][2];
    after  := specs[i][3];

    for r in
      select p.oid, pg_get_functiondef(p.oid) as def
        from pg_proc p
        join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = specs[i][1]
    loop
      src := r.def;

      -- Already done (a re-run), so leave it exactly as it is.
      if position(after in src) > 0 then
        continue;
      end if;

      if (length(src) - length(replace(src, before, ''))) / length(before) <> 1 then
        raise exception
          'Expected one occurrence of the description key in %, found %',
          specs[i][1],
          (length(src) - length(replace(src, before, ''))) / length(before);
      end if;

      execute replace(src, before, after);
    end loop;
  end loop;
end;
$$;

-- -----------------------------------------------------------------------------
-- Prove it took, rather than trusting that it did.
-- -----------------------------------------------------------------------------
do $$
declare
  missing text;
begin
  select string_agg(p.proname, ', ')
    into missing
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname in ('family_class_view', 'teacher_class_view',
                       'family_registration_payload')
     and pg_get_functiondef(p.oid) not like '%prerequisites%';

  if missing is not null then
    raise exception 'prerequisites did not reach: %', missing;
  end if;
end;
$$;

select public.record_migration('0039');
