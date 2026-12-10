-- =============================================================================
-- 0038_community_helpers.sql
-- Adults who help, but are not parents in the program.
--
-- The adult-helper machinery in 0034 hangs entirely off parents.id, and
-- parents.family_id is not null, so the only people who could be placed in a
-- class were adults attached to an enrolled family. That is most of them and
-- it is not all of them: a grandmother who comes every week, a church member
-- who runs the woodwork table, somebody's uncle who is known to everybody and
-- has no child here. The co-op has always had these people. The database had
-- nowhere to put them, so they were placed in somebody's head.
--
-- This is the same answer 0017 gave for teachers, for the same reason, and it
-- is worth repeating: these people stand alone rather than being bolted to a
-- family record, because inventing a one-person family to hold a helper puts
-- a fake family in the family list, in the counts, and in every export.
--
-- What they are NOT: they have no sign-in, no portal, no interest form, and no
-- access to anything. A community helper is a name an administrator places in
-- a class. If one of them should be able to see a roster, they are a teacher,
-- and that table already exists.
-- =============================================================================

select public.migration_guard('0038', '0037');

create table if not exists public.community_helpers (
  id          uuid primary key default gen_random_uuid(),
  first_name  text not null,
  last_name   text,
  email       text,
  phone       text,
  active      boolean not null default true,
  notes       text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

comment on table public.community_helpers is
  'Adults who help in classes but are not parents of enrolled children and not '
  'teachers. No sign-in and no access: an administrator places them by hand.';

create index if not exists community_helpers_name_idx
  on public.community_helpers (lower(first_name), lower(last_name));

drop trigger if exists community_helpers_touch on public.community_helpers;
create trigger community_helpers_touch before update on public.community_helpers
  for each row execute function public.touch_updated_at();

alter table public.community_helpers enable row level security;

create policy admin_all on public.community_helpers
  for all to authenticated
  using (public.is_active_admin()) with check (public.is_active_admin());

grant select on public.community_helpers to authenticated;
grant all    on public.community_helpers to service_role;

-- =============================================================================
-- A placement is now of one person, who is one of two kinds.
--
-- Two nullable columns and a check, rather than a shared "people" table that
-- parents would also have to be dragged into. Parents are the overwhelming
-- majority and everything else in the system already keys on parents.id;
-- rehoming that to buy tidiness here would be a large change to working code
-- in exchange for nothing a user could see.
-- =============================================================================
alter table public.class_adult_helpers
  alter column parent_id drop not null;

alter table public.class_adult_helpers
  add column if not exists community_helper_id uuid
    references public.community_helpers(id) on delete cascade;

alter table public.class_adult_helpers
  drop constraint if exists class_adult_helpers_one_person;
alter table public.class_adult_helpers
  add constraint class_adult_helpers_one_person
    check (num_nonnulls(parent_id, community_helper_id) = 1);

-- The table's own unique(parent_id, …) constraints do not reach these rows:
-- their parent_id is null, and null is distinct from null, so one person could
-- be placed in two classes in the same hour. Same rule, stated for this column.
create unique index if not exists class_adult_helpers_community_period_key
  on public.class_adult_helpers (community_helper_id, period_id)
  where community_helper_id is not null;

create unique index if not exists class_adult_helpers_community_class_key
  on public.class_adult_helpers (community_helper_id, class_id)
  where community_helper_id is not null;

create index if not exists class_adult_helpers_community_idx
  on public.class_adult_helpers (community_helper_id);

-- =============================================================================
-- Placing somebody — one implementation, two doors.
--
-- The capacity rule and the one-class-per-period rule are properties of the
-- class and the hour, not of what kind of person is being placed, so they are
-- written once. assign_adult_helper keeps its existing signature so the
-- browser's existing call is untouched.
-- =============================================================================
create or replace function public.place_helper(
  p_class_id  uuid,
  p_parent_id uuid,
  p_helper_id uuid,
  p_note      text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_class public.classes;
  v_have  int;
begin
  if not public.is_active_admin() then
    raise exception 'Not authorized';
  end if;

  if num_nonnulls(p_parent_id, p_helper_id) <> 1 then
    return jsonb_build_object('ok', false, 'error', 'no_person');
  end if;

  select * into v_class from public.classes where id = p_class_id;
  if v_class.id is null then
    return jsonb_build_object('ok', false, 'error', 'no_such_class');
  end if;

  select count(*) into v_have from public.class_adult_helpers
   where class_id = p_class_id;

  if v_have >= v_class.adult_helper_limit then
    return jsonb_build_object('ok', false, 'error', 'class_full',
      'wanted', v_class.adult_helper_limit, 'have', v_have);
  end if;

  -- One class per period. Replacing rather than refusing: choosing a different
  -- class in the same period is a correction, not a mistake.
  delete from public.class_adult_helpers
   where period_id = v_class.period_id
     and ((p_parent_id is not null and parent_id = p_parent_id)
       or (p_helper_id is not null and community_helper_id = p_helper_id));

  insert into public.class_adult_helpers
    (parent_id, community_helper_id, class_id, semester_id, period_id, note, assigned_by)
  values (p_parent_id, p_helper_id, p_class_id, v_class.semester_id, v_class.period_id,
          nullif(trim(coalesce(p_note, '')), ''), public.current_admin_id());

  perform public.write_audit('adult_helper_assigned', 'class', p_class_id,
    jsonb_build_object('parent_id', p_parent_id, 'community_helper_id', p_helper_id));

  return jsonb_build_object('ok', true);
end;
$$;

create or replace function public.assign_adult_helper(
  p_parent_id uuid,
  p_class_id  uuid,
  p_note      text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  return public.place_helper(p_class_id, p_parent_id, null, p_note);
end;
$$;

create or replace function public.assign_community_helper(
  p_helper_id uuid,
  p_class_id  uuid,
  p_note      text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  return public.place_helper(p_class_id, null, p_helper_id, p_note);
end;
$$;

create or replace function public.remove_community_helper(
  p_helper_id uuid,
  p_period_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_active_admin() then
    raise exception 'Not authorized';
  end if;

  delete from public.class_adult_helpers
   where community_helper_id = p_helper_id and period_id = p_period_id;

  perform public.write_audit('adult_helper_removed', 'community_helper', p_helper_id,
    jsonb_build_object('period_id', p_period_id));

  return jsonb_build_object('ok', true);
end;
$$;

revoke execute on function public.place_helper(uuid, uuid, uuid, text) from public, anon, authenticated;
revoke execute on function public.assign_community_helper(uuid, uuid, text) from public, anon;
revoke execute on function public.remove_community_helper(uuid, uuid) from public, anon;
grant  execute on function public.assign_community_helper(uuid, uuid, text) to authenticated;
grant  execute on function public.remove_community_helper(uuid, uuid) to authenticated;

-- =============================================================================
-- Who is helping with one class — now both kinds.
--
-- "family" carries the word that tells the reader which kind each one is, so a
-- printed or glanced-at list never leaves somebody wondering why one helper has
-- no family beside their name.
-- =============================================================================
create or replace function public.class_adult_helper_list(p_class_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare v_class public.classes;
begin
  if not (public.is_active_admin() or public.is_teacher()) then
    raise exception 'Not authorized';
  end if;

  select * into v_class from public.classes where id = p_class_id;
  if v_class.id is null then
    return jsonb_build_object('ok', false, 'error', 'no_such_class');
  end if;

  return jsonb_build_object(
    'ok', true,
    'wanted', v_class.adult_helper_limit,
    'helpers', coalesce((
      select jsonb_agg(h order by h ->> 'name')
        from (
          select jsonb_build_object(
                   'id', ah.id, 'kind', 'parent', 'parent_id', pa.id,
                   'name', trim(pa.first_name || ' ' || coalesce(pa.last_name, '')),
                   'family', f.display_name,
                   'email', pa.email, 'phone', pa.phone,
                   'note', ah.note) as h
            from public.class_adult_helpers ah
            join public.parents pa  on pa.id = ah.parent_id
            join public.families f  on f.id  = pa.family_id
           where ah.class_id = p_class_id
          union all
          select jsonb_build_object(
                   'id', ah.id, 'kind', 'community', 'helper_id', ch.id,
                   'name', trim(ch.first_name || ' ' || coalesce(ch.last_name, '')),
                   'family', 'Not a co-op family',
                   'email', ch.email, 'phone', ch.phone,
                   'note', ah.note)
            from public.class_adult_helpers ah
            join public.community_helpers ch on ch.id = ah.community_helper_id
           where ah.class_id = p_class_id
        ) listed), '[]'::jsonb));
end;
$$;

-- =============================================================================
-- The board gains a second list.
--
-- Deliberately a separate key rather than being mixed into "parents". Half of
-- what the board says about a parent — replied to the email, offered these
-- classes — is meaningless for somebody who was never sent the email and has
-- no way to answer it, and a row that reads "No reply yet" about a woman who
-- was added by hand this morning is a lie the screen tells itself.
-- =============================================================================
create or replace function public.helper_board(p_semester_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public.is_active_admin() then
    raise exception 'Not authorized';
  end if;

  return jsonb_build_object(
    'ok', true,
    'target', (select helper_target from public.settings where id = 1),
    'periods', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', pe.id, 'name', pe.display_name,
               'classes', coalesce((
                 select jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name)
                        order by c.option_number, c.name)
                   from public.classes c
                  where c.period_id = pe.id and c.archived_at is null), '[]'::jsonb))
             order by pe.sort_order, pe.period_number)
        from public.periods pe
       where pe.semester_id = p_semester_id and pe.archived_at is null), '[]'::jsonb),

    'parents', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', pa.id,
               'name', trim(pa.first_name || ' ' || coalesce(pa.last_name, '')),
               'family', f.display_name,
               'email', pa.email,
               'replied', exists (select 1 from public.helper_note hn
                                   where hn.parent_id = pa.id and hn.semester_id = p_semester_id),
               'note', (select hn.note from public.helper_note hn
                         where hn.parent_id = pa.id and hn.semester_id = p_semester_id),
               'wants', coalesce((
                 select jsonb_agg(jsonb_build_object('class_id', c.id, 'class', c.name,
                                                     'period_id', c.period_id)
                        order by c.name)
                   from public.helper_interest hi
                   join public.classes c on c.id = hi.class_id
                  where hi.parent_id = pa.id and hi.semester_id = p_semester_id), '[]'::jsonb),
               'assigned', coalesce((
                 select jsonb_object_agg(ah.period_id::text, jsonb_build_object(
                          'id', ah.id, 'class_id', ah.class_id, 'class', c.name))
                   from public.class_adult_helpers ah
                   join public.classes c on c.id = ah.class_id
                  where ah.parent_id = pa.id and ah.semester_id = p_semester_id), '{}'::jsonb))
             order by f.display_name, pa.sort_order, pa.first_name)
        from public.parents pa
        join public.families f on f.id = pa.family_id
       where f.archived_at is null), '[]'::jsonb),

    -- Adults from outside the enrolled families. Same shape as a parent so one
    -- renderer draws both, minus the two fields that only mean something to
    -- somebody who was sent the interest form.
    'others', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', ch.id,
               'name', trim(ch.first_name || ' ' || coalesce(ch.last_name, '')),
               'email', ch.email,
               'phone', ch.phone,
               'note', ch.notes,
               'assigned', coalesce((
                 select jsonb_object_agg(ah.period_id::text, jsonb_build_object(
                          'id', ah.id, 'class_id', ah.class_id, 'class', c.name))
                   from public.class_adult_helpers ah
                   join public.classes c on c.id = ah.class_id
                  where ah.community_helper_id = ch.id
                    and ah.semester_id = p_semester_id), '{}'::jsonb))
             order by ch.first_name, ch.last_name)
        from public.community_helpers ch
       where ch.active), '[]'::jsonb),

    -- Unchanged from 0034, copied across verbatim: create or replace takes the
    -- whole body, and this half of the board is not what is changing.
    'classes', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', c.id, 'name', c.name,
               'period', pe.display_name, 'period_id', pe.id,
               'period_sort', coalesce(pe.sort_order, pe.period_number),
               'helpers_wanted', c.adult_helper_limit,
               'helpers_have', (select count(*) from public.class_adult_helpers ah
                                 where ah.class_id = c.id),
               'student_capacity', c.capacity,
               'students_taken', (select count(*) from public.registrations r
                                   where r.class_id = c.id and r.status = 'registered'))
             order by coalesce(pe.sort_order, pe.period_number), c.option_number, c.name)
        from public.classes c
        join public.periods pe on pe.id = c.period_id
       where c.semester_id = p_semester_id and c.archived_at is null), '[]'::jsonb)
  );
end;
$$;

select public.record_migration('0038');
