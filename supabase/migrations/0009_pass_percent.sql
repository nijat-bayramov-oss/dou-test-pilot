-- DOU-test 2.0 pilot — порог сдачи для каждой работы
-- 1) у экзамена появляется свой порог сдачи (по умолчанию 60%);
-- 2) порог виден учащемуся, в ведомости, в аналитике и в разборе;
-- 3) преподаватель может изменить порог, пока работа в черновике.

-- ---------------------------------------------------------------------------
-- 1. Колонка и ограничение
-- ---------------------------------------------------------------------------
alter table public.exams add column if not exists pass_percent int not null default 60;

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'public.exams'::regclass
       and conname = 'exams_pass_percent_check'
  ) then
    alter table public.exams
      add constraint exams_pass_percent_check
      check (pass_percent between 1 and 100);
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 2. Список экзаменов преподавателя
-- ---------------------------------------------------------------------------
drop function if exists public.exam_list(uuid);

create function public.exam_list(p_group_id uuid)
returns table (
  id uuid,
  title text,
  instructions text,
  time_limit_minutes int,
  attempt_policy public.attempt_policy,
  max_attempts int,
  pass_percent int,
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
           e.pass_percent,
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

-- ---------------------------------------------------------------------------
-- 3. Создание и правка черновика
-- ---------------------------------------------------------------------------
drop function if exists public.exam_save(uuid, uuid, text, text, int, public.attempt_policy, int);

create function public.exam_save(
  p_exam_id uuid,
  p_group_id uuid,
  p_title text,
  p_instructions text,
  p_time_limit int,
  p_policy public.attempt_policy,
  p_max_attempts int,
  p_pass_percent int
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
  v_pass int := coalesce(p_pass_percent, 60);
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

  if v_pass < 1 or v_pass > 100 then
    raise exception 'Порог сдачи должен быть от 1 до 100%';
  end if;

  if v_id is null then
    insert into public.exams (
      group_id, title, instructions, time_limit_minutes,
      attempt_policy, max_attempts, pass_percent, created_by
    )
    values (
      p_group_id, v_title, coalesce(p_instructions, ''), p_time_limit,
      p_policy, p_max_attempts, v_pass, auth.uid()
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
           max_attempts = p_max_attempts,
           pass_percent = v_pass
     where id = v_id;
  end if;

  return v_id;
end $$;

-- ---------------------------------------------------------------------------
-- 4. Экзамены учащегося
-- ---------------------------------------------------------------------------
drop function if exists public.student_exams();

create function public.student_exams()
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
  pass_percent int,
  attempts_used int,
  best_score int,
  passed boolean,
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
         q.questions_count,
         q.max_score,
         e.pass_percent,
         a.attempts_used,
         a.best_score,
         (a.credit_score is not null
          and q.max_score > 0
          and a.credit_score * 100 >= e.pass_percent * q.max_score) as passed,
         a.open_attempt_id,
         a.open_deadline
    from public.exams e
    join public.groups g on g.id = e.group_id
    cross join lateral (
      select (select count(*) from public.exam_questions eq where eq.exam_id = e.id)::int as questions_count,
             (select coalesce(sum(eq.points), 0) from public.exam_questions eq where eq.exam_id = e.id)::int as max_score
    ) q
    cross join lateral (
      select count(*)::int as attempts_used,
             max(at.score) filter (where at.status = 'submitted') as best_score,
             (select a1.id
                from public.attempts a1
               where a1.exam_id = e.id and a1.student_id = auth.uid()
                 and a1.status = 'in_progress'
               limit 1) as open_attempt_id,
             (select a2.deadline_at
                from public.attempts a2
               where a2.exam_id = e.id and a2.student_id = auth.uid()
                 and a2.status = 'in_progress'
               limit 1) as open_deadline,
             case e.attempt_policy
               when 'first' then
                 (select a3.score
                    from public.attempts a3
                   where a3.exam_id = e.id and a3.student_id = auth.uid()
                     and a3.status = 'submitted'
                   order by a3.attempt_no
                   limit 1)
               when 'latest' then
                 (select a4.score
                    from public.attempts a4
                   where a4.exam_id = e.id and a4.student_id = auth.uid()
                     and a4.status = 'submitted'
                   order by a4.submitted_at desc nulls last
                   limit 1)
               else
                 (select max(a5.score)
                    from public.attempts a5
                   where a5.exam_id = e.id and a5.student_id = auth.uid()
                     and a5.status = 'submitted')
             end as credit_score
        from public.attempts at
       where at.exam_id = e.id and at.student_id = auth.uid()
    ) a
   where e.status = 'published'
     and exists (
       select 1 from public.group_members gm
        where gm.group_id = e.group_id and gm.user_id = auth.uid() and gm.status = 'active'
     )
   order by e.published_at desc nulls last;
$$;

-- ---------------------------------------------------------------------------
-- 5. Результаты учащегося
-- ---------------------------------------------------------------------------
drop function if exists public.my_attempts();

create function public.my_attempts()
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
  max_score int,
  pass_percent int,
  passed boolean
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select a.id, e.id, e.title, g.name, a.attempt_no, a.status,
         a.started_at, a.submitted_at, a.score, a.max_score,
         e.pass_percent,
         (a.status = 'submitted'
          and a.score is not null
          and coalesce(a.max_score, 0) > 0
          and a.score * 100 >= e.pass_percent * a.max_score) as passed
    from public.attempts a
    join public.exams e on e.id = a.exam_id
    join public.groups g on g.id = e.group_id
   where a.student_id = auth.uid()
   order by a.started_at desc;
$$;

-- ---------------------------------------------------------------------------
-- 6. Ведомость: порог и отметка «сдано» по каждой работе
-- ---------------------------------------------------------------------------
create or replace function public.group_gradebook(p_group_id uuid)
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

  with exams as (
    select e.id,
           e.title,
           e.published_at,
           e.attempt_policy,
           e.pass_percent,
           e.status,
           (select coalesce(sum(q.points), 0)::int
              from public.exam_questions q
             where q.exam_id = e.id) as max_score
      from public.exams e
     where e.group_id = p_group_id
       and e.status <> 'draft'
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
  submitted as (
    select a.exam_id, a.student_id, a.score, a.submitted_at, a.attempt_no
      from public.attempts a
     where a.status = 'submitted'
       and a.exam_id in (select id from exams)
  ),
  cells as (
    select s.user_id,
           ex.id as exam_id,
           (select count(*)::int
              from public.attempts a
             where a.exam_id = ex.id and a.student_id = s.user_id) as attempts_count,
           (select count(*)
              from public.attempts a
             where a.exam_id = ex.id and a.student_id = s.user_id
               and a.status = 'in_progress') > 0 as in_progress,
           case ex.attempt_policy
             when 'first' then
               (select a.score from submitted a
                 where a.student_id = s.user_id and a.exam_id = ex.id
                 order by a.attempt_no limit 1)
             when 'latest' then
               (select a.score from submitted a
                 where a.student_id = s.user_id and a.exam_id = ex.id
                 order by a.submitted_at desc nulls last limit 1)
             else
               (select max(a.score) from submitted a
                 where a.student_id = s.user_id and a.exam_id = ex.id)
           end as score,
           (select max(a.submitted_at) from submitted a
             where a.student_id = s.user_id and a.exam_id = ex.id) as last_submitted_at,
           (select jsonb_agg(jsonb_build_object(
                     'attempt_id', a.id,
                     'attempt_no', a.attempt_no,
                     'status', a.status,
                     'score', a.score,
                     'max_score', a.max_score,
                     'started_at', a.started_at,
                     'submitted_at', a.submitted_at
                   ) order by a.attempt_no)
              from public.attempts a
             where a.exam_id = ex.id and a.student_id = s.user_id) as attempts
      from students s
      cross join exams ex
  )
  select jsonb_build_object(
    'group_id', p_group_id,
    'group_name', v_name,
    'exams', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', ex.id,
               'title', ex.title,
               'published_at', ex.published_at,
               'max_score', ex.max_score,
               'policy', ex.attempt_policy,
               'pass_percent', ex.pass_percent,
               'status', ex.status,
               'submitted_count', (
                 select count(*)::int from cells c
                  where c.exam_id = ex.id and c.score is not null
               ),
               'passed_count', (
                 select count(*)::int from cells c
                  where c.exam_id = ex.id
                    and c.score is not null
                    and ex.max_score > 0
                    and c.score * 100 >= ex.pass_percent * ex.max_score
               ),
               'average_percent', (
                 select case when ex.max_score > 0
                             then round(avg(c.score) * 100.0 / ex.max_score, 1)
                             else null end
                   from cells c
                  where c.exam_id = ex.id and c.score is not null
               )
             ) order by ex.published_at nulls last, ex.title)
        from exams ex
    ), '[]'::jsonb),
    'students', coalesce((
      select jsonb_agg(jsonb_build_object(
               'user_id', s.user_id,
               'full_name', s.full_name,
               'email', s.email,
               'cells', (
                 select coalesce(jsonb_agg(jsonb_build_object(
                          'exam_id', c.exam_id,
                          'score', c.score,
                          'passed', case
                                      when c.score is null then null
                                      when ex.max_score > 0
                                       and c.score * 100 >= ex.pass_percent * ex.max_score then true
                                      else false
                                    end,
                          'attempts_count', c.attempts_count,
                          'in_progress', c.in_progress,
                          'last_submitted_at', c.last_submitted_at,
                          'attempts', coalesce(c.attempts, '[]'::jsonb)
                        ) order by ex.published_at nulls last, ex.title), '[]'::jsonb)
                   from cells c
                   join exams ex on ex.id = c.exam_id
                  where c.user_id = s.user_id
               ),
               'total_score', (
                 select coalesce(sum(c.score), 0)::int
                   from cells c
                  where c.user_id = s.user_id and c.score is not null
               ),
               'total_max', (
                 select coalesce(sum(ex.max_score), 0)::int
                   from cells c
                   join exams ex on ex.id = c.exam_id
                  where c.user_id = s.user_id and c.score is not null
               ),
               'average_percent', (
                 select case when sum(ex.max_score) > 0
                             then round(sum(c.score) * 100.0 / sum(ex.max_score), 1)
                             else null end
                   from cells c
                   join exams ex on ex.id = c.exam_id
                  where c.user_id = s.user_id and c.score is not null
               )
             ) order by lower(s.full_name), s.email)
        from students s
    ), '[]'::jsonb)
  ) into v_result;

  return v_result;
