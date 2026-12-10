-- =============================================================================
-- 0040_class_fees_materials.sql
-- "What it costs" and "what to bring."
--
-- Two more free-text notes alongside prerequisites (0039), carried the same
-- way and shown in the same places. They were the other two things living at
-- the end of a description, or in somebody's memory: the $15 for clay, the
-- sewing machine the child is expected to turn up with.
--
-- class_fees is text, not money. The co-op writes things like "$15, payable
-- to the teacher on the first day" and "free, but bring your own supplies",
-- and a numeric column would force that into a figure that then needs a
-- sentence beside it anyway. Nothing here is charged, tracked or totalled;
-- it is a note to a parent, and the money changes hands off the system.
-- =============================================================================

select public.migration_guard('0040', '0039');

alter table public.classes
  add column if not exists class_fees text,
  add column if not exists materials  text;

comment on column public.classes.class_fees is
  'Free text shown to families and teachers: what the class costs, in the '
  'co-op''s own words. Not a charge and not tracked — no money moves here.';

comment on column public.classes.materials is
  'Free text shown to families and teachers: what to bring or buy.';

-- -----------------------------------------------------------------------------
-- Into the three payloads, beside the prerequisites key 0039 added. Rewritten
-- from what is live rather than retyped, for the reasons given there, and
-- each replacement asserts it changed exactly one thing.
-- -----------------------------------------------------------------------------
do $$
declare
  r      record;
  src    text;
  before text;
  after  text;
  specs  text[][] := array[
    ['family_class_view',            'v_class'],
    ['teacher_class_view',           'v_class'],
    ['family_registration_payload',  'c']
  ];
  i int;
  n int;
begin
  for i in 1 .. array_length(specs, 1) loop
    before := format('''prerequisites'', %s.prerequisites,', specs[i][2]);
    after  := format('''prerequisites'', %1$s.prerequisites, ''materials'', %1$s.materials, '
                     '''class_fees'', %1$s.class_fees,', specs[i][2]);

    for r in
      select p.oid, pg_get_functiondef(p.oid) as def
        from pg_proc p
        join pg_namespace n2 on n2.oid = p.pronamespace
       where n2.nspname = 'public' and p.proname = specs[i][1]
    loop
      src := r.def;

      if position(after in src) > 0 then
        continue;                      -- already done; a re-run changes nothing
      end if;

      n := (length(src) - length(replace(src, before, ''))) / length(before);
      if n <> 1 then
        raise exception 'Expected one prerequisites key in %, found %', specs[i][1], n;
      end if;

      execute replace(src, before, after);
    end loop;
  end loop;
end;
$$;

-- -----------------------------------------------------------------------------
-- Prove it took.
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
     and not (pg_get_functiondef(p.oid) like '%class_fees%'
          and pg_get_functiondef(p.oid) like '%materials%');

  if missing is not null then
    raise exception 'fees/materials did not reach: %', missing;
  end if;
end;
$$;

select public.record_migration('0040');
