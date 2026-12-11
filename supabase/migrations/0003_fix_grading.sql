-- DOU-test 2.0 pilot — исправления после первого прогона
-- 1) проверка ответов брала весь объект {question_id, value} вместо значения;
-- 2) попытки и заявки пропадали, если у пользователя не было строки профиля;
-- 3) профили и роли дозаполняются для всех, кто зарегистрировался раньше триггера.

-- ---------------------------------------------------------------------------
-- 1. Профили и роли для уже существующих пользователей
-- ---------------------------------------------------------------------------
insert into public.profiles (id, email, full_name)
select u.id, u.email, coalesce(u.raw_user_meta_data ->> 'full_name', '')
from auth.users u
left join public.profiles p on p.id = u.id
where p.id is null
on conflict (id) do nothing;

insert into public.members (user_id, role)
select u.id, 'student'
from auth.users u
left join public.members m on m.user_id = u.id
where m.user_id is null
on conflict (user_id) do nothing;

-- ---------------------------------------------------------------------------
-- 2. Единая проверка ответа
-- ---------------------------------------------------------------------------
create or replace function public.answer_is_correct(
  p_kind public.question_kind,
  p_correct jsonb,
  p_answer jsonb
)
returns boolean
language sql
immutable
set search_path = public, pg_temp
as $$
  select case
    when p_answer is null or p_answer = 'null'::jsonb then false
    when p_kind = 'single' then p_answer = p_correct
    when p_kind = 'multiple' then
      case
        when jsonb_typeof(p_answer) <> 'array' then false
        else
          (select coalesce(jsonb_agg(distinct (e #>> '{}')::int order by (e #>> '{}')::int), '[]'::jsonb)
             from jsonb_array_elements(p_answer) e
            where jsonb_typeof(e) = 'number')
          =
          (select coalesce(jsonb_agg(distinct (e #>> '{}')::int order by (e #>> '{}')::int), '[]'::jsonb)
             from jsonb_array_elements(p_correct) e)
      end
    else
      lower(btrim(p_answer #>> '{}')) = lower(btrim(p_correct #>> '{}'))
  end;
$$;

revoke all on function public.answer_is_correct(public.question_kind, jsonb, jsonb)
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. Сдача попытки с корректным извлечением значения
-- ---------------------------------------------------------------------------
create or replace function public.submit_attempt(p_attempt_id uuid, p_answers jsonb)
returns table (score int, max_score int)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_attempt public.attempts%rowtype;
  v_q public.exam_questions%rowtype;
  v_elem jsonb;
  v_value jsonb;
  v_ok boolean;
  v_awarded int;
  v_score int := 0;
  v_max int := 0;
begin
  select * into v_attempt from public.attempts a where a.id = p_attempt_id for update;

  if v_attempt.id is null then
    raise exception 'Попытка не найдена';
  end if;

  if v_attempt.student_id <> auth.uid() then
    raise exception 'Недостаточно прав';
  end if;

  if v_attempt.status <> 'in_progress' then
    raise exception 'Попытка уже завершена';
  end if;

  for v_q in
    select * from public.exam_questions q
     where q.exam_id = v_attempt.exam_id
     order by q.sort_order
  loop
    v_elem := null;
    v_value := null;
    v_awarded := 0;
    v_max := v_max + v_q.points;

    select t.elem into v_elem
      from jsonb_array_elements(coalesce(p_answers, '[]'::jsonb)) as t(elem)
     where (t.elem ->> 'question_id') = v_q.id::text
     limit 1;

    if v_elem is not null and jsonb_typeof(v_elem) = 'object' then
      v_value := v_elem -> 'value';
    else
      v_value := v_elem;
    end if;

    v_ok := public.answer_is_correct(v_q.kind, v_q.correct, v_value);

    if v_ok then
      v_awarded := v_q.points;
      v_score := v_score + v_awarded;
    end if;

    insert into public.attempt_answers (attempt_id, exam_question_id, answer, awarded, is_correct)
    values (p_attempt_id, v_q.id, v_value, v_awarded, v_ok)
    on conflict (attempt_id, exam_question_id) do update
      set answer = excluded.answer,
          awarded = excluded.awarded,
          is_correct = excluded.is_correct;
  end loop;

  update public.attempts
     set status = 'submitted',
         submitted_at = now(),
         score = v_score,
         max_score = v_max
   where id = p_attempt_id;

  return query select v_score, v_max;
end $$;

-- ---------------------------------------------------------------------------
-- 4. Лечение уже сохранённых ответов и пересчёт баллов
-- ---------------------------------------------------------------------------
update public.attempt_answers
   set answer = answer -> 'value'
 where jsonb_typeof(answer) = 'object'
   and answer ? 'value';

update public.attempt_answers aa
   set awarded = case when public.answer_is_correct(q.kind, q.correct, aa.answer) then q.points else 0 end,
       is_correct = public.answer_is_correct(q.kind, q.correct, aa.answer)
  from public.exam_questions q
 where q.id = aa.exam_question_id;

update public.attempts a
   set score = coalesce((select sum(aa.awarded) from public.attempt_answers aa where aa.attempt_id = a.id), 0),
       max_score = coalesce(
         (select sum(q.points) from public.exam_questions q where q.exam_id = a.exam_id), 0
       )
 where a.status = 'submitted';

-- ---------------------------------------------------------------------------
-- 5. Видимость данных преподавателю без жёсткой связи с профилем
-- ---------------------------------------------------------------------------
create or replace function public.pending_requests()
returns table (
  id uuid,
  proposed_name text,
  target_group_id uuid,
  created_at timestamptz,
  student_id uuid,
  student_name text,
  student_email text
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.is_staff() then
    raise exception 'Недостаточно прав';
  end if;

  return query
    select r.id, r.proposed_name, r.target_group_id, r.created_at,
           r.user_id, p.full_name, p.email
    from public.group_requests r
    left join public.profiles p on p.id = r.user_id
    where r.status = 'pending'
    order by r.created_at;
end $$;

create or replace function public.exam_attempts(p_exam_id uuid)
returns table (
  attempt_id uuid,
  student_id uuid,
  student_name text,
  student_email text,
  attempt_no int,
  status public.attempt_status,
  score int,
  max_score int,
  started_at timestamptz,
  submitted_at timestamptz
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_group uuid;
begin
  select e.group_id into v_group from public.exams e where e.id = p_exam_id;

  if v_group is null then
    raise exception 'Экзамен не найден';
  end if;

  if not (public.is_group_teacher(v_group) or public.is_admin()) then
    raise exception 'Недостаточно прав';
  end if;

  return query
    select a.id, a.student_id, p.full_name, p.email, a.attempt_no, a.status,
           a.score, a.max_score, a.started_at, a.submitted_at
    from public.attempts a
    left join public.profiles p on p.id = a.student_id
    where a.exam_id = p_exam_id
    order by a.started_at desc;
end $$;

create or replace function public.group_members_list(p_group_id uuid)
returns table (
  user_id uuid,
  full_name text,
  email text,
  joined_at timestamptz,
  status public.membership_status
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
    select gm.user_id, p.full_name, p.email, gm.joined_at, gm.status
    from public.group_members gm
    left join public.profiles p on p.id = gm.user_id
    where gm.group_id = p_group_id
    order by lower(coalesce(p.full_name, '')), p.email;
end $$;

create or replace function public.members_list()
returns table (
  user_id uuid,
  full_name text,
  email text,
  role public.member_role,
  created_at timestamptz
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.is_admin() then
    raise exception 'Недостаточно прав';
  end if;

  return query
    select m.user_id, p.full_name, p.email, m.role, m.created_at
    from public.members m
    left join public.profiles p on p.id = m.user_id
    order by m.role, lower(coalesce(p.full_name, '')), p.email;
end $$;
