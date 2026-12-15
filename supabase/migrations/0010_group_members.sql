-- DOU-test 2.0 pilot — исключение и восстановление учащихся в группе
-- Учащийся исключается мягко: статус membership = 'removed', попытки и оценки
-- сохраняются. Доступ к экзаменам группы пропадает, ведомость и аналитика
-- перестают его учитывать. Восстановление возвращает доступ и прежние оценки.

-- ---------------------------------------------------------------------------
-- 1. Список участников: добавляем признак владельца группы
-- ---------------------------------------------------------------------------
drop function if exists public.group_members_list(uuid);

create function public.group_members_list(p_group_id uuid)
returns table (
  user_id uuid,
  full_name text,
  email text,
  joined_at timestamptz,
  status public.membership_status,
  is_owner boolean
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
    select gm.user_id,
           coalesce(p.full_name, ''),
           p.email,
           gm.joined_at,
           gm.status,
           (gm.user_id = g.owner_uid)
      from public.group_members gm
      join public.groups g on g.id = gm.group_id
      left join public.profiles p on p.id = gm.user_id
     where gm.group_id = p_group_id
     order by (gm.user_id = g.owner_uid) desc,
              (gm.status = 'removed'),
              lower(coalesce(p.full_name, '')),
              p.email;
end $$;

-- ---------------------------------------------------------------------------
-- 2. Исключить учащегося
-- ---------------------------------------------------------------------------
create or replace function public.group_member_remove(p_group_id uuid, p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_owner uuid;
  v_status public.membership_status;
begin
  if not (public.is_group_teacher(p_group_id) or public.is_admin()) then
    raise exception 'Недостаточно прав';
  end if;

  select g.owner_uid into v_owner
    from public.groups g
   where g.id = p_group_id;

  if v_owner is null then
    raise exception 'Группа не найдена';
  end if;

  if p_user_id is null then
    raise exception 'Участник не найден';
  end if;

  if p_user_id = v_owner then
    raise exception 'Нельзя исключить владельца группы';
  end if;

  select gm.status into v_status
    from public.group_members gm
   where gm.group_id = p_group_id and gm.user_id = p_user_id;

  if v_status is null then
    raise exception 'Участник не найден';
  end if;

  if v_status = 'removed' then
    raise exception 'Участник уже исключён';
  end if;

  update public.group_members
     set status = 'removed'
   where group_id = p_group_id and user_id = p_user_id;

  -- Незавершённые попытки в работах этой группы закрываем без оценки,
  -- чтобы исключённый не мог продолжить или сдать работу.
  delete from public.attempts a
   where a.student_id = p_user_id
     and a.status = 'in_progress'
     and a.exam_id in (select e.id from public.exams e where e.group_id = p_group_id);
end $$;

-- ---------------------------------------------------------------------------
-- 3. Вернуть учащегося в группу
-- ---------------------------------------------------------------------------
create or replace function public.group_member_restore(p_group_id uuid, p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_status public.membership_status;
begin
  if not (public.is_group_teacher(p_group_id) or public.is_admin()) then
    raise exception 'Недостаточно прав';
  end if;

  if not exists (select 1 from public.groups g where g.id = p_group_id) then
    raise exception 'Группа не найдена';
  end if;

  if p_user_id is null then
    raise exception 'Участник не найден';
  end if;

  select gm.status into v_status
    from public.group_members gm
   where gm.group_id = p_group_id and gm.user_id = p_user_id;

  if v_status is null then
    raise exception 'Участник не найден';
  end if;

  if v_status = 'active' then
    raise exception 'Участник уже состоит в группе';
  end if;

  update public.group_members
     set status = 'active',
         joined_at = now()
   where group_id = p_group_id and user_id = p_user_id;
end $$;

-- ---------------------------------------------------------------------------
-- 4. Права
-- ---------------------------------------------------------------------------
revoke all on function public.group_members_list(uuid) from public, anon;
revoke all on function public.group_member_remove(uuid, uuid) from public, anon;
revoke all on function public.group_member_restore(uuid, uuid) from public, anon;

grant execute on function public.group_members_list(uuid) to authenticated;
grant execute on function public.group_member_remove(uuid, uuid) to authenticated;
grant execute on function public.group_member_restore(uuid, uuid) to authenticated;
