-- =============================================================================
-- 0037_teacher_notice.sql
-- Telling a teacher they have been given a class.
--
-- Until now, being made the teacher of a class was silent. An administrator
-- added somebody in the class page, a row appeared in class_teachers, and the
-- person themselves found out when somebody mentioned it in the car park. They
-- can sign in and see the class the moment the row exists, but nothing ever
-- told them there was anything to sign in and look at.
--
-- The notice itself is sent by the teacher-notice Edge Function, which needs
-- somewhere to send them. It has only ever known one address for this site,
-- registration_base_url, and that one points families at /register/ — exactly
-- the wrong place for a teacher, who has no invitation token and would land on
-- a page asking for one.
--
-- So: a second address, for the teacher side. Seeded from the first, because
-- the two are siblings under the same site root and asking an administrator to
-- type a URL they have already typed once is how a field ends up blank.
-- =============================================================================

select public.migration_guard('0037', '0036');

alter table public.settings
  add column if not exists teacher_base_url text;

comment on column public.settings.teacher_base_url is
  'Where a teacher signs in — this site''s /coop/teacher/ page. Used in the '
  'notice sent when somebody is given a class. Blank simply leaves the link '
  'out of that email rather than guessing at one.';

-- Derive it once, here, where the result can be read and corrected in Settings
-- afterwards — rather than guessing at it inside the function on every send.
-- Replaces the last path segment: ".../register/" becomes ".../teacher/".
update public.settings
   set teacher_base_url = regexp_replace(registration_base_url, '[^/]+/?$', 'teacher/')
 where id = 1
   and teacher_base_url is null
   and registration_base_url is not null
   and registration_base_url <> '';

select public.record_migration('0037');
