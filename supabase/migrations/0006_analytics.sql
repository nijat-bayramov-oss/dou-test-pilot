-- DOU-test 2.0 pilot — аналитика группы
-- Средний результат, распределение, сложность вопросов и самые проблемные темы.
-- Считается только по сданным попыткам; для средних используется то же правило
-- учёта (первая / лучшая / последняя), что и в ведомости.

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
    select user_id, exam_id, score, max_score,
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
                  then round(count(*) filter (where percent >= 60) * 100.0 / count(*), 1)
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
                             then round(count(*) filter (where c.percent >= 60) * 100.0 / count(*), 1)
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

revoke all on function public.group_analytics(uuid) from public, anon;
grant execute on function public.group_analytics(uuid) to authenticated;
