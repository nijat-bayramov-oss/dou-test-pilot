import { api } from '../lib/api';
import { ROLE_LABELS, type GroupMember, type Role } from '../lib/types';
import { badge, button, confirmDialog, el, formatDate, messageDialog } from '../ui/dom';
import {
  STUDENT_IMPORT_HINT,
  downloadStudentTemplate,
  parseStudents,
  readSheet,
} from '../lib/importing';
import type { Ctx, Tab } from '../app';
import { bankTab, examsTab } from './bank';
import { gradebookTab } from './gradebook';
import { attendanceTab } from './attendance';
import { scheduleTab } from './schedule';
import { analyticsTab } from './analytics';

export function staffPage(ctx: Ctx): HTMLElement {
  const identity = ctx.state.identity;
  if (!identity) return el('div');

  const isAdmin = identity.role === 'owner' || identity.role === 'admin';
  const pendingCount = ctx.state.pending.length;

  const tabs = el(
    'nav',
    { class: 'tabs tabs-lg' },
    tabButton(ctx, 'groups', 'Группы'),
    tabButton(ctx, 'questions', 'Банк вопросов'),
    tabButton(ctx, 'exams', 'Экзамены'),
    tabButton(ctx, 'gradebook', 'Ведомость'),
    tabButton(ctx, 'attendance', 'Посещаемость'),
    tabButton(ctx, 'schedule', 'Расписание'),
    tabButton(ctx, 'analytics', 'Аналитика'),
    tabButton(ctx, 'requests', pendingCount > 0 ? `Заявки (${pendingCount})` : 'Заявки'),
    isAdmin ? tabButton(ctx, 'access', 'Доступы') : null,
  );

  return el('div', { class: 'stack' }, tabs, staffBody(ctx, isAdmin));
}

function staffBody(ctx: Ctx, isAdmin: boolean): HTMLElement {
  switch (ctx.state.tab) {
    case 'questions':
      return bankTab(ctx);
    case 'exams':
      return examsTab(ctx);
    case 'gradebook':
      return gradebookTab(ctx);
    case 'attendance':
      return attendanceTab(ctx);
    case 'schedule':
      return scheduleTab(ctx);
    case 'analytics':
      return analyticsTab(ctx);
    case 'requests':
      return requestsTab(ctx);
    case 'access':
      return isAdmin ? accessTab(ctx) : groupsTab(ctx);
    default:
      return groupsTab(ctx);
  }
}

function tabButton(ctx: Ctx, tab: Tab, label: string): HTMLElement {
  return el(
    'button',
    {
      type: 'button',
      class: `tab${ctx.state.tab === tab ? ' is-active' : ''}`,
      onclick: () => ctx.setTab(tab),
    },
    label,
  );
}

function groupsTab(ctx: Ctx): HTMLElement {
  const input = el('input', {
    class: 'input',
    type: 'text',
    placeholder: 'Например, ПИ-21',
    maxlength: '120',
  });

  const create = () =>
    void ctx.run(async () => {
      const value = input.value.trim();
      if (value.length < 2) {
        ctx.notify('Введите название группы', 'error');
        return;
      }
      await api.createGroup(value);
      input.value = '';
      ctx.notify('Группа создана');
      await ctx.refresh();
    });

  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') create();
  });

  const groups = ctx.state.groups;
  const selected = ctx.state.selectedGroup;

  return el(
    'div',
    { class: 'stack' },
    el(
      'div',
      { class: 'card' },
      el('h2', {}, 'Новая группа'),
      el('div', { class: 'inline-form' }, input, button('Создать', create, 'primary')),
    ),
    el(
      'div',
      { class: 'card' },
      el('h2', {}, 'Группы'),
      groups.length === 0
        ? el('p', { class: 'muted' }, 'Групп пока нет. Создайте первую.')
        : el(
            'table',
            { class: 'table' },
            el(
              'thead',
              {},
              el(
                'tr',
                {},
                el('th', {}, 'Название'),
                el('th', {}, 'Статус'),
                el('th', {}, 'Участников'),
                el('th', {}, ''),
              ),
            ),
            el(
              'tbody',
              {},
              ...groups.map((group) =>
                el(
                  'tr',
                  { class: group.status === 'archived' ? 'is-muted' : '' },
                  el('td', {}, group.name),
                  el(
                    'td',
                    {},
                    group.status === 'active'
                      ? badge('активна', 'ok')
                      : badge('архив', 'neutral'),
                  ),
                  el('td', {}, String(group.members_count)),
                  el(
                    'td',
                    { class: 'cell-actions' },
                    button(
                      'Участники',
                      () => void ctx.selectGroup(group),
                      'ghost',
                    ),
                  ),
                ),
              ),
            ),
          ),
    ),
    selected ? membersCard(ctx) : null,
  );
}

