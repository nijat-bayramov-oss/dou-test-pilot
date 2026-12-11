-- DOU-test 2.0 pilot — расписание занятий
-- Занятие остаётся одной сущностью с журналом посещаемости: дата, тема и
-- добавленные здесь время/аудитория сразу видны в журнале.
-- Одно занятие на дату — осознанное ограничение пилота.

-- ---------------------------------------------------------------------------
-- 1. Поля занятия
-- ---------------------------------------------------------------------------
alter table public.lessons add column if not exists starts_at time;
alter table public.lessons add column if not exists room text not null default '';

-- ---------------------------------------------------------------------------
-- 2. Сохранение занятия: дата, время, тема, аудитория
-- ---------------------------------------------------------------------------
drop function if exists public.lesson_save(uuid, uuid, date, text);

create function public.lesson_save(
  p_lesson_id uuid,
  p_group_id uuid,
  p_date date,
  p_topic text,
  p_start_time time,
  p_room text
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_id uuid := p_lesson_id;
  v_topic text := btrim(coalesce(p_topic, ''));
  v_room text := btrim(coalesce(p_room, ''));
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

  if char_length(v_room) > 120 then
    raise exception 'Аудитория слишком длинная';
  end if;

  if v_id is null then
    if exists (
      select 1 from public.lessons l
      where l.group_id = p_group_id and l.lesson_date = p_date
    ) then
      raise exception 'Занятие на эту дату уже есть';
    end if;

    insert into public.lessons (group_id, lesson_date, starts_at, topic, room, created_by)
    values (p_group_id, p_date, p_start_time, v_topic, v_room, auth.uid())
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
           starts_at = p_start_time,
           topic = v_topic,
           room = v_room
     where id = v_id and group_id = p_group_id;

    if not found then
      raise exception 'Занятие не найдено';
    end if;
  end if;

  return v_id;
end $$;

-- ---------------------------------------------------------------------------
-- 3. Занятия группы (преподаватель)
-- ---------------------------------------------------------------------------
create or replace function public.group_lessons(p_group_id uuid)
returns table (
  id uuid,
  lesson_date date,
  starts_at time,
  topic text,
  room text
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if not (public.is_group_teacher(p_group_id) or public.is_admin()) then
    raise exception 'Недостаточно прав';
  end if;

  return query
    select l.id, l.lesson_date, l.starts_at, l.topic, l.room
    from public.lessons l
    where l.group_id = p_group_id
    order by l.lesson_date, l.starts_at nulls last;
end $$;

-- ---------------------------------------------------------------------------
-- 4. Расписание учащегося по всем его группам
-- ---------------------------------------------------------------------------
create or replace function public.my_schedule()
returns table (
  lesson_id uuid,
  group_id uuid,
  group_name text,
  lesson_date date,
  starts_at time,
  topic text,
  room text
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select l.id, g.id, g.name, l.lesson_date, l.starts_at, l.topic, l.room
    from public.lessons l
    join public.groups g on g.id = l.group_id
    join public.group_members gm
      on gm.group_id = l.group_id
     and gm.user_id = auth.uid()
     and gm.status = 'active'
   order by l.lesson_date, l.starts_at nulls last;
$$;

-- ---------------------------------------------------------------------------
-- 5. Журнал: показываем время и аудиторию рядом с датой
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
           l.starts_at,
           l.topic,
           l.room,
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
               'starts_at', l.starts_at,
               'topic', l.topic,
               'room', l.room,
               'present_count', l.present_count,
               'absent_count', l.absent_count
             ) order by l.lesson_date desc, l.starts_at desc nulls last)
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
-- 6. Права
-- ---------------------------------------------------------------------------
revoke all on function public.lesson_save(uuid, uuid, date, text, time, text) from public, anon;
revoke all on function public.group_lessons(uuid) from public, anon;
revoke all on function public.my_schedule() from public, anon;
revoke all on function public.attendance_matrix(uuid) from public, anon;

grant execute on function public.lesson_save(uuid, uuid, date, text, time, text) to authenticated;
grant execute on function public.group_lessons(uuid) to authenticated;
grant execute on function public.my_schedule() to authenticated;
grant execute on function public.attendance_matrix(uuid) to authenticated;
