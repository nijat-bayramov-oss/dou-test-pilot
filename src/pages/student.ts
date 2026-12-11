import { api } from '../lib/api';
import { examsApi, type AttemptPolicy, type StudentExam } from '../lib/exams';
import { STATUS_LABELS, type GroupOverview } from '../lib/types';
import { badge, button, el, formatDate } from '../ui/dom';
import type { Ctx } from '../app';
import { attemptPage } from './exam';

export function studentPage(ctx: Ctx): HTMLElement {
  if (ctx.state.attempt) return attemptPage(ctx);

  const { groups, myRequests } = ctx.state;
  const mine = groups.filter((group) => group.is_member && group.status === 'active');
  const available = groups.filter((group) => group.status === 'active' && !group.is_member);

  return el(
    'div',
    { class: 'stack' },
    examsSection(ctx),
    mine.length > 0
      ? sectionMyGroup(mine)
      : el(
          'div',
          { class: 'card notice' },
          el('h2', {}, 'Вы пока без группы'),
          el(
            'p',
            { class: 'muted' },
            'Подайте заявку на вступление в существующую группу или предложите своё название — преподаватель рассмотрит её.',
          ),
        ),
    sectionAvailable(available, ctx),
    sectionRequest(ctx),
    myRequests.length > 0 ? sectionMyRequests(ctx) : null,
    attemptsSection(ctx),
  );
}

// ---------------------------------------------------------------------------
// Экзамены
// ---------------------------------------------------------------------------

function policyTone(policy: AttemptPolicy): string {
  return policy === 'best' ? 'лучшая' : policy === 'first' ? 'первая' : 'последняя';
}

function examsSection(ctx: Ctx): HTMLElement {
  const exams = ctx.state.studentExams;

  return el(
    'div',
    { class: 'card' },
    el('h2', {}, 'Экзамены'),
    exams.length === 0
      ? el(
          'p',
          { class: 'muted' },
          'Опубликованных экзаменов пока нет. Они появятся здесь, когда преподаватель опубликует работу для вашей группы.',
        )
      : el(
          'ul',
          { class: 'plain-list' },
          ...exams.map((exam) => el('li', {}, ...examRow(ctx, exam))),
        ),
  );
}

function examRow(ctx: Ctx, exam: StudentExam): HTMLElement[] {
  const open = Boolean(exam.open_attempt_id);
  const exhausted = exam.max_attempts > 0 && exam.attempts_used >= exam.max_attempts && !open;

  const info = el(
    'div',
    { class: 'grow' },
    el(
      'div',
      { class: 'row-between' },
      el('span', { class: 'list-title' }, exam.title),
      el(
        'span',
        { class: 'row-actions' },
        badge(exam.group_name, 'info'),
        badge('учитывается: ' + policyTone(exam.attempt_policy), 'neutral'),
      ),
    ),
    el(
      'span',
      { class: 'muted small' },
      'Вопросов: ' +
        exam.questions_count +
        ' · макс. балл: ' +
        exam.max_score +
        ' · попыток: ' +
        exam.attempts_used +
        (exam.max_attempts > 0 ? ' из ' + exam.max_attempts : '') +
        (exam.time_limit_minutes ? ' · ' + exam.time_limit_minutes + ' мин' : '') +
        (exam.best_score !== null ? ' · лучший результат: ' + exam.best_score : ''),
    ),
  );

  const action = open
    ? button(
        'Продолжить',
        () => ctx.openAttempt(exam.open_attempt_id as string, exam, exam.open_deadline),
        'primary',
      )
    : exhausted
      ? badge('Попытки использованы', 'neutral')
      : button(
          'Начать попытку',
          () =>
            void ctx.run(async () => {
              const rows = await examsApi.startAttempt(exam.id);
              const started = rows[0];
              if (!started) throw new Error('Не удалось начать попытку');
              ctx.openAttempt(started.attempt_id, exam, started.deadline_at);
            }),
          'primary',
        );

  return [info, action];
}

function attemptsSection(ctx: Ctx): HTMLElement | null {
  const attempts = ctx.state.myAttempts;
  if (attempts.length === 0) return null;

  return el(
    'div',
    { class: 'card' },
    el('h2', {}, 'Мои результаты'),
    el(
      'table',
      { class: 'table' },
      el(
        'thead',
        {},
        el(
          'tr',
          {},
          el('th', {}, 'Экзамен'),
          el('th', {}, 'Попытка'),
          el('th', {}, 'Статус'),
          el('th', {}, 'Баллы'),
          el('th', {}, 'Завершена'),
        ),
      ),
      el(
        'tbody',
        {},
        ...attempts.map((attempt) =>
          el(
            'tr',
            {},
            el(
              'td',
              {},
              el('span', { class: 'list-title' }, attempt.exam_title),
              el('span', { class: 'muted small' }, attempt.group_name),
            ),
            el('td', {}, '№' + attempt.attempt_no),
            el(
              'td',
              {},
              attempt.status === 'submitted'
                ? badge('сдано', 'ok')
                : badge('не завершена', 'warn'),
            ),
            el(
              'td',
              {},
              attempt.score === null ? '—' : attempt.score + ' / ' + (attempt.max_score ?? 0),
            ),
            el('td', {}, attempt.submitted_at ? formatDate(attempt.submitted_at) : '—'),
          ),
        ),
      ),
    ),
  );
}

// ---------------------------------------------------------------------------
// Группы
// ---------------------------------------------------------------------------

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
    el(
      'p',
      { class: 'muted small' },
      'Вступление в группу — по заявке: преподаватель одобряет её в разделе «Заявки». До одобрения экзамены группы не видны.',
    ),
    groups.length === 0
      ? el('p', { class: 'muted' }, 'Пока нет активных групп, куда можно подать заявку.')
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
              group.has_pending
                ? badge('Заявка на рассмотрении', 'warn')
                : button(
                    'Подать заявку',
                    () =>
                      void ctx.run(async () => {
                        await api.joinGroup(group.id);
                        ctx.notify(
                          'Заявка отправлена. Доступ откроется после одобрения преподавателем.',
                        );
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
            el(
              'span',
              { class: 'muted small' },
              (request.target_group_id ? 'вступление в группу' : 'новая группа') +
                ' · от ' +
                formatDate(request.created_at),
            ),
          ),
          el(
            'span',
            { class: 'row-actions' },
            badge(
              STATUS_LABELS[request.status],
              request.status === 'approved'
                ? 'ok'
                : request.status === 'rejected'
                  ? 'warn'
                  : 'neutral',
            ),
            request.status === 'pending'
              ? button(
                  'Отозвать',
                  () =>
                    void ctx.run(async () => {
                      await api.withdrawRequest(request.id);
                      ctx.notify('Заявка отозвана');
                      await ctx.refresh();
                    }),
                  'ghost',
                )
              : null,
          ),
        ),
      ),
    ),
  );
}