function membersCard(ctx: Ctx): HTMLElement {
  const selected = ctx.state.selectedGroup;
  if (!selected) return el('div');

  const active = ctx.state.groupMembers.filter((member) => member.status === 'active');
  const removed = ctx.state.groupMembers.filter((member) => member.status !== 'active');

  const fileInput = el('input', {
    type: 'file',
    accept: '.xlsx,.xls,.csv',
    hidden: true,
    onchange: (event: Event) => {
      const input = event.target as HTMLInputElement;
      const file = input.files?.[0];
      input.value = '';
      if (file) void importStudents(ctx, selected.id, file);
    },
  });

  return el(
    'div',
    { class: 'card' },
    el(
      'div',
      { class: 'card-head' },
      el(
        'div',
        {},
        el('h2', {}, 'Участники: ' + selected.name),
        el('p', { class: 'muted small' }, STUDENT_IMPORT_HINT),
      ),
      el(
        'span',
        { class: 'row-actions no-print' },
        button('Шаблон XLSX', () => void downloadStudentTemplate(), 'ghost'),
        button('Импорт учащихся', () => fileInput.click(), 'ghost'),
        button('Закрыть', () => ctx.closeGroup(), 'ghost'),
        fileInput,
      ),
    ),
    active.length === 0
      ? el('p', { class: 'muted' }, 'В группе пока никто не состоит.')
      : el(
          'table',
          { class: 'table' },
          el(
            'thead',
            {},
            el(
              'tr',
              {},
              el('th', {}, 'ФИО'),
              el('th', {}, 'Email'),
              el('th', {}, 'Вступил'),
              el('th', {}, ''),
            ),
          ),
          el(
            'tbody',
            {},
            ...active.map((member) =>
              el(
                'tr',
                {},
                el('td', {}, member.full_name || '—'),
                el('td', {}, member.email || '—'),
                el('td', {}, formatDate(member.joined_at)),
                el(
                  'td',
                  { class: 'cell-actions' },
                  member.is_owner
                    ? badge('владелец', 'info')
                    : button(
                        'Исключить',
                        () => void excludeMember(ctx, selected.id, member),
                        'ghost',
                      ),
                ),
              ),
            ),
          ),
        ),
    removedBlock(ctx, selected.id, removed),
    invitesBlock(ctx),
  );
}

function removedBlock(ctx: Ctx, groupId: string, removed: GroupMember[]): HTMLElement | null {
  if (removed.length === 0) return null;

  return el(
    'div',
    { class: 'invite-block' },
    el('h3', { class: 'section-title' }, 'Исключённые'),
    el(
      'p',
      { class: 'muted small' },
      'Не видят экзамены и материалы группы. Попытки и оценки сохранены — при восстановлении доступ вернётся вместе с прежними результатами.',
    ),
    el(
      'ul',
      { class: 'plain-list' },
      ...removed.map((member) =>
        el(
          'li',
          {},
          el(
            'div',
            {},
            el('span', { class: 'list-title' }, member.full_name || 'Без имени'),
            el('span', { class: 'muted small' }, member.email || '—'),
          ),
          button(
            'Вернуть',
            () => void restoreMember(ctx, groupId, member),
            'ghost',
          ),
        ),
      ),
    ),
  );
}

