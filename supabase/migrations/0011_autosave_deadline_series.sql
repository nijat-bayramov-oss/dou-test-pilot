-- DOU-test 2.0 pilot — черновики ответов, защита дедлайна и серии занятий
-- 1) ответы учащегося сохраняются на сервере по мере ввода;
-- 2) при возврате к попытке ответы и таймер продолжаются;
-- 3) после дедлайна (+10 секунд на сеть) новые ответы не принимаются:
--    работа закрывается по черновикам, сохранённым до истечения времени;
-- 4) преподаватель может создать серию занятий «каждую неделю по ...».

-- ---------------------------------------------------------------------------
-- 1. Серверное сохранение ответа-черновика
-- ---------------------------------------------------------------------------
create or replace function public.save_attempt_answer(
  p_attempt_id uuid,
  p_question_id uuid,
  p_value jsonb
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_attempt public.attempts%rowtype;
  v_group uuid;
  v_value jsonb := p_value;
begin
  if auth.uid() is null then
    raise exception 'Требуется вход';
  end if;

  select * into v_attempt
    from public.attempts a
   where a.id = p_attempt_id
   for update;

  if v_attempt.id is null then
    raise exception 'Попытка не найдена';
  end if;

  if v_attempt.student_id <> auth.uid() then
    raise exception 'Недостаточно прав';
  end if;

  if v_attempt.status <> 'in_progress' then
    raise exception 'Попытка уже завершена';
  end if;

  if v_attempt.deadline_at is not null
     and now() > v_attempt.deadline_at + interval '3 seconds' then
    raise exception 'Время на работу истекло';
  end if;

  select e.group_id into v_group from public.exams e where e.id = v_attempt.exam_id;

  if not exists (
    select 1 from public.group_members gm
    where gm.group_id = v_group
      and gm.user_id = auth.uid()
      and gm.status = 'active'
  ) then
    raise exception 'Вы не состоите в группе этого экзамена';
  end if;

  if not exists (
    select 1 from public.exam_questions q
    where q.id = p_question_id and q.exam_id = v_attempt.exam_id
  ) then
    raise exception 'Вопрос не относится к этой работе';
  end if;

  if v_value is null
     or v_value = 'null'::jsonb
     or (jsonb_typeof(v_value) = 'string' and btrim(v_value #>> '{}') = '')
     or (jsonb_typeof(v_value) = 'array' and jsonb_array_length(v_value) = 0) then
    delete from public.attempt_answers
     where attempt_id = p_attempt_id and exam_question_id = p_question_id;
  else
    insert into public.attempt_answers (attempt_id, exam_question_id, answer, awarded, is_correct)
    values (p_attempt_id, p_question_id, v_value, 0, false)
    on conflict (attempt_id, exam_question_id) do update
      set answer = excluded.answer,
          awarded = 0,
          is_correct = false;
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 2. Вопросы попытки вместе с сохранёнными черновиками
-- ---------------------------------------------------------------------------
drop function if exists public.attempt_questions(uuid);

create function public.attempt_questions(p_attempt_id uuid)
returns table (
  id uuid,
  sort_order int,
  kind public.question_kind,
  prompt text,
  options jsonb,
  points int,
  saved_answer jsonb
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_exam uuid;
  v_student uuid;
  v_status public.attempt_status;
begin
  select a.exam_id, a.student_id, a.status into v_exam, v_student, v_status
    from public.attempts a
   where a.id = p_attempt_id;

  if v_exam is null then
    raise exception 'Попытка не найдена';
  end if;

  if v_student <> auth.uid() then
    raise exception 'Недостаточно прав';
  end if;

  if v_status <> 'in_progress' then
    raise exception 'Попытка уже завершена';
  end if;

  return query
    select q.id, q.sort_order, q.kind, q.prompt, q.options, q.points, aa.answer
      from public.exam_questions q
      left join public.attempt_answers aa
        on aa.attempt_id = p_attempt_id and aa.exam_question_id = q.id
     where q.exam_id = v_exam
     order by q.sort_order;
end $$;

-- ---------------------------------------------------------------------------
-- 3. Сдача попытки с защитой дедлайна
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
  v_value jsonb;
  v_payload jsonb;
  v_draft jsonb;
  v_late boolean;
  v_ans_norm jsonb;
  v_corr_norm jsonb;
  v_ok boolean;
  v_awarded int;
  v_score int := 0;
  v_max int := 0;
  v_group uuid;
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

  select e.group_id into v_group from public.exams e where e.id = v_attempt.exam_id;

  if not exists (
    select 1 from public.group_members gm
    where gm.group_id = v_group
      and gm.user_id = auth.uid()
      and gm.status = 'active'
  ) then
    raise exception 'Вы не состоите в группе этого экзамена';
  end if;

  -- Небольшой запас на сеть: если браузер отправил работу в момент нуля
  -- таймера, ответы ещё принимаются. Позже — только сохранённые черновики.
  v_late := v_attempt.deadline_at is not null
            and now() > v_attempt.deadline_at + interval '10 seconds';

  for v_q in
    select * from public.exam_questions q
     where q.exam_id = v_attempt.exam_id
     order by q.sort_order
  loop
    v_value := null;
    v_payload := null;
    v_draft := null;
    v_ok := false;
    v_awarded := 0;
    v_max := v_max + v_q.points;

    if not v_late then
      select e.value into v_payload
        from jsonb_array_elements(coalesce(p_answers, '[]'::jsonb)) e
       where (e.value ->> 'question_id')::uuid = v_q.id
       limit 1;
    end if;

    if v_payload is not null and v_payload <> 'null'::jsonb then
      v_value := v_payload;
    else
      select aa.answer into v_draft
        from public.attempt_answers aa
       where aa.attempt_id = p_attempt_id and aa.exam_question_id = v_q.id;
      v_value := v_draft;
    end if;

    if v_value is not null and v_value <> 'null'::jsonb then
      if v_q.kind = 'single' then
        v_ok := (v_value = v_q.correct);
      elsif v_q.kind = 'multiple' then
        if jsonb_typeof(v_value) = 'array' then
          select coalesce(jsonb_agg(distinct (e #>> '{}')::int order by (e #>> '{}')::int), '[]'::jsonb)
            into v_ans_norm
            from jsonb_array_elements(v_value) e
           where jsonb_typeof(e) = 'number';

          select coalesce(jsonb_agg(distinct (e #>> '{}')::int order by (e #>> '{}')::int), '[]'::jsonb)
            into v_corr_norm
            from jsonb_array_elements(v_q.correct) e;

          v_ok := v_ans_norm = v_corr_norm and v_ans_norm <> '[]'::jsonb;
        end if;
      else
        v_ok := lower(btrim(v_value #>> '{}')) = lower(btrim(v_q.correct #>> '{}'));
      end if;
    end if;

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
-- 4. Серия занятий: каждую неделю в тот же день недели
-- ---------------------------------------------------------------------------
create or replace function public.lesson_series_create(
  p_group_id uuid,
  p_date date,
  p_topic text,
  p_start_time time,
  p_room text,
  p_until date
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_topic text := btrim(coalesce(p_topic, ''));
  v_room text := btrim(coalesce(p_room, ''));
  v_date date := p_date;
  v_created int := 0;
  v_skipped int := 0;
  v_weeks int;
begin
  if not (public.is_group_teacher(p_group_id) or public.is_admin()) then
    raise exception 'Недостаточно прав';
  end if;

  if p_date is null or p_until is null then
    raise exception 'Укажите дату первого занятия и дату окончания';
  end if;

  if p_date < date '2000-01-01' or p_until > date '2100-12-31' then
    raise exception 'Дата вне допустимого диапазона';
  end if;

  if p_until < p_date then
    raise exception 'Дата окончания раньше даты первого занятия';
  end if;

  if char_length(v_topic) > 200 then
    raise exception 'Тема занятия слишком длинная';
  end if;

  if char_length(v_room) > 120 then
    raise exception 'Аудитория слишком длинная';
  end if;

  v_weeks := floor((p_until - p_date) / 7.0)::int + 1;

  if v_weeks > 60 then
    raise exception 'Слишком много занятий в серии: не больше 60 (примерно учебный год)';
  end if;

  while v_date <= p_until loop
    if exists (
      select 1 from public.lessons l
       where l.group_id = p_group_id
         and l.lesson_date = v_date
         and l.starts_at is not distinct from p_start_time
         and lower(btrim(l.topic)) = lower(v_topic)
    ) then
      v_skipped := v_skipped + 1;
    else
      insert into public.lessons (group_id, lesson_date, starts_at, topic, room, created_by)
      values (p_group_id, v_date, p_start_time, v_topic, v_room, auth.uid());
      v_created := v_created + 1;
    end if;

    v_date := v_date + 7;
  end loop;

  return jsonb_build_object('created', v_created, 'skipped', v_skipped);
end $$;

-- ---------------------------------------------------------------------------
-- 5. Права
-- ---------------------------------------------------------------------------
revoke all on function public.save_attempt_answer(uuid, uuid, jsonb) from public, anon;
revoke all on function public.attempt_questions(uuid) from public, anon;
revoke all on function public.submit_attempt(uuid, jsonb) from public, anon;
revoke all on function public.lesson_series_create(uuid, date, text, time, text, date) from public, anon;

grant execute on function public.save_attempt_answer(uuid, uuid, jsonb) to authenticated;
grant execute on function public.attempt_questions(uuid) to authenticated;
grant execute on function public.submit_attempt(uuid, jsonb) to authenticated;
grant execute on function public.lesson_series_create(uuid, date, text, time, text, date) to authenticated;
