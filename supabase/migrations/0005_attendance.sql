-- DOU-test 2.0 pilot — журнал посещаемости
-- Занятия по датам, статусы явки и матрица «студенты × занятия».
-- Один RPC-вызов собирает матрицу для экрана и экспорта.

-- ---------------------------------------------------------------------------
-- Тип
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_type where typname = 'attendance_status') then
    execute 'create type public.attendance_status as enum (''present'', ''late'', ''absent'', ''excused'', ''sick'')';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Таблицы
-- ---------------------------------------------------------------------------
create table if not exists public.lessons (
  id           uuid primary key default gen_random_uuid(),
  group_id     uuid not null references public.groups (id) on delete cascade,
  lesson_date  date not null,
  topic        text not null default '',
  created_by   uuid references auth.users (id) on delete set null,
  created_at   timestamptz not null default now(),
  unique (group_id, lesson_date)
);

create table if not exists public.attendance (
  lesson_id   uuid not null references public.lessons (id) on delete cascade,
  student_id  uuid not null references auth.users (id) on delete cascade,
  status      public.attendance_status not null,
  note        text not null default '',
  marked_by   uuid references auth.users (id) on delete set null,
  marked_at   timestamptz not null default now(),
  primary key (lesson_id, student_id)
);

create index if not exists lessons_group_date_idx
  on public.lessons (group_id, lesson_date desc);
create index if not exists attendance_student_idx
  on public.attendance (student_id);

alter table public.lessons    enable row level security;
alter table public.attendance enable row level security;

revoke all on public.lessons, public.attendance from anon, authenticated;

