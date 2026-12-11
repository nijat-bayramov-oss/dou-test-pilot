-- DOU-test 2.0 pilot — несколько занятий в день и импорт учащихся
-- 1) снимаем ограничение «одно занятие на дату»;
-- 2) разрешаем несколько занятий в один день, блокируя только полный дубль;
-- 3) добавляем приглашения учащихся: преподаватель загружает список,
--    зарегистрированный пользователь получает группу сразу,
--    незарегистрированный — после регистрации с тем же email.

-- ---------------------------------------------------------------------------
-- 1. Несколько занятий на одну дату
-- ---------------------------------------------------------------------------
alter table public.lessons drop constraint if exists lessons_group_id_lesson_date_key;

create index if not exists lessons_group_date_time_idx
  on public.lessons (group_id, lesson_date, starts_at);

create or replace function public.lesson_save(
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

  -- Защита только от полного дубля: та же дата, время и тема.
  if exists (
    select 1 from public.lessons l
    where l.group_id = p_group_id
      and l.lesson_date = p_date
      and l.starts_at is not distinct from p_start_time
      and lower(btrim(l.topic)) = lower(v_topic)
      and l.id is distinct from v_id
  ) then
    raise exception 'Такое занятие уже есть';
  end if;

  if v_id is null then
    insert into public.lessons (group_id, lesson_date, starts_at, topic, room, created_by)
    values (p_group_id, p_date, p_start_time, v_topic, v_room, auth.uid())
    returning id into v_id;
  else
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
-- 2. Приглашения учащихся
-- ---------------------------------------------------------------------------
create table if not exists public.group_invites (
  id          uuid primary key default gen_random_uuid(),
  group_id    uuid not null references public.groups (id) on delete cascade,
  email       text not null,
  full_name   text not null default '',
  created_by  uuid references auth.users (id) on delete set null,
  created_at  timestamptz not null default now(),
  claimed_at  timestamptz
);

create unique index if not exists group_invites_group_email_uniq
  on public.group_invites (group_id, email);
create index if not exists group_invites_email_idx
  on public.group_invites (email)
  where claimed_at is null;

alter table public.group_invites enable row level security;
revoke all on public.group_invites from anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. Импорт списка учащихся
-- ---------------------------------------------------------------------------
create or replace function public.import_group_invites(p_group_id uuid, p_students jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_item jsonb;
  v_email text;
  v_name text;
  v_user uuid;
  v_group_name text;
  v_added int := 0;
  v_invited int := 0;
begin
  if not (public.is_group_teacher(p_group_id) or public.is_admin()) then
    raise exception 'Недостаточно прав';
  end if;

  if p_students is null or jsonb_typeof(p_students) <> 'array' then
    raise exception 'Ожидается список учащихся';
  end if;

  if jsonb_array_length(p_students) = 0 then
    raise exception 'Список учащихся пуст';
  end if;

  if jsonb_array_length(p_students) > 500 then
    raise exception 'Не больше 500 учащихся за один импорт';
  end if;

  select g.name into v_group_name from public.groups g where g.id = p_group_id;

  if v_group_name is null then
    raise exception 'Группа не найдена';
  end if;

  for v_item in select * from jsonb_array_elements(p_students) loop
    v_email := lower(btrim(coalesce(v_item ->> 'email', '')));
    v_name := btrim(coalesce(v_item ->> 'full_name', ''));

    if v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
      raise exception 'Некорректный email: %', v_email;
    end if;

    if char_length(v_name) > 200 then
      raise exception 'Слишком длинное ФИО: %', left(v_name, 40);
    end if;

    select p.id into v_user
      from public.profiles p
     where lower(p.email) = v_email
     limit 1;

    if v_user is not null then
      insert into public.group_members (group_id, user_id, status)
      values (p_group_id, v_user, 'active')
      on conflict (group_id, user_id) do update set status = 'active';

      update public.group_requests
         set status = 'approved',
             target_group_id = p_group_id,
             reviewed_by = auth.uid(),
             reviewed_at = now()
       where user_id = v_user
         and status = 'pending'
         and (target_group_id = p_group_id
              or normalized_name = (select g.normalized_name from public.groups g where g.id = p_group_id));

      update public.group_invites
         set claimed_at = now()
       where group_id = p_group_id and email = v_email and claimed_at is null;

      v_added := v_added + 1;
    else
      insert into public.group_invites (group_id, email, full_name, created_by)
      values (p_group_id, v_email, v_name, auth.uid())
      on conflict (group_id, email) do update
        set full_name = case
                          when excluded.full_name <> '' then excluded.full_name
                          else group_invites.full_name
                        end,
            created_by = excluded.created_by,
            claimed_at = null;

      v_invited := v_invited + 1;
    end if;
  end loop;

  return jsonb_build_object('added', v_added, 'invited', v_invited);
end $$;

-- ---------------------------------------------------------------------------
-- 4. Список ожидающих регистрации
-- ---------------------------------------------------------------------------
create or replace function public.group_invites_list(p_group_id uuid)
returns table (
  id uuid,
  email text,
  full_name text,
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
    select i.id, i.email, i.full_name, i.created_at
    from public.group_invites i
    where i.group_id = p_group_id and i.claimed_at is null
    order by i.created_at;
end $$;

create or replace function public.group_invite_delete(p_invite_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_group uuid;
begin
  select i.group_id into v_group
    from public.group_invites i
   where i.id = p_invite_id;

  if v_group is null then
    raise exception 'Приглашение не найдено';
  end if;

  if not (public.is_group_teacher(v_group) or public.is_admin()) then
    raise exception 'Недостаточно прав';
  end if;

  delete from public.group_invites where id = p_invite_id;
end $$;

-- ---------------------------------------------------------------------------
-- 5. Автоматическое вступление по приглашению
-- ---------------------------------------------------------------------------
create or replace function public.claim_group_invites()
returns int
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_email text;
  v_group uuid;
  v_count int := 0;
begin
  if auth.uid() is null then
    raise exception 'Требуется вход';
  end if;

  select lower(u.email) into v_email from auth.users u where u.id = auth.uid();

  if v_email is null then
    return 0;
  end if;

  for v_group in
    select i.group_id
      from public.group_invites i
     where i.email = v_email and i.claimed_at is null
  loop
    insert into public.group_members (group_id, user_id, status)
    values (v_group, auth.uid(), 'active')
    on conflict (group_id, user_id) do update set status = 'active';

    update public.group_requests
       set status = 'approved',
           target_group_id = v_group,
           reviewed_by = auth.uid(),
           reviewed_at = now()
     where user_id = auth.uid()
       and status = 'pending'
       and (target_group_id = v_group
            or normalized_name = (select g.normalized_name from public.groups g where g.id = v_group));

    v_count := v_count + 1;
  end loop;

  if v_count > 0 then
    update public.group_invites
       set claimed_at = now()
     where email = v_email and claimed_at is null;
  end if;

  return v_count;
end $$;

-- ---------------------------------------------------------------------------
-- 6. Права
-- ---------------------------------------------------------------------------
revoke all on function public.lesson_save(uuid, uuid, date, text, time, text) from public, anon;
revoke all on function public.import_group_invites(uuid, jsonb) from public, anon;
revoke all on function public.group_invites_list(uuid) from public, anon;
revoke all on function public.group_invite_delete(uuid) from public, anon;
revoke all on function public.claim_group_invites() from public, anon;

grant execute on function public.lesson_save(uuid, uuid, date, text, time, text) to authenticated;
grant execute on function public.import_group_invites(uuid, jsonb) to authenticated;
grant execute on function public.group_invites_list(uuid) to authenticated;
grant execute on function public.group_invite_delete(uuid) to authenticated;
grant execute on function public.claim_group_invites() to authenticated;