async function excludeMember(ctx: Ctx, groupId: string, member: GroupMember): Promise<void> {
  const confirmed = await confirmDialog({
    title: 'Исключить учащегося?',
    message:
      (member.full_name || member.email || 'Учащийся') +
      ' потеряет доступ к экзаменам этой группы. Незавершённые попытки будут закрыты, сданные работы и оценки сохранятся.',
    confirmLabel: 'Исключить',
    danger: true,
  });

  if (!confirmed) return;

  void ctx.run(async () => {
    await api.removeGroupMember(groupId, member.user_id);
    ctx.notify('Учащийся исключён');
    if (ctx.state.selectedGroup) {
      await ctx.selectGroup(ctx.state.selectedGroup);
    }
  });
}

async function restoreMember(ctx: Ctx, groupId: string, member: GroupMember): Promise<void> {
  const confirmed = await confirmDialog({
    title: 'Вернуть учащегося?',
    message:
      (member.full_name || member.email || 'Учащийся') +
      ' снова получит доступ к экзаменам группы. Прежние сданные работы и оценки сохранятся.',
    confirmLabel: 'Вернуть',
  });

  if (!confirmed) return;

  void ctx.run(async () => {
    await api.restoreGroupMember(groupId, member.user_id);
    ctx.notify('Учащийся возвращён в группу');
    if (ctx.state.selectedGroup) {
      await ctx.selectGroup(ctx.state.selectedGroup);
    }
  });
}

function invitesBlock(ctx: Ctx): HTMLElement | null {
  const invites = ctx.state.groupInvites;

  if (invites.length === 0) return null;

  return el(
    'div',
    { class: 'invite-block' },
    el('h3', { class: 'section-title' }, 'Ожидают регистрации'),
    el(
      'p',
      { class: 'muted small' },
      'Эти учащиеся появятся в группе автоматически после регистрации с указанным email.',
    ),
    el(
      'ul',
      { class: 'plain-list' },
      ...invites.map((invite) =>
        el(
          'li',
          {},
          el(
            'div',
            {},
            el('span', { class: 'list-title' }, invite.full_name || 'Без имени'),
            el('span', { class: 'muted small' }, invite.email),
          ),
          button(
            'Удалить',
            () => void removeInvite(ctx, invite.id),
            'ghost',
          ),
        ),
      ),
    ),
  );
}

async function importStudents(ctx: Ctx, groupId: string, file: File): Promise<void> {
  void ctx.run(async () => {
    let rows: string[][];

    try {
      rows = await readSheet(file);
    } catch (error) {
      ctx.notify(error instanceof Error ? error.message : String(error), 'error');
      return;
    }

    const parsed = parseStudents(rows);

    if (parsed.errors.length > 0) {
      await messageDialog({
        title: 'Проверьте файл',
        message: 'Импорт не начат: в файле есть ошибки.',
        details: parsed.errors.slice(0, 12),
        confirmLabel: 'Закрыть',
      });
      return;
    }

    const confirmed = await confirmDialog({
      title: 'Импорт учащихся',
      message:
        'Добавить ' +
        parsed.items.length +
        ' учащихся в группу «' +
        (ctx.state.selectedGroup?.name ?? '') +
        '»?',
      confirmLabel: 'Импортировать',
    });

    if (!confirmed) return;

    const result = await api.importInvites(
      groupId,
      parsed.items.map((item) => ({ email: item.email, full_name: item.full_name })),
    );

    ctx.notify(
      'Добавлено в группу: ' +
        result.added +
        '. Приглашений до регистрации: ' +
        result.invited +
        '.',
    );

    if (ctx.state.selectedGroup) {
      await ctx.selectGroup(ctx.state.selectedGroup);
    }

    await ctx.refresh();
  });
}

