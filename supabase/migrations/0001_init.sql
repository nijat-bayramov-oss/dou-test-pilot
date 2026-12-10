-- DOU-test 2.0 pilot — начальная схема
-- Пилот на вымышленных данных. Все записи идут через RPC-функции,
-- клиенту разрешено только чтение в рамках RLS.

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- Типы
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_type where typname = 'member_role') then
    execute 'create type public.member_role as enum (''owner'', ''admin'', ''teacher'', ''student'')';
  end if;
  if not exists (select 1 from pg_type where typname = 'group_status') then
    execute 'create type public.group_status as enum (''active'', ''archived'')';
  end if;
  if not exists (select 1 from pg_type where typname = 'membership_status') then
    execute 'create type public.membership_status as enum (''active'', ''removed'')';
  end if;
  if not exists (select 1 from pg_type where typname = 'request_status') then
    execute 'create type public.request_status as enum (''pending'', ''approved'', ''rejected'', ''withdrawn'')';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Таблицы
-- ---------------------------------------------------------------------------
create table if not exists public.profiles (
  id          uuid primary key references auth.users (id) on delete cascade,
  email       text,
  full_name   text not null default '',
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create table if not exists public.members (
  user_id     uuid primary key references auth.users (id) on delete cascade,
  role        public.member_role not null default 'student',
  created_at  timestamptz not null default now()
);

create table if not exists public.groups (
  id               uuid primary key default gen_random_uuid(),
  name             text not null,
  normalized_name  text not null,
  status           public.group_status not null default 'active',
  owner_uid        uuid not null references auth.users (id) on delete cascade,
  created_at       timestamptz not null default now(),
  archived_at      timestamptz,
  constraint groups_normalized_name_key unique (normalized_name)
);

create table if not exists public.group_members (
  group_id   uuid not null references public.groups (id) on delete cascade,
  user_id    uuid not null references auth.users (id) on delete cascade,
  status     public.membership_status not null default 'active',
  joined_at  timestamptz not null default now(),
  primary key (group_id, user_id)
);

create table if not exists public.group_requests (
  id               uuid primary key default gen_random_uuid(),
  user_id          uuid not null references auth.users (id) on delete cascade,
  proposed_name    text not null,
  normalized_name  text not null,
  target_group_id  uuid references public.groups (id) on delete set null,
  status           public.request_status not null default 'pending',
  reviewed_by      uuid references auth.users (id) on delete set null,
  reviewed_at      timestamptz,
  created_at       timestamptz not null default now()
);

create index if not exists group_members_user_idx on public.group_members (user_id);
create index if not exists group_requests_status_idx on public.group_requests (status, created_at);
create unique index if not exists group_requests_pending_uniq
  on public.group_requests (user_id, normalized_name)
  where status = 'pending';

-- ---------------------------------------------------------------------------
-- Вспомогательные функции (security definer — чтобы избежать рекурсии RLS)
-- ---------------------------------------------------------------------------
create or replace function public.normalize_name(p_name text)
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select lower(btrim(regexp_replace(normalize(coalesce(p_name, ''), NFKC), '\s+', ' ', 'g')));
$$;

create or replace function public.current_role()
returns public.member_role
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select m.role from public.members m where m.user_id = auth.uid();
$$;

create or replace function public.is_staff()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(public.current_role() in ('owner', 'admin', 'teacher'), false);
$$;

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(public.current_role() in ('owner', 'admin'), false);
$$;

create or replace function public.is_group_teacher(p_group_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.groups g
    where g.id = p_group_id and g.owner_uid = auth.uid()
  );
$$;

create or replace function public.is_group_member(p_group_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.group_members gm
    where gm.group_id = p_group_id and gm.user_id = auth.uid() and gm.status = 'active'
  );
$$;

create or replace function public.shares_group_with(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.group_members a
    join public.group_members b on b.group_id = a.group_id
    where a.user_id = auth.uid() and a.status = 'active'
      and b.user_id = p_user_id and b.status = 'active'
  );
$$;

-- ---------------------------------------------------------------------------
-- Профиль и роль создаются автоматически при регистрации
-- ---------------------------------------------------------------------------
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  insert into public.profiles (id, email, full_name)
  values (
    new.id,
    new.email,
    coalesce(new.raw_user_meta_data ->> 'full_name', '')
  )
  on conflict (id) do nothing;

  insert into public.members (user_id, role)
  values (new.id, 'student')
  on conflict (user_id) do nothing;

  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------------
alter table public.profiles       enable row level security;
alter table public.members        enable row level security;
alter table public.groups         enable row level security;
alter table public.group_members  enable row level security;
alter table public.group_requests enable row level security;

drop policy if exists profiles_select on public.profiles;
create policy profiles_select on public.profiles
  for select to authenticated
  using (
    id = auth.uid()
    or public.is_admin()
    or public.shares_group_with(id)
    or exists (
      select 1 from public.group_members gm
      join public.groups g on g.id = gm.group_id
      where gm.user_id = profiles.id and g.owner_uid = auth.uid()
    )
  );

drop policy if exists profiles_update_self on public.profiles;
create policy profiles_update_self on public.profiles
  for update to authenticated
  using (id = auth.uid())
  with check (id = auth.uid());

drop policy if exists members_select on public.members;
create policy members_select on public.members
  for select to authenticated
  using (user_id = auth.uid() or public.is_admin());

drop policy if exists groups_select on public.groups;
create policy groups_select on public.groups
  for select to authenticated
  using (
    status = 'active'
    or owner_uid = auth.uid()
    or public.is_group_member(id)
    or public.is_admin()
  );

drop policy if exists group_members_select on public.group_members;
create policy group_members_select on public.group_members
  for select to authenticated
  using (
    user_id = auth.uid()
    or public.is_group_teacher(group_id)
    or public.is_admin()
  );

drop policy if exists group_requests_select on public.group_requests;
create policy group_requests_select on public.group_requests
  for select to authenticated
  using (user_id = auth.uid() or public.is_staff());

-- ---------------------------------------------------------------------------
-- RPC: все записи только через эти функции
-- ---------------------------------------------------------------------------
create or replace function public.claim_owner()
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null then
    raise exception 'Требуется вход';
  end if;

  if exists (select 1 from public.members where role in ('owner', 'admin')) then
    raise exception 'Владелец уже назначен';
  end if;

  insert into public.members (user_id, role) values (auth.uid(), 'owner')
  on conflict (user_id) do update set role = 'owner';
end $$;

create or replace function public.groups_overview()
returns table (
  id uuid,
  name text,
  status public.group_status,
  members_count bigint,
  is_member boolean,
  is_owner boolean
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
    (g.owner_uid = auth.uid())
  from public.groups g
  where public.is_staff()
     or g.status = 'active'
     or public.is_group_member(g.id)
  order by g.status, lower(g.name);
$$;

create or replace function public.my_requests()
returns table (
  id uuid,
  proposed_name text,
  status public.request_status,
  created_at timestamptz,
  reviewed_at timestamptz
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select r.id, r.proposed_name, r.status, r.created_at, r.reviewed_at
  from public.group_requests r
  where r.user_id = auth.uid()
  order by r.created_at desc;
$$;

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
    join public.profiles p on p.id = r.user_id
    where r.status = 'pending'
    order by r.created_at;
end $$;

create or replace function public.create_group(p_name text)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_name text := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
  v_norm text := public.normalize_name(p_name);
  v_id   uuid;
begin
  if not public.is_staff() then
    raise exception 'Создавать группы может только преподаватель';
  end if;

  if char_length(v_name) < 2 then
    raise exception 'Название группы слишком короткое';
  end if;

  if char_length(v_name) > 120 then
    raise exception 'Название группы слишком длинное';
  end if;

  if exists (select 1 from public.groups g where g.normalized_name = v_norm) then
    raise exception 'Группа с таким названием уже существует';
  end if;

  insert into public.groups (name, normalized_name, owner_uid)
  values (v_name, v_norm, auth.uid())
  returning id into v_id;

  return v_id;
end $$;

create or replace function public.join_group(p_group_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_status public.group_status;
begin
  if auth.uid() is null then
    raise exception 'Требуется вход';
  end if;

  select g.status into v_status from public.groups g where g.id = p_group_id;

  if v_status is null then
    raise exception 'Группа не найдена';
  end if;

  if v_status <> 'active' then
    raise exception 'Группа архивирована';
  end if;

  insert into public.group_members (group_id, user_id, status)
  values (p_group_id, auth.uid(), 'active')
  on conflict (group_id, user_id) do update set status = 'active';
end $$;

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
begin
  if auth.uid() is null then
    raise exception 'Требуется вход';
  end if;

  if char_length(v_name) < 2 then
    raise exception 'Название группы слишком короткое';
  end if;

  if exists (select 1 from public.groups g where g.normalized_name = v_norm and g.status = 'active') then
    raise exception 'Такая группа уже есть — просто вступите в неё';
  end if;

  insert into public.group_requests (user_id, proposed_name, normalized_name)
  values (auth.uid(), v_name, v_norm)
  returning id into v_id;

  return v_id;
end $$;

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

  if not p_approve then
    update public.group_requests
       set status = 'rejected', reviewed_by = auth.uid(), reviewed_at = now()
     where id = p_request_id;
    return;
  end if;

  v_group := v_req.target_group_id;

  if v_group is null then
    -- Ищем группу с таким же названием: она могла появиться, пока заявка висела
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

create or replace function public.set_member_role(p_user_id uuid, p_role public.member_role)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_actor public.member_role := public.current_role();
  v_owners int;
begin
  if v_actor is null or v_actor not in ('owner', 'admin') then
    raise exception 'Недостаточно прав';
  end if;

  if p_user_id = auth.uid() then
    raise exception 'Нельзя изменить собственную роль';
  end if;

  if v_actor = 'admin' and p_role in ('owner', 'admin') then
    raise exception 'Администратор не может назначать администраторов';
  end if;

  if p_role = 'owner' and v_actor <> 'owner' then
    raise exception 'Только владелец может передать владение';
  end if;

  select count(*) into v_owners from public.members where role = 'owner';

  if v_owners <= 1 and exists (
    select 1 from public.members where user_id = p_user_id and role = 'owner'
  ) then
    raise exception 'Нельзя снять последнего владельца';
  end if;

  update public.members set role = p_role where user_id = p_user_id;

  if not found then
    raise exception 'Участник не найден';
  end if;
end $$;

create or replace function public.system_state()
returns table (has_owner boolean, current_role public.member_role)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select
    exists (select 1 from public.members where role in ('owner', 'admin')),
    public.current_role();
$$;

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
    join public.profiles p on p.id = gm.user_id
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
    join public.profiles p on p.id = m.user_id
    order by m.role, lower(coalesce(p.full_name, '')), p.email;
end $$;

-- ---------------------------------------------------------------------------
-- Права
-- ---------------------------------------------------------------------------
revoke all on function public.claim_owner() from public, anon;
revoke all on function public.create_group(text) from public, anon;
revoke all on function public.join_group(uuid) from public, anon;
revoke all on function public.request_group(text) from public, anon;
revoke all on function public.review_group_request(uuid, boolean) from public, anon;
revoke all on function public.set_member_role(uuid, public.member_role) from public, anon;
revoke all on function public.pending_requests() from public, anon;
revoke all on function public.groups_overview() from public, anon;
revoke all on function public.my_requests() from public, anon;
revoke all on function public.system_state() from public, anon;
revoke all on function public.group_members_list(uuid) from public, anon;
revoke all on function public.members_list() from public, anon;

grant usage on schema public to anon, authenticated;

grant select on public.profiles, public.members, public.groups,
                public.group_members, public.group_requests
  to authenticated;

grant update (full_name, updated_at) on public.profiles to authenticated;

grant execute on function public.claim_owner() to authenticated;
grant execute on function public.create_group(text) to authenticated;
grant execute on function public.join_group(uuid) to authenticated;
grant execute on function public.request_group(text) to authenticated;
grant execute on function public.review_group_request(uuid, boolean) to authenticated;
grant execute on function public.set_member_role(uuid, public.member_role) to authenticated;
grant execute on function public.pending_requests() to authenticated;
grant execute on function public.groups_overview() to authenticated;
grant execute on function public.my_requests() to authenticated;
grant execute on function public.system_state() to authenticated;
grant execute on function public.group_members_list(uuid) to authenticated;
grant execute on function public.members_list() to authenticated;
grant execute on function public.current_role() to authenticated;
grant execute on function public.is_staff() to authenticated;
grant execute on function public.is_admin() to authenticated;
