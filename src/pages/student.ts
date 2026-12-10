import { api } from '../lib/api';
import { STATUS_LABELS, type GroupOverview } from '../lib/types';
import { badge, button, el, formatDate } from '../ui/dom';
import type { Ctx } from '../app';

export function studentPage(ctx: Ctx): HTMLElement {
  const { groups, myRequests } = ctx.state;
  const mine = groups.filter((group) => group.is_member && group.status === 'active');
  const available = groups.filter((group) => group.status === 'active' && !group.is_member);

  return el(
    'div',
    { class: 'stack' },
    mine.length > 0
      ? sectionMyGroup(mine)
      : el(
          'div',
          { class: 'card notice' },
          el('h2', {}, 'Вы пока без группы'),
          el(
            'p',
            { class: 'muted' },
            'Вступите в существующую группу или предложите своё название — преподаватель рассмотрит заявку.',
          ),
        ),
    sectionAvailable(available, ctx),
    sectionRequest(ctx),
    myRequests.length > 0 ? sectionMyRequests(ctx) : null,
  );
}

function sectionMyGroup(mine: GroupOverview[]): HTMLElement {
  return el(
    'div',
    { class: 'card' },
    el('h2', {}, 'Моя группа'),
    el(
      'ul',
      { class: 'plain-list' },
      ...mine.map((group) =>
        el(
          'li',
          {},
          el('span', { class: 'list-title' }, group.name),
          badge('участников: ' + group.members_count, 'ok'),
        ),
      ),
    ),
  );
}

function sectionAvailable(groups: GroupOverview[], ctx: Ctx): HTMLElement {
  return el(
    'div',
    { class: 'card' },
    el('h2', {}, 'Доступные группы'),
    groups.length === 0
      ? el('p', { class: 'muted' }, 'Пока нет активных групп, куда можно вступить.')
      : el(
          'ul',
          { class: 'plain-list' },
          ...groups.map((group) =>
            el(
              'li',
              {},
              el(
                'div',
                {},
                el('span', { class: 'list-title' }, group.name),
                el('span', { class: 'muted small' }, 'участников: ' + group.members_count),
              ),
              button(
                'Вступить',
                () =>
                  void ctx.run(async () => {
                    await api.joinGroup(group.id);
                    ctx.notify('Вы вступили в группу «' + group.name + '»');
                    await ctx.refresh();
                  }),
                'primary',
              ),
            ),
          ),
        ),
  );
}

function sectionRequest(ctx: Ctx): HTMLElement {
  const input = el('input', {
    class: 'input',
    type: 'text',
    placeholder: 'Например, ПИ-21',
    maxlength: '120',
  });

  const submit = () =>
    void ctx.run(async () => {
      const value = input.value.trim();
      if (value.length < 2) {
        ctx.notify('Введите название группы', 'error');
        return;
      }
      await api.requestGroup(value);
      input.value = '';
      ctx.notify('Заявка отправлена преподавателю');
      await ctx.refresh();
    });

  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') submit();
  });

  return el(
    'div',
    { class: 'card' },
    el('h2', {}, 'Предложить свою группу'),
    el(
      'p',
      { class: 'muted' },
      'Если вашей группы нет в списке, отправьте название. До одобрения преподавателем группа не появится и доступ к тестам не откроется.',
    ),
    el('div', { class: 'inline-form' }, input, button('Отправить заявку', submit, 'primary')),
  );
}

function sectionMyRequests(ctx: Ctx): HTMLElement {
  return el(
    'div',
    { class: 'card' },
    el('h2', {}, 'Мои заявки'),
    el(
      'ul',
      { class: 'plain-list' },
      ...ctx.state.myRequests.map((request) =>
        el(
          'li',
          {},
          el(
            'div',
            {},
            el('span', { class: 'list-title' }, request.proposed_name),
            el('span', { class: 'muted small' }, 'от ' + formatDate(request.created_at)),
          ),
          badge(
            STATUS_LABELS[request.status],
            request.status === 'approved' ? 'ok' : request.status === 'rejected' ? 'warn' : 'neutral',
          ),
        ),
      ),
    ),
  );
}
