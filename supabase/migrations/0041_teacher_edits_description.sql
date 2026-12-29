-- =============================================================================
-- 0041_teacher_edits_description.sql
-- A teacher may rewrite the description of a class they teach.
--
-- Until now the description was the registrar's to write, which meant the one
-- person who actually knows what happens in the room had to email somebody to
-- fix a sentence about their own class. This gives them the pen.
--
-- Through a function rather than an UPDATE policy on classes, deliberately.
-- Row-level security chooses ROWS, not COLUMNS: a policy saying "a teacher may
-- update a class they teach" would let that teacher change its capacity, its
-- age limits, which period it falls in, which semester it belongs to, or set
-- archived_at and cancel it. Column grants can narrow that, but they are
-- invisible from the policy and the next person to add a column has to know
-- to think about them. A function that writes one named column cannot grow
-- that hole by accident.
--
-- What it does not do: the name, the times, the room, the capacity, the age
-- range, prerequisites, materials and fees are all still the office's. A
-- teacher editing the fee for their own class is a different decision from
-- editing their own description, and nobody has asked for it.
-- =============================================================================

select public.migration_guard('0041', '0040');

-- -----------------------------------------------------------------------------
-- The audit log has only ever recorded admins, families and the system acting.
-- A teacher is now a fourth kind of actor that can change something.
-- -----------------------------------------------------------------------------
alter table public.audit_log
  drop constraint if exists audit_log_actor_type_check;

alter table public.audit_log
  add constraint audit_log_actor_type_check
  check (actor_type in ('admin', 'family', 'teacher', 'system'));

-- -----------------------------------------------------------------------------
-- The one write a teacher gets.
-- -----------------------------------------------------------------------------
create or replace function public.teacher_set_class_description(
  p_class_id    uuid,
  p_description text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_teacher public.teachers;
  v_class   public.classes;
  v_new     text := nullif(btrim(coalesce(p_description, '')), '');
  v_old     text;
begin
  select * into v_teacher
    from public.teachers
   where id = public.current_teacher_id();

  if v_teacher.id is null then
    raise exception 'Not authorised' using errcode = '42501';
  end if;

  -- Their own class, and only theirs. current_taught_class_ids() is the same
  -- list the read policy uses, so a teacher can edit exactly what they can see.
  if not (p_class_id = any (public.current_taught_class_ids())) then
    raise exception 'That is not one of your classes' using errcode = '42501';
  end if;

  select * into v_class from public.classes where id = p_class_id;

  if v_class.archived_at is not null then
    raise exception 'That class has been cancelled — ask the office'
      using errcode = '42501';
  end if;

  -- A bound, because this is the first text a non-administrator can put into
  -- the class catalogue, and it is read on the sign-up page by every family.
  -- Long enough that nobody writing in good faith will meet it.
  if length(v_new) > 4000 then
    raise exception 'That description is too long — % characters, and the limit is 4000',
      length(v_new) using errcode = '22001';
  end if;

  v_old := v_class.description;

  if v_old is not distinct from v_new then
    return jsonb_build_object('ok', true, 'unchanged', true,
                              'description', v_new);
  end if;

  update public.classes
     set description = v_new,
         updated_at  = now()
   where id = p_class_id;

  -- Both halves recorded. The office needs to be able to see what a sentence
  -- on the sign-up page used to say and who changed it.
  perform public.write_audit(
    p_action      => 'class_description_edited',
    p_entity_type => 'class',
    p_entity_id   => p_class_id,
    p_details     => jsonb_build_object(
                       'class_name', v_class.name,
                       'teacher_id', v_teacher.id,
                       'old', v_old,
                       'new', v_new),
    p_actor_type  => 'teacher',
    p_actor_label => coalesce(v_teacher.display_name, v_teacher.email));

  return jsonb_build_object('ok', true, 'unchanged', false,
                            'description', v_new);
end;
$$;

revoke execute on function public.teacher_set_class_description(uuid, text)
  from public, anon;
grant execute on function public.teacher_set_class_description(uuid, text)
  to authenticated;

select public.record_migration('0041');
