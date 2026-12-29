-- =============================================================================
-- 0043_teacher_class_age_message.sql
-- Check the age range before writing, not after.
--
-- 0042 compared the ages on the row it had just written, so a teacher who put
-- the minimum above the maximum met the table's own check constraint first
-- and was told: new row for relation "classes" violates check constraint
-- "age_range_ordered". Nothing was saved — the constraint did its job — but
-- that sentence is for us, not for a parent teaching a sewing class.
--
-- Computing the merged ages before the update gets there first, and says
-- which two numbers are the problem.
-- =============================================================================

select public.migration_guard('0043', '0042');

create or replace function public.teacher_update_class(
  p_class_id uuid,
  p_patch    jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  -- Mirrors CLASS_COLUMNS in assets/class-fields.js. A column that is not
  -- in this list cannot be written here at all, whatever the browser sends.
  c_allowed constant text[] := array[
    'name', 'teacher_name', 'location', 'description',
    'prerequisites', 'materials', 'class_fees',
    'capacity', 'adult_helper_limit',
    'age_min', 'age_max', 'sex_requirement', 'option_number'];
  c_long    constant text[] := array['description', 'prerequisites',
                                     'materials', 'class_fees'];
  c_short   constant text[] := array['name', 'teacher_name', 'location'];
  c_ints    constant text[] := array['capacity', 'adult_helper_limit',
                                     'age_min', 'age_max', 'option_number'];
  v_teacher public.teachers;
  v_class   public.classes;
  v_new     public.classes;
  v_bad     text[];
  v_amin    int;
  v_amax    int;
  v_diff    jsonb;
  k         text;
  v_txt     text;
begin
  if p_patch is null or jsonb_typeof(p_patch) <> 'object' then
    raise exception 'Nothing to save' using errcode = '22023';
  end if;

  select * into v_teacher
    from public.teachers where id = public.current_teacher_id();

  if v_teacher.id is null then
    raise exception 'Not authorised' using errcode = '42501';
  end if;

  if not (p_class_id = any (public.current_taught_class_ids())) then
    raise exception 'That is not one of your classes' using errcode = '42501';
  end if;

  select * into v_class from public.classes where id = p_class_id;

  if v_class.archived_at is not null then
    raise exception 'That class has been cancelled — ask the office'
      using errcode = '42501';
  end if;

  -- Anything not on the list is refused by name rather than ignored. A field
  -- that silently does nothing is worse than one that says no.
  select array_agg(key) into v_bad
    from jsonb_object_keys(p_patch) as t(key)
   where t.key <> all (c_allowed);

  if v_bad is not null then
    raise exception 'Not yours to change: %', array_to_string(v_bad, ', ')
      using errcode = '42501';
  end if;

  -- ---- shape of what was sent -----------------------------------------
  foreach k in array c_ints loop
    if p_patch ? k then
      v_txt := nullif(btrim(coalesce(p_patch ->> k, '')), '');
      if v_txt is not null and v_txt !~ '^[0-9]{1,6}$' then
        raise exception '% must be a whole number', k using errcode = '22023';
      end if;
    end if;
  end loop;

  foreach k in array c_long loop
    if length(nullif(btrim(coalesce(p_patch ->> k, '')), '')) > 4000 then
      raise exception '% is too long — the limit is 4000 characters', k
        using errcode = '22001';
    end if;
  end loop;

  foreach k in array c_short loop
    if length(nullif(btrim(coalesce(p_patch ->> k, '')), '')) > 200 then
      raise exception '% is too long — the limit is 200 characters', k
        using errcode = '22001';
    end if;
  end loop;

  if p_patch ? 'name'
     and nullif(btrim(coalesce(p_patch ->> 'name', '')), '') is null then
    raise exception 'A class needs a name' using errcode = '23514';
  end if;

  if p_patch ? 'sex_requirement'
     and coalesce(p_patch ->> 'sex_requirement', 'any')
         not in ('any', 'female', 'male') then
    raise exception 'Open to must be anyone, girls only or boys only'
      using errcode = '23514';
  end if;

  v_amin := case when p_patch ? 'age_min'
              then nullif(btrim(coalesce(p_patch ->> 'age_min','')),'')::int
              else v_class.age_min end;
  v_amax := case when p_patch ? 'age_max'
              then nullif(btrim(coalesce(p_patch ->> 'age_max','')),'')::int
              else v_class.age_max end;

  if v_amin is not null and v_amax is not null and v_amin > v_amax then
    raise exception 'The minimum age (%) is above the maximum age (%)',
      v_amin, v_amax using errcode = '23514';
  end if;

  -- ---- the write -------------------------------------------------------
  -- Written out rather than assembled as dynamic SQL: thirteen named columns
  -- that can be read and checked, instead of a string that has to be trusted.
  update public.classes set
    name = case when p_patch ? 'name'
                then btrim(p_patch ->> 'name') else name end,
    teacher_name = case when p_patch ? 'teacher_name'
                then nullif(btrim(coalesce(p_patch ->> 'teacher_name','')),'')
                else teacher_name end,
    location = case when p_patch ? 'location'
                then nullif(btrim(coalesce(p_patch ->> 'location','')),'')
                else location end,
    description = case when p_patch ? 'description'
                then nullif(btrim(coalesce(p_patch ->> 'description','')),'')
                else description end,
    prerequisites = case when p_patch ? 'prerequisites'
                then nullif(btrim(coalesce(p_patch ->> 'prerequisites','')),'')
                else prerequisites end,
    materials = case when p_patch ? 'materials'
                then nullif(btrim(coalesce(p_patch ->> 'materials','')),'')
                else materials end,
    class_fees = case when p_patch ? 'class_fees'
                then nullif(btrim(coalesce(p_patch ->> 'class_fees','')),'')
                else class_fees end,
    capacity = case when p_patch ? 'capacity'
                then nullif(btrim(coalesce(p_patch ->> 'capacity','')),'')::int
                else capacity end,
    adult_helper_limit = case when p_patch ? 'adult_helper_limit'
                then nullif(btrim(coalesce(p_patch ->> 'adult_helper_limit','')),'')::int
                else adult_helper_limit end,
    age_min = case when p_patch ? 'age_min'
                then nullif(btrim(coalesce(p_patch ->> 'age_min','')),'')::int
                else age_min end,
    age_max = case when p_patch ? 'age_max'
                then nullif(btrim(coalesce(p_patch ->> 'age_max','')),'')::int
                else age_max end,
    sex_requirement = case when p_patch ? 'sex_requirement'
                then coalesce(nullif(btrim(coalesce(p_patch ->> 'sex_requirement','')),''), 'any')
                else sex_requirement end,
    option_number = case when p_patch ? 'option_number'
                then nullif(btrim(coalesce(p_patch ->> 'option_number','')),'')::int
                else option_number end,
    updated_at = now()
  where id = p_class_id
  returning * into v_new;

  -- ---- what actually moved ---------------------------------------------
  select jsonb_object_agg(key, jsonb_build_object('old', was, 'now', now_))
    into v_diff
    from (select key,
                 to_jsonb(v_class) -> key as was,
                 to_jsonb(v_new)   -> key as now_
            from unnest(c_allowed) as t(key)) d
   where was is distinct from now_;

  if v_diff is null then
    return jsonb_build_object('ok', true, 'unchanged', true);
  end if;

  perform public.write_audit(
    p_action      => 'class_edited_by_teacher',
    p_entity_type => 'class',
    p_entity_id   => p_class_id,
    p_details     => jsonb_build_object('class_name', v_class.name,
                                        'teacher_id', v_teacher.id,
                                        'changed', v_diff),
    p_actor_type  => 'teacher',
    p_actor_label => coalesce(v_teacher.display_name, v_teacher.email));

  return jsonb_build_object('ok', true, 'unchanged', false,
                            'changed', v_diff);
end;
$$;

revoke execute on function public.teacher_update_class(uuid, jsonb)
  from public, anon;
grant execute on function public.teacher_update_class(uuid, jsonb)
  to authenticated;

select public.record_migration('0043');
