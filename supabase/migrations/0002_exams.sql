-- DOU-test 2.0 pilot — экзамены, банк вопросов, попытки
-- Все операции — через RPC с проверкой роли и членства; прямого доступа к
-- таблицам у клиента нет.

-- ---------------------------------------------------------------------------
-- Типы
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_type where typname = 'question_kind') then
    execute 'create type public.question_kind as enum (''single'', ''multiple'', ''text'')';
  end if;
  if not exists (select 1 from pg_type where typname = 'exam_status') then
    execute 'create type public.exam_status as enum (''draft'', ''published'', ''archived'')';
  end if;
  if not exists (select 1 from pg_type where typname = 'attempt_status') then
    execute 'create type public.attempt_status as enum (''in_progress'', ''submitted'')';
  end if;
  if not exists (select 1 from pg_type where typname = 'attempt_policy') then
    execute 'create type public.attempt_policy as enum (''first'', ''best'', ''latest'')';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Таблицы
-- ---------------------------------------------------------------------------
create table if not exists public.bank_questions (
  id          uuid primary key default gen_random_uuid(),
  group_id    uuid not null references public.groups (id) on delete cascade,
  kind        public.question_kind not null,
  prompt      text not null,
  options     jsonb not null default '[]'::jsonb,
  correct     jsonb not null,
  points      int not null default 1 check (points between 1 and 100),
  archived    boolean not null default false,
  created_by  uuid references auth.users (id) on delete set null,
  created_at  timestamptz not null default now()
);

create table if not exists public.exams (
  id                  uuid primary key default gen_random_uuid(),
  group_id            uuid not null references public.groups (id) on delete cascade,
  title               text not null,
  instructions        text not null default '',
  time_limit_minutes  int check (time_limit_minutes is null or time_limit_minutes between 1 and 600),
  attempt_policy      public.attempt_policy not null default 'best',
  max_attempts        int not null default 0 check (max_attempts >= 0),
  status              public.exam_status not null default 'draft',
  published_at        timestamptz,
  created_by          uuid references auth.users (id) on delete set null,
  created_at          timestamptz not null default now()
);

create table if not exists public.exam_questions (
  id                 uuid primary key default gen_random_uuid(),
  exam_id            uuid not null references public.exams (id) on delete cascade,
  source_question_id uuid references public.bank_questions (id) on delete set null,
  sort_order         int not null,
  kind               public.question_kind not null,
  prompt             text not null,
  options            jsonb not null default '[]'::jsonb,
  correct            jsonb not null,
  points             int not null default 1,
  unique (exam_id, sort_order)
);

create table if not exists public.attempts (
  id           uuid primary key default gen_random_uuid(),
  exam_id      uuid not null references public.exams (id) on delete cascade,
  student_id   uuid not null references auth.users (id) on delete cascade,
  attempt_no   int not null,
  status       public.attempt_status not null default 'in_progress',
  started_at   timestamptz not null default now(),
  deadline_at  timestamptz,
  submitted_at timestamptz,
  score        int,
  max_score    int,
  unique (exam_id, student_id, attempt_no)
);

create unique index if not exists attempts_one_open_uniq
  on public.attempts (exam_id, student_id)
  where status = 'in_progress';

create table if not exists public.attempt_answers (
  attempt_id        uuid not null references public.attempts (id) on delete cascade,
  exam_question_id  uuid not null references public.exam_questions (id) on delete cascade,
  answer            jsonb,
  awarded           int not null default 0,
  is_correct        boolean not null default false,
  primary key (attempt_id, exam_question_id)
);

create index if not exists bank_questions_group_idx on public.bank_questions (group_id, created_at);
create index if not exists exams_group_idx on public.exams (group_id, created_at);
create index if not exists attempts_exam_idx on public.attempts (exam_id, started_at desc);

alter table public.bank_questions  enable row level security;
alter table public.exams          enable row level security;
alter table public.exam_questions enable row level security;
alter table public.attempts       enable row level security;
alter table public.attempt_answers enable row level security;

revoke all on public.bank_questions, public.exams, public.exam_questions,
              public.attempts, public.attempt_answers from anon, authenticated;

