-- DOU-test 2.0 pilot — ведомость группы и вступление по заявке
-- 1) вступление в существующую группу теперь тоже требует одобрения преподавателя;
-- 2) преподаватель видит ведомость: студенты × работы, даты, баллы, средний процент;
-- 3) данные для ведомости собираются одним RPC в формате JSON.

-- ---------------------------------------------------------------------------
-- 1. groups_overview: добавить признак «заявка уже отправлена»
-- ---------------------------------------------------------------------------
drop function if exists public.groups_overview();

create function public.groups_overview()
returns table (
  id uuid,
  name text,
  status public.group_status,
  members_count bigint,
  is_member boolean,
  is_owner boolean,
  has_pending boolean
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select
    g.id,
    g.name,
    g.status,
    (select count(*) from public.group_members gm
      where gm.group_id = g.id and gm.status = 'active'),
    exists (select 1 from public.group_members gm
      where gm.group_id = g.id and gm.user_id = auth.uid() and gm.status = 'active'),
    (g.owner_uid = auth.uid()),
    exists (
      select 1 from public.group_requests r
      where r.user_id = auth.uid()
        and r.status = 'pending'
        and (r.target_group_id = g.id
             or (r.target_group_id is null and r.normalized_name = g.normalized_name))
    )
  from public.groups g
  where public.is_staff()
     or g.status = 'active'
     or public.is_group_member(g.id)
  order by g.status, lower(g.name);
$$;

-- ---------------------------------------------------------------------------
-- 2. my_requests: показать, к какой группе относится заявка
-- ---------------------------------------------------------------------------
drop function if exists public.my_requests();

create function public.my_requests()
returns table (
  id uuid,
  proposed_name text,
  target_group_id uuid,
  status public.request_status,
  created_at timestamptz,
  reviewed_at timestamptz
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select r.id, r.proposed_name, r.target_group_id, r.status, r.created_at, r.reviewed_at
  from public.group_requests r
  where r.user_id = auth.uid()
  order by r.created_at desc;
$$;

-- ---------------------------------------------------------------------------
-- 3. Вступление в группу — только через заявку
-- ---------------------------------------------------------------------------
create or replace function public.join_group(p_group_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_group public.groups%rowtype;
begin
  if auth.uid() is null then
    raise exception 'Требуется вход';
  end if;

  select * into v_group from public.groups g where g.id = p_group_id;

  if v_group.id is null then
    raise exception 'Группа не найдена';
  end if;

  if v_group.status <> 'active' then
    raise exception 'Группа архивирована';
  end if;

  if exists (
    select 1 from public.group_members gm
    where gm.group_id = p_group_id and gm.user_id = auth.uid() and gm.status = 'active'
  ) then
    raise exception 'Вы уже состоите в этой группе';
  end if;

  insert into public.group_requests (user_id, proposed_name, normalized_name, target_group_id)
  values (auth.uid(), v_group.name, v_group.normalized_name, v_group.id)
  on conflict (user_id, normalized_name) where status = 'pending' do nothing;
end $$;

-- ---------------------------------------------------------------------------
-- 4. request_group: заявка на новую группу или на существующую
-- ---------------------------------------------------------------------------
create or replace function public.request_group(p_name text)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_name text := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
  v_norm text := public.normalize_name(p_name);
  v_id   uuid;
  v_group_id uuid;
  v_group_name text;
begin
  if auth.uid() is null then
    raise exception 'Требуется вход';
  end if;

  if char_length(v_name) < 2 then
    raise exception 'Название группы слишком короткое';
  end if;

  if char_length(v_name) > 120 then
    raise exception 'Название группы слишком длинное';
  end if;

  select g.id, g.name into v_group_id, v_group_name
    from public.groups g
   where g.normalized_name = v_norm and g.status = 'active'
   limit 1;

  if v_group_id is not null then
    if exists (
      select 1 from public.group_members gm
      where gm.group_id = v_group_id and gm.user_id = auth.uid() and gm.status = 'active'
    ) then
      raise exception 'Вы уже состоите в этой группе';
    end if;

    insert into public.group_requests (user_id, proposed_name, normalized_name, target_group_id)
    values (auth.uid(), v_group_name, v_norm, v_group_id)
    on conflict (user_id, normalized_name) where status = 'pending' do nothing
    returning id into v_id;
  else
    insert into public.group_requests (user_id, proposed_name, normalized_name)
    values (auth.uid(), v_name, v_norm)
    on conflict (user_id, normalized_name) where status = 'pending' do nothing
    returning id into v_id;
  end if;

  if v_id is null then
    raise exception 'Заявка уже отправлена и ждёт решения преподавателя';
  end if;

  return v_id;
end $$;

-- ---------------------------------------------------------------------------
-- 5. Одобрение заявки: проверка прав на конкретную группу
-- ---------------------------------------------------------------------------
create or replace function public.review_group_request(p_request_id uuid, p_approve boolean)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_req     public.group_requests%rowtype;
  v_group   uuid;
  v_status  public.group_status;
begin
  if not public.is_staff() then
    raise exception 'Недостаточно прав';
  end if;

  select * into v_req from public.group_requests where id = p_request_id for update;

  if v_req.id is null then
    raise exception 'Заявка не найдена';
  end if;

  if v_req.status <> 'pending' then
    raise exception 'Заявка уже обработана';
  end if;

  if v_req.target_group_id is not null
     and not (public.is_group_teacher(v_req.target_group_id) or public.is_admin()) then
    raise exception 'Недостаточно прав';
  end if;

  if not p_approve then
    update public.group_requests
       set status = 'rejected', reviewed_by = auth.uid(), reviewed_at = now()
     where id = p_request_id;
    return;
  end if;

  v_group := v_req.target_group_id;

  if v_group is null then
    select g.id into v_group from public.groups g where g.normalized_name = v_req.normalized_name;

    if v_group is null then
      insert into public.groups (name, normalized_name, owner_uid)
      values (v_req.proposed_name, v_req.normalized_name, auth.uid())
      returning id into v_group;
    end if;
  end if;

  select g.status into v_status from public.groups g where g.id = v_group;

  if v_status <> 'active' then
    raise exception 'Группа архивирована';
  end if;

  insert into public.group_members (group_id, user_id, status)
  values (v_group, v_req.user_id, 'active')
  on conflict (group_id, user_id) do update set status = 'active';

  update public.group_requests
     set status = 'approved',
         target_group_id = v_group,
         reviewed_by = auth.uid(),
         reviewed_at = now()
   where id = p_request_id;
end $$;

-- ---------------------------------------------------------------------------
-- 6. Отзыв собственной заявки
-- ---------------------------------------------------------------------------
create or replace function public.withdraw_request(p_request_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null then
    raise exception 'Требуется вход';
  end if;

  update public.group_requests
     set status = 'withdrawn', reviewed_at = now()
   where id = p_request_id
     and user_id = auth.uid()
     and status = 'pending';

  if not found then
    raise exception 'Заявка не найдена или уже обработана';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 7. Ведомость группы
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
               'status', ex.status,
               'submitted_count', (
                 select count(*)::int from cells c
                  where c.exam_id = ex.id and c.score is not null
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
-- 8. Права
-- ---------------------------------------------------------------------------
revoke all on function public.groups_overview() from public, anon;
revoke all on function public.my_requests() from public, anon;
revoke all on function public.join_group(uuid) from public, anon;
revoke all on function public.request_group(text) from public, anon;
revoke all on function public.review_group_request(uuid, boolean) from public, anon;
revoke all on function public.withdraw_request(uuid) from public, anon;
revoke all on function public.group_gradebook(uuid) from public, anon;

grant execute on function public.groups_overview() to authenticated;
grant execute on function public.my_requests() to authenticated;
grant execute on function public.join_group(uuid) to authenticated;
grant execute on function public.request_group(text) to authenticated;
grant execute on function public.review_group_request(uuid, boolean) to authenticated;
grant execute on function public.withdraw_request(uuid) to authenticated;
grant execute on function public.group_gradebook(uuid) to authenticated;