-- ---------------------------------------------------------------------------
-- Занятия (преподаватель)
-- ---------------------------------------------------------------------------
create or replace function public.lesson_save(
  p_lesson_id uuid,
  p_group_id uuid,
  p_date date,
  p_topic text
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_id uuid := p_lesson_id;
  v_topic text := btrim(coalesce(p_topic, ''));
begin
  if not (public.is_group_teacher(p_group_id) or public.is_admin()) then
    raise exception 'Недостаточно прав';
  end if;

  if p_date is null then
    raise exception 'Укажите дату занятия';
  end if;

  if p_date < date '2000-01-01' or p_date > date '2100-12-31' then
    raise exception 'Дата вне допустимого диапазона';
  end if;

  if char_length(v_topic) > 200 then
    raise exception 'Тема занятия слишком длинная';
  end if;

  if v_id is null then
    if exists (
      select 1 from public.lessons l
      where l.group_id = p_group_id and l.lesson_date = p_date
    ) then
      raise exception 'Занятие на эту дату уже есть';
    end if;

    insert into public.lessons (group_id, lesson_date, topic, created_by)
    values (p_group_id, p_date, v_topic, auth.uid())
    returning id into v_id;
  else
    if exists (
      select 1 from public.lessons l
      where l.group_id = p_group_id and l.lesson_date = p_date and l.id <> v_id
    ) then
      raise exception 'Занятие на эту дату уже есть';
    end if;

    update public.lessons
       set lesson_date = p_date,
           topic = v_topic
     where id = v_id and group_id = p_group_id;

    if not found then
      raise exception 'Занятие не найдено';
    end if;
  end if;

  return v_id;
end $$;

create or replace function public.lesson_delete(p_lesson_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_group uuid;
begin
  select l.group_id into v_group from public.lessons l where l.id = p_lesson_id;

  if v_group is null then
    raise exception 'Занятие не найдено';
  end if;

  if not (public.is_group_teacher(v_group) or public.is_admin()) then
    raise exception 'Недостаточно прав';
  end if;

  delete from public.lessons where id = p_lesson_id;
end $$;

-- ---------------------------------------------------------------------------
-- Отметки
-- ---------------------------------------------------------------------------
create or replace function public.attendance_set(
  p_lesson_id uuid,
  p_student_id uuid,
  p_status public.attendance_status
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_group uuid;
begin
  select l.group_id into v_group from public.lessons l where l.id = p_lesson_id;

  if v_group is null then
    raise exception 'Занятие не найдено';
  end if;

  if not (public.is_group_teacher(v_group) or public.is_admin()) then
    raise exception 'Недостаточно прав';
  end if;

  if not exists (
    select 1 from public.group_members gm
    where gm.group_id = v_group and gm.user_id = p_student_id and gm.status = 'active'
  ) then
    raise exception 'Учащийся не состоит в этой группе';
  end if;

  if p_status is null then
    delete from public.attendance
     where lesson_id = p_lesson_id and student_id = p_student_id;
    return;
  end if;

  insert into public.attendance (lesson_id, student_id, status, marked_by)
  values (p_lesson_id, p_student_id, p_status, auth.uid())
  on conflict (lesson_id, student_id) do update
    set status = excluded.status,
        marked_by = excluded.marked_by,
        marked_at = now();
end $$;

create or replace function public.attendance_fill(
  p_lesson_id uuid,
  p_status public.attendance_status
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_group uuid;
begin
  select l.group_id into v_group from public.lessons l where l.id = p_lesson_id;

  if v_group is null then
    raise exception 'Занятие не найдено';
  end if;

  if not (public.is_group_teacher(v_group) or public.is_admin()) then
    raise exception 'Недостаточно прав';
  end if;

  if p_status is null then
    raise exception 'Укажите статус';
  end if;

  insert into public.attendance (lesson_id, student_id, status, marked_by)
  select p_lesson_id, gm.user_id, p_status, auth.uid()
    from public.group_members gm
   where gm.group_id = v_group and gm.status = 'active'
  on conflict (lesson_id, student_id) do update
    set status = excluded.status,
        marked_by = excluded.marked_by,
        marked_at = now();
end $$;

-- ---------------------------------------------------------------------------
-- Матрица посещаемости (преподаватель)
-- ---------------------------------------------------------------------------
create or replace function public.attendance_matrix(p_group_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_name text;
  v_result jsonb;
begin
  if not (public.is_group_teacher(p_group_id) or public.is_admin()) then
    raise exception 'Недостаточно прав';
  end if;

  select g.name into v_name from public.groups g where g.id = p_group_id;

  if v_name is null then
    raise exception 'Группа не найдена';
  end if;

  with lessons as (
    select l.id,
           l.lesson_date,
           l.topic,
           (select count(*)::int
              from public.attendance a
             where a.lesson_id = l.id and a.status in ('present', 'late')) as present_count,
           (select count(*)::int
              from public.attendance a
             where a.lesson_id = l.id and a.status in ('absent', 'excused', 'sick')) as absent_count
      from public.lessons l
     where l.group_id = p_group_id
  ),
  students as (
    select gm.user_id,
           coalesce(p.full_name, '') as full_name,
           p.email
      from public.group_members gm
      left join public.profiles p on p.id = gm.user_id
     where gm.group_id = p_group_id
       and gm.status = 'active'
  ),
  marks as (
    select a.lesson_id, a.student_id, a.status
      from public.attendance a
     where a.lesson_id in (select id from lessons)
  )
  select jsonb_build_object(
    'group_id', p_group_id,
    'group_name', v_name,
    'lessons', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', l.id,
               'lesson_date', l.lesson_date,
               'topic', l.topic,
               'present_count', l.present_count,
               'absent_count', l.absent_count
             ) order by l.lesson_date desc)
        from lessons l
    ), '[]'::jsonb),
    'students', coalesce((
      select jsonb_agg(jsonb_build_object(
               'user_id', s.user_id,
               'full_name', s.full_name,
               'email', s.email,
               'statuses', (
                 select coalesce(jsonb_agg(jsonb_build_object(
                          'lesson_id', m.lesson_id,
                          'status', m.status
                        ) order by l.lesson_date desc), '[]'::jsonb)
                   from marks m
                   join lessons l on l.id = m.lesson_id
                  where m.student_id = s.user_id
               ),
               'totals', jsonb_build_object(
                 'present', (select count(*)::int from marks m
                              where m.student_id = s.user_id and m.status = 'present'),
                 'late',    (select count(*)::int from marks m
                              where m.student_id = s.user_id and m.status = 'late'),
                 'absent',  (select count(*)::int from marks m
                              where m.student_id = s.user_id and m.status = 'absent'),
                 'excused', (select count(*)::int from marks m
                              where m.student_id = s.user_id and m.status = 'excused'),
                 'sick',    (select count(*)::int from marks m
                              where m.student_id = s.user_id and m.status = 'sick')
               )
             ) order by lower(s.full_name), s.email)
        from students s
    ), '[]'::jsonb)
  ) into v_result;

  return v_result;
end $$;

-- ---------------------------------------------------------------------------
-- Посещаемость учащегося
-- ---------------------------------------------------------------------------
create or replace function public.my_attendance()
returns table (
  lesson_id uuid,
  group_name text,
  lesson_date date,
  topic text,
  status public.attendance_status
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select l.id, g.name, l.lesson_date, l.topic, a.status
    from public.attendance a
    join public.lessons l on l.id = a.lesson_id
    join public.groups g on g.id = l.group_id
   where a.student_id = auth.uid()
   order by l.lesson_date desc;
$$;

-- ---------------------------------------------------------------------------
-- Права
-- ---------------------------------------------------------------------------
revoke all on function public.lesson_save(uuid, uuid, date, text) from public, anon;
revoke all on function public.lesson_delete(uuid) from public, anon;
revoke all on function public.attendance_set(uuid, uuid, public.attendance_status) from public, anon;
revoke all on function public.attendance_fill(uuid, public.attendance_status) from public, anon;
revoke all on function public.attendance_matrix(uuid) from public, anon;
revoke all on function public.my_attendance() from public, anon;

grant execute on function public.lesson_save(uuid, uuid, date, text) to authenticated;
grant execute on function public.lesson_delete(uuid) to authenticated;
grant execute on function public.attendance_set(uuid, uuid, public.attendance_status) to authenticated;
grant execute on function public.attendance_fill(uuid, public.attendance_status) to authenticated;
grant execute on function public.attendance_matrix(uuid) to authenticated;
grant execute on function public.my_attendance() to authenticated;