-- ---------------------------------------------------------------------------
-- Банк вопросов (преподаватель)
-- ---------------------------------------------------------------------------
create or replace function public.question_list(p_group_id uuid)
returns table (
  id uuid,
  kind public.question_kind,
  prompt text,
  options jsonb,
  correct jsonb,
  points int,
  created_at timestamptz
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
    select q.id, q.kind, q.prompt, q.options, q.correct, q.points, q.created_at
    from public.bank_questions q
    where q.group_id = p_group_id and not q.archived
    order by q.created_at;
end $$;

create or replace function public.save_question(
  p_group_id uuid,
  p_id uuid,
  p_kind public.question_kind,
  p_prompt text,
  p_options jsonb,
  p_correct jsonb,
  p_points int
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_prompt text := btrim(coalesce(p_prompt, ''));
  v_options jsonb := coalesce(p_options, '[]'::jsonb);
  v_correct jsonb := p_correct;
  v_count int;
  v_idx int;
  v_id uuid := p_id;
begin
  if not (public.is_group_teacher(p_group_id) or public.is_admin()) then
    raise exception 'Недостаточно прав';
  end if;

  if char_length(v_prompt) < 3 then
    raise exception 'Формулировка вопроса слишком короткая';
  end if;

  if char_length(v_prompt) > 2000 then
    raise exception 'Формулировка вопроса слишком длинная';
  end if;

  if p_points is null or p_points < 1 or p_points > 100 then
    raise exception 'Баллы должны быть от 1 до 100';
  end if;

  if jsonb_typeof(v_options) <> 'array' then
    raise exception 'Варианты ответа должны быть массивом';
  end if;

  if p_kind = 'text' then
    if jsonb_typeof(v_correct) <> 'string' or char_length(btrim(v_correct #>> '{}')) < 1 then
      raise exception 'Укажите правильный текстовый ответ';
    end if;
    v_options := '[]'::jsonb;
  else
    v_count := jsonb_array_length(v_options);

    if v_count < 2 then
      raise exception 'Нужно не меньше двух вариантов ответа';
    end if;

    if v_count > 10 then
      raise exception 'Не больше десяти вариантов ответа';
    end if;

    if p_kind = 'single' then
      if jsonb_typeof(v_correct) <> 'number' then
        raise exception 'Для одиночного выбора укажите номер правильного варианта';
      end if;

      v_idx := (v_correct #>> '{}')::int;

      if v_idx < 1 or v_idx > v_count then
        raise exception 'Правильный вариант вне диапазона';
      end if;

      v_correct := to_jsonb(v_idx - 1);
    else
      if jsonb_typeof(v_correct) <> 'array' or jsonb_array_length(v_correct) = 0 then
        raise exception 'Выберите хотя бы один правильный вариант';
      end if;

      if exists (
        select 1 from jsonb_array_elements(v_correct) e
        where jsonb_typeof(e) <> 'number'
      ) then
        raise exception 'Правильные варианты должны быть номерами';
      end if;

      select jsonb_agg(distinct (e #>> '{}')::int - 1 order by (e #>> '{}')::int - 1)
        into v_correct
        from jsonb_array_elements(v_correct) e;

      if exists (
        select 1 from jsonb_array_elements(v_correct) e
        where (e #>> '{}')::int < 0 or (e #>> '{}')::int >= v_count
      ) then
        raise exception 'Правильный вариант вне диапазона';
      end if;
    end if;
  end if;

  if v_id is null then
    insert into public.bank_questions (group_id, kind, prompt, options, correct, points, created_by)
    values (p_group_id, p_kind, v_prompt, v_options, v_correct, p_points, auth.uid())
    returning id into v_id;
  else
    update public.bank_questions
       set kind = p_kind,
           prompt = v_prompt,
           options = v_options,
           correct = v_correct,
           points = p_points
     where id = v_id and group_id = p_group_id and not archived;

    if not found then
      raise exception 'Вопрос не найден';
    end if;
  end if;

  return v_id;
end $$;

create or replace function public.archive_question(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_group uuid;
begin
  select q.group_id into v_group from public.bank_questions q where q.id = p_id;

  if v_group is null then
    raise exception 'Вопрос не найден';
  end if;

  if not (public.is_group_teacher(v_group) or public.is_admin()) then
    raise exception 'Недостаточно прав';
  end if;

  update public.bank_questions set archived = true where id = p_id;
end $$;

-- ---------------------------------------------------------------------------
-- Экзамены (преподаватель)
-- ---------------------------------------------------------------------------
create or replace function public.exam_list(p_group_id uuid)
returns table (
  id uuid,
  title text,
  instructions text,
  time_limit_minutes int,
  attempt_policy public.attempt_policy,
  max_attempts int,
  status public.exam_status,
  questions_count int,
  max_score int,
  published_at timestamptz,
  attempts_count int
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
    select e.id,
           e.title,
           e.instructions,
           e.time_limit_minutes,
           e.attempt_policy,
           e.max_attempts,
           e.status,
           (select count(*) from public.exam_questions q where q.exam_id = e.id)::int,
           (select coalesce(sum(q.points), 0) from public.exam_questions q where q.exam_id = e.id)::int,
           e.published_at,
           (select count(*) from public.attempts a
             where a.exam_id = e.id and a.status = 'submitted')::int
    from public.exams e
    where e.group_id = p_group_id
    order by e.created_at desc;
end $$;

create or replace function public.exam_save(
  p_exam_id uuid,
  p_group_id uuid,
  p_title text,
  p_instructions text,
  p_time_limit int,
  p_policy public.attempt_policy,
  p_max_attempts int
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_title text := btrim(coalesce(p_title, ''));
  v_id uuid := p_exam_id;
  v_status public.exam_status;
begin
  if not (public.is_group_teacher(p_group_id) or public.is_admin()) then
    raise exception 'Недостаточно прав';
  end if;

  if char_length(v_title) < 3 then
    raise exception 'Название экзамена слишком короткое';
  end if;

  if char_length(v_title) > 200 then
    raise exception 'Название экзамена слишком длинное';
  end if;

  if p_max_attempts is null or p_max_attempts < 0 or p_max_attempts > 100 then
    raise exception 'Количество попыток должно быть от 0 до 100 (0 — без ограничения)';
  end if;

  if p_time_limit is not null and (p_time_limit < 1 or p_time_limit > 600) then
    raise exception 'Время должно быть от 1 до 600 минут';
  end if;

  if v_id is null then
    insert into public.exams (
      group_id, title, instructions, time_limit_minutes, attempt_policy, max_attempts, created_by
    )
    values (
      p_group_id, v_title, coalesce(p_instructions, ''), p_time_limit, p_policy, p_max_attempts, auth.uid()
    )
    returning id into v_id;
  else
    select e.status into v_status
      from public.exams e
     where e.id = v_id and e.group_id = p_group_id;

    if v_status is null then
      raise exception 'Экзамен не найден';
    end if;

    if v_status <> 'draft' then
      raise exception 'Редактировать можно только черновик';
    end if;

    update public.exams
       set title = v_title,
           instructions = coalesce(p_instructions, ''),
           time_limit_minutes = p_time_limit,
           attempt_policy = p_policy,
           max_attempts = p_max_attempts
     where id = v_id;
  end if;

  return v_id;
end $$;

create or replace function public.exam_set_questions(p_exam_id uuid, p_question_ids uuid[])
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_group uuid;
  v_status public.exam_status;
begin
  select e.group_id, e.status into v_group, v_status from public.exams e where e.id = p_exam_id;

  if v_group is null then
    raise exception 'Экзамен не найден';
  end if;

  if not (public.is_group_teacher(v_group) or public.is_admin()) then
    raise exception 'Недостаточно прав';
  end if;

  if v_status <> 'draft' then
    raise exception 'Состав вопросов можно менять только в черновике';
  end if;

  delete from public.exam_questions where exam_id = p_exam_id;

  insert into public.exam_questions (
    exam_id, source_question_id, sort_order, kind, prompt, options, correct, points
  )
  select p_exam_id,
         q.id,
         t.ord::int,
         q.kind,
         q.prompt,
         q.options,
         q.correct,
         q.points
    from unnest(coalesce(p_question_ids, '{}'::uuid[])) with ordinality as t(qid, ord)
    join public.bank_questions q
      on q.id = t.qid and q.group_id = v_group and not q.archived
   order by t.ord;
end $$;

create or replace function public.exam_publish(p_exam_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_group uuid;
  v_status public.exam_status;
begin
  select e.group_id, e.status into v_group, v_status from public.exams e where e.id = p_exam_id;

  if v_group is null then
    raise exception 'Экзамен не найден';
  end if;

  if not (public.is_group_teacher(v_group) or public.is_admin()) then
    raise exception 'Недостаточно прав';
  end if;

  if v_status <> 'draft' then
    raise exception 'Опубликовать можно только черновик';
  end if;

  if not exists (select 1 from public.exam_questions q where q.exam_id = p_exam_id) then
    raise exception 'Добавьте в экзамен хотя бы один вопрос';
  end if;

  update public.exams
     set status = 'published', published_at = now()
   where id = p_exam_id;
end $$;

create or replace function public.exam_archive(p_exam_id uuid)
returns void
language plpgsql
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

  update public.exams set status = 'archived' where id = p_exam_id;
end $$;

create or replace function public.exam_questions_teacher(p_exam_id uuid)
returns table (
  id uuid,
  source_question_id uuid,
  sort_order int,
  kind public.question_kind,
  prompt text,
  options jsonb,
  correct jsonb,
  points int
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
    select q.id, q.source_question_id, q.sort_order, q.kind, q.prompt, q.options, q.correct, q.points
    from public.exam_questions q
    where q.exam_id = p_exam_id
    order by q.sort_order;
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
    join public.profiles p on p.id = a.student_id
    where a.exam_id = p_exam_id
    order by a.started_at desc;
end $$;

-- ---------------------------------------------------------------------------
-- Экзамены (учащийся)
-- ---------------------------------------------------------------------------
create or replace function public.student_exams()
returns table (
  id uuid,
  group_name text,
  title text,
  instructions text,
  time_limit_minutes int,
  attempt_policy public.attempt_policy,
  max_attempts int,
  questions_count int,
  max_score int,
  attempts_used int,
  best_score int,
  open_attempt_id uuid,
  open_deadline timestamptz
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select e.id,
         g.name,
         e.title,
         e.instructions,
         e.time_limit_minutes,
         e.attempt_policy,
         e.max_attempts,
         (select count(*) from public.exam_questions q where q.exam_id = e.id)::int,
         (select coalesce(sum(q.points), 0) from public.exam_questions q where q.exam_id = e.id)::int,
         (select count(*) from public.attempts a
           where a.exam_id = e.id and a.student_id = auth.uid())::int,
         (select max(a.score) from public.attempts a
           where a.exam_id = e.id and a.student_id = auth.uid() and a.status = 'submitted')::int,
         (select a.id from public.attempts a
           where a.exam_id = e.id and a.student_id = auth.uid() and a.status = 'in_progress'
           limit 1),
         (select a.deadline_at from public.attempts a
           where a.exam_id = e.id and a.student_id = auth.uid() and a.status = 'in_progress'
           limit 1)
    from public.exams e
    join public.groups g on g.id = e.group_id
   where e.status = 'published'
     and exists (
       select 1 from public.group_members gm
       where gm.group_id = e.group_id and gm.user_id = auth.uid() and gm.status = 'active'
     )
   order by e.published_at desc nulls last;
$$;

create or replace function public.start_attempt(p_exam_id uuid)
returns table (attempt_id uuid, deadline_at timestamptz, resumed boolean)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_exam public.exams%rowtype;
  v_attempt public.attempts%rowtype;
  v_no int;
  v_deadline timestamptz;
begin
  if auth.uid() is null then
    raise exception 'Требуется вход';
  end if;

  select * into v_exam from public.exams e where e.id = p_exam_id;

  if v_exam.id is null or v_exam.status <> 'published' then
    raise exception 'Экзамен недоступен';
  end if;

  if not exists (
    select 1 from public.group_members gm
    where gm.group_id = v_exam.group_id and gm.user_id = auth.uid() and gm.status = 'active'
  ) then
    raise exception 'Вы не состоите в группе этого экзамена';
  end if;

  select * into v_attempt
    from public.attempts a
   where a.exam_id = p_exam_id and a.student_id = auth.uid() and a.status = 'in_progress'
   limit 1;

  if v_attempt.id is not null then
    return query select v_attempt.id, v_attempt.deadline_at, true;
    return;
  end if;

  if v_exam.max_attempts > 0
     and (select count(*) from public.attempts a
           where a.exam_id = p_exam_id and a.student_id = auth.uid()) >= v_exam.max_attempts then
    raise exception 'Попытки закончились';
  end if;

  select coalesce(max(a.attempt_no), 0) + 1 into v_no
    from public.attempts a
   where a.exam_id = p_exam_id and a.student_id = auth.uid();

  if v_exam.time_limit_minutes is not null then
    v_deadline := now() + make_interval(mins => v_exam.time_limit_minutes);
  end if;

  insert into public.attempts (exam_id, student_id, attempt_no, deadline_at)
  values (p_exam_id, auth.uid(), v_no, v_deadline)
  returning * into v_attempt;

  return query select v_attempt.id, v_deadline, false;
end $$;

create or replace function public.attempt_questions(p_attempt_id uuid)
returns table (
  id uuid,
  sort_order int,
  kind public.question_kind,
  prompt text,
  options jsonb,
  points int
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
    select q.id, q.sort_order, q.kind, q.prompt, q.options, q.points
    from public.exam_questions q
    where q.exam_id = v_exam
    order by q.sort_order;
end $$;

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
  v_ans_norm jsonb;
  v_corr_norm jsonb;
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
    v_value := null;
    v_ok := false;
    v_awarded := 0;
    v_max := v_max + v_q.points;

    select e.value into v_value
      from jsonb_array_elements(coalesce(p_answers, '[]'::jsonb)) e
     where (e.value ->> 'question_id')::uuid = v_q.id
     limit 1;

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

create or replace function public.my_attempts()
returns table (
  attempt_id uuid,
  exam_id uuid,
  exam_title text,
  group_name text,
  attempt_no int,
  status public.attempt_status,
  started_at timestamptz,
  submitted_at timestamptz,
  score int,
  max_score int
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select a.id, e.id, e.title, g.name, a.attempt_no, a.status,
         a.started_at, a.submitted_at, a.score, a.max_score
    from public.attempts a
    join public.exams e on e.id = a.exam_id
    join public.groups g on g.id = e.group_id
   where a.student_id = auth.uid()
   order by a.started_at desc;
$$;

create or replace function public.attempt_review(p_attempt_id uuid)
returns table (
  sort_order int,
  kind public.question_kind,
  prompt text,
  options jsonb,
  correct jsonb,
  answer jsonb,
  awarded int,
  points int,
  is_correct boolean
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
  v_group uuid;
begin
  select a.exam_id, a.student_id, a.status into v_exam, v_student, v_status
    from public.attempts a
   where a.id = p_attempt_id;

  if v_exam is null then
    raise exception 'Попытка не найдена';
  end if;

  select e.group_id into v_group from public.exams e where e.id = v_exam;

  if v_student <> auth.uid()
     and not (public.is_group_teacher(v_group) or public.is_admin()) then
    raise exception 'Недостаточно прав';
  end if;

  -- Учащийся видит разбор только после сдачи, иначе можно подсмотреть ответы.
  if v_student = auth.uid() and v_status <> 'submitted' then
    raise exception 'Сначала завершите попытку';
  end if;

  return query
    select q.sort_order, q.kind, q.prompt, q.options, q.correct,
           aa.answer, coalesce(aa.awarded, 0), q.points, coalesce(aa.is_correct, false)
    from public.exam_questions q
    left join public.attempt_answers aa
      on aa.exam_question_id = q.id and aa.attempt_id = p_attempt_id
   where q.exam_id = v_exam
   order by q.sort_order;
end $$;

-- ---------------------------------------------------------------------------
-- Права
-- ---------------------------------------------------------------------------
revoke all on function public.question_list(uuid) from public, anon;
revoke all on function public.save_question(uuid, uuid, public.question_kind, text, jsonb, jsonb, int) from public, anon;
revoke all on function public.archive_question(uuid) from public, anon;
revoke all on function public.exam_list(uuid) from public, anon;
revoke all on function public.exam_save(uuid, uuid, text, text, int, public.attempt_policy, int) from public, anon;
revoke all on function public.exam_set_questions(uuid, uuid[]) from public, anon;
revoke all on function public.exam_publish(uuid) from public, anon;
revoke all on function public.exam_archive(uuid) from public, anon;
revoke all on function public.exam_questions_teacher(uuid) from public, anon;
revoke all on function public.exam_attempts(uuid) from public, anon;
revoke all on function public.student_exams() from public, anon;
revoke all on function public.start_attempt(uuid) from public, anon;
revoke all on function public.attempt_questions(uuid) from public, anon;
revoke all on function public.submit_attempt(uuid, jsonb) from public, anon;
revoke all on function public.my_attempts() from public, anon;
revoke all on function public.attempt_review(uuid) from public, anon;

grant execute on function public.question_list(uuid) to authenticated;
grant execute on function public.save_question(uuid, uuid, public.question_kind, text, jsonb, jsonb, int) to authenticated;
grant execute on function public.archive_question(uuid) to authenticated;
grant execute on function public.exam_list(uuid) to authenticated;
grant execute on function public.exam_save(uuid, uuid, text, text, int, public.attempt_policy, int) to authenticated;
grant execute on function public.exam_set_questions(uuid, uuid[]) to authenticated;
grant execute on function public.exam_publish(uuid) to authenticated;
grant execute on function public.exam_archive(uuid) to authenticated;
grant execute on function public.exam_questions_teacher(uuid) to authenticated;
grant execute on function public.exam_attempts(uuid) to authenticated;
grant execute on function public.student_exams() to authenticated;
grant execute on function public.start_attempt(uuid) to authenticated;
grant execute on function public.attempt_questions(uuid) to authenticated;
grant execute on function public.submit_attempt(uuid, jsonb) to authenticated;
grant execute on function public.my_attempts() to authenticated;
grant execute on function public.attempt_review(uuid) to authenticated;