end $$;

-- ---------------------------------------------------------------------------
-- 7. Аналитика: доля сдавших по порогу каждой работы
-- ---------------------------------------------------------------------------
create or replace function public.group_analytics(p_group_id uuid)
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

  with exams as (
    select e.id,
           e.title,
           e.status,
           e.published_at,
           e.attempt_policy,
           e.pass_percent,
           (select coalesce(sum(q.points), 0)::int
              from public.exam_questions q
             where q.exam_id = e.id) as max_score
      from public.exams e
     where e.group_id = p_group_id
       and e.status <> 'draft'
  ),
  students as (
    select gm.user_id
      from public.group_members gm
     where gm.group_id = p_group_id
       and gm.status = 'active'
  ),
  submitted as (
    select a.exam_id, a.student_id, a.score, a.submitted_at, a.attempt_no
      from public.attempts a
     where a.status = 'submitted'
       and a.exam_id in (select id from exams)
  ),
  cells as (
    select s.user_id,
           ex.id as exam_id,
           ex.max_score,
           ex.pass_percent,
           case ex.attempt_policy
             when 'first' then
               (select a.score from submitted a
                 where a.student_id = s.user_id and a.exam_id = ex.id
                 order by a.attempt_no limit 1)
             when 'latest' then
               (select a.score from submitted a
                 where a.student_id = s.user_id and a.exam_id = ex.id
                 order by a.submitted_at desc nulls last limit 1)
             else
               (select max(a.score) from submitted a
                 where a.student_id = s.user_id and a.exam_id = ex.id)
           end as score
      from students s
      cross join exams ex
  ),
  counted as (
    select user_id, exam_id, score, max_score, pass_percent,
           score * 100.0 / nullif(max_score, 0) as percent
      from cells
     where score is not null and max_score > 0
  ),
  question_stats as (
    select eq.id,
           eq.exam_id,
           eq.sort_order,
           eq.prompt,
           eq.kind,
           eq.points,
           count(ans.exam_question_id)::int as answered,
           count(*) filter (where ans.is_correct)::int as correct
      from public.exam_questions eq
      left join (
        select aa.exam_question_id, aa.is_correct
          from public.attempt_answers aa
          join public.attempts a on a.id = aa.attempt_id
         where a.status = 'submitted'
      ) ans on ans.exam_question_id = eq.id
     where eq.exam_id in (select id from exams)
     group by eq.id, eq.exam_id, eq.sort_order, eq.prompt, eq.kind, eq.points
  )
  select jsonb_build_object(
    'group_id', p_group_id,
    'group_name', v_name,
    'students_count', (select count(*)::int from students),
    'exams_count', (select count(*)::int from exams),
    'attempts_submitted', (select count(*)::int from submitted),
    'students_attempted', (select count(distinct student_id)::int from submitted),
    'average_percent', (
      select case when count(*) > 0
                  then round(sum(score) * 100.0 / sum(max_score), 1)
                  else null end
        from counted
    ),
    'pass_share', (
      select case when count(*) > 0
                  then round(count(*) filter (where percent >= pass_percent) * 100.0 / count(*), 1)
                  else null end
        from counted
    ),
    'distribution', jsonb_build_object(
      'failing', (select count(*)::int from counted where percent < 60),
      'low',     (select count(*)::int from counted where percent >= 60 and percent < 75),
      'medium',  (select count(*)::int from counted where percent >= 75 and percent < 90),
      'high',    (select count(*)::int from counted where percent >= 90)
    ),
    'exams', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', ex.id,
               'title', ex.title,
               'status', ex.status,
               'published_at', ex.published_at,
               'max_score', ex.max_score,
               'policy', ex.attempt_policy,
               'pass_percent', ex.pass_percent,
               'submitted_attempts', (
                 select count(*)::int from submitted s where s.exam_id = ex.id
               ),
               'counted_students', (
                 select count(*)::int from counted c where c.exam_id = ex.id
               ),
               'average_percent', (
                 select case when count(*) > 0
                             then round(avg(c.percent), 1)
                             else null end
                   from counted c where c.exam_id = ex.id
               ),
               'best_percent', (
                 select round(max(c.percent), 1)
                   from counted c where c.exam_id = ex.id
               ),
               'pass_share', (
                 select case when count(*) > 0
                             then round(count(*) filter (where c.percent >= ex.pass_percent) * 100.0 / count(*), 1)
                             else null end
                   from counted c where c.exam_id = ex.id
               ),
               'questions', coalesce((
                 select jsonb_agg(jsonb_build_object(
                          'sort_order', q.sort_order,
                          'prompt', q.prompt,
                          'kind', q.kind,
                          'points', q.points,
                          'answered', q.answered,
                          'correct', q.correct,
                          'correct_percent', case when q.answered > 0
                                                  then round(q.correct * 100.0 / q.answered, 1)
                                                  else null end
                        ) order by q.sort_order)
                   from question_stats q
                  where q.exam_id = ex.id
               ), '[]'::jsonb)
             ) order by ex.published_at nulls last, lower(ex.title))
        from exams ex
    ), '[]'::jsonb),
    'hardest', coalesce((
      select jsonb_agg(jsonb_build_object(
               'exam_id', t.exam_id,
               'exam_title', t.exam_title,
               'prompt', t.prompt,
               'answered', t.answered,
               'correct', t.correct,
               'correct_percent', t.correct_percent
             ) order by t.correct_percent asc, t.answered desc)
        from (
          select q.exam_id,
                 ex.title as exam_title,
                 q.prompt,
                 q.answered,
                 q.correct,
                 round(q.correct * 100.0 / q.answered, 1) as correct_percent
            from question_stats q
            join exams ex on ex.id = q.exam_id
           where q.answered > 0
           order by (q.correct * 1.0 / q.answered) asc, q.answered desc
           limit 5
        ) t
    ), '[]'::jsonb)
  ) into v_result;

  return v_result;
end $$;

-- ---------------------------------------------------------------------------
-- 8. Права
-- ---------------------------------------------------------------------------
revoke all on function public.exam_list(uuid) from public, anon;
revoke all on function public.exam_save(uuid, uuid, text, text, int, public.attempt_policy, int, int) from public, anon;
revoke all on function public.student_exams() from public, anon;
revoke all on function public.my_attempts() from public, anon;
revoke all on function public.group_gradebook(uuid) from public, anon;
revoke all on function public.group_analytics(uuid) from public, anon;

grant execute on function public.exam_list(uuid) to authenticated;
grant execute on function public.exam_save(uuid, uuid, text, text, int, public.attempt_policy, int, int) to authenticated;
grant execute on function public.student_exams() to authenticated;
grant execute on function public.my_attempts() to authenticated;
grant execute on function public.group_gradebook(uuid) to authenticated;
grant execute on function public.group_analytics(uuid) to authenticated;