async function removeInvite(ctx: Ctx, inviteId: string): Promise<void> {
  const confirmed = await confirmDialog({
    title: 'Удалить приглашение?',
    message:
      'Пользователь с этим email не будет автоматически добавлен в группу. Уже вступившие участники не затрагиваются.',
    confirmLabel: 'Удалить',
    danger: true,
  });

  if (!confirmed) return;

  void ctx.run(async () => {
    await api.deleteInvite(inviteId);
    ctx.notify('Приглашение удалено');

    if (ctx.state.selectedGroup) {
      await ctx.selectGroup(ctx.state.selectedGroup);
    }
  });
}

function requestsTab(ctx: Ctx): HTMLElement {
  const requests = ctx.state.pending;

  return el(
    'div',
    { class: 'card' },
    el('h2', {}, 'Заявки на группы'),
    requests.length === 0
      ? el('p', { class: 'muted' }, 'Новых заявок нет.')
      : el(
          'ul',
          { class: 'plain-list' },
          ...requests.map((request) =>
            el(
              'li',
              {},
              el(
                'div',
                {},
                el('span', { class: 'list-title' }, request.proposed_name),
                el(
                  'span',
                  { class: 'muted small' },
                  (request.target_group_id ? 'вступление в группу' : 'новая группа') +
                    ' · ' +
                    (request.student_name || request.student_email || 'учащийся') +
                    ' · ' +
                    formatDate(request.created_at),
                ),
              ),
              el(
                'div',
                { class: 'row-actions' },
                button(
                  'Одобрить',
                  () =>
                    void ctx.run(async () => {
                      await api.reviewRequest(request.id, true);
                      ctx.notify('Заявка одобрена');
                      await ctx.refresh();
                    }),
                  'primary',
                ),
                button(
                  'Отклонить',
                  () =>
                    void ctx.run(async () => {
                      await api.reviewRequest(request.id, false);
                      ctx.notify('Заявка отклонена');
                      await ctx.refresh();
                    }),
                  'danger',
                ),
              ),
            ),
          ),
        ),
  );
}

function accessTab(ctx: Ctx): HTMLElement {
  const identity = ctx.state.identity;
  if (!identity) return el('div');

  const isOwner = identity.role === 'owner';
  const roles: Role[] = isOwner
    ? ['student', 'teacher', 'admin', 'owner']
    : ['student', 'teacher'];

  return el(
    'div',
    { class: 'card' },
    el('h2', {}, 'Доступы'),
    el(
      'p',
      { class: 'muted' },
      'Преподаватель сначала регистрируется как учащийся, затем владелец или администратор повышает его роль. Роль владельца меняется только владельцем.',
    ),
    el(
      'table',
      { class: 'table' },
      el(
        'thead',
        {},
        el(
          'tr',
          {},
          el('th', {}, 'ФИО'),
          el('th', {}, 'Email'),
          el('th', {}, 'Роль'),
        ),
      ),
      el(
        'tbody',
        {},
        ...ctx.state.members.map((member) => {
          const select = el(
            'select',
            { class: 'select', disabled: member.user_id === identity.userId },
            ...roles.map((role) =>
              el(
                'option',
                { value: role, selected: role === member.role },
                ROLE_LABELS[role],
              ),
            ),
          );

          select.addEventListener('change', () => {
            const nextRole = select.value as Role;
            void ctx.run(async () => {
              await api.setRole(member.user_id, nextRole);
              ctx.notify('Роль обновлена');
              await ctx.refresh();
            });
          });

          return el(
            'tr',
            {},
            el('td', {}, member.full_name || '—'),
            el('td', {}, member.email || '—'),
            el('td', {}, select),
          );
        }),
      ),
    ),
  );
}
