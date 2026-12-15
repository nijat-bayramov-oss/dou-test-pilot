import { api } from '../lib/api';
import {
  examsApi,
  KIND_LABELS,
  type AttemptPolicy,
  type MyAttempt,
  type QuestionKind,
  type ReviewRow,
  type StudentExam,
} from '../lib/exams';
import { STATUS_LABELS, type GroupOverview, type Json } from '../lib/types';
import { badge, button, el, formatDate } from '../ui/dom';
import type { Ctx, StudentTab } from '../app';
import { attemptPage } from './exam';
import { studentAttendanceTab } from './attendance';
import { studentScheduleTab } from './schedule';

export function studentPage(ctx: Ctx): HTMLElement {
  if (ctx.state.attempt) return attemptPage(ctx);

  return el('div', { class: 'stack' }, studentTabs(ctx), studentBody(ctx));
}

function studentTabs(ctx: Ctx): HTMLElement {
  const pending = ctx.state.myRequests.filter((request) => request.status === 'pending').length;

  return el(
    'nav',
    { class: 'tabs tabs-lg' },
    studentTabButton(ctx, 'exams', 'Экзамены'),
    studentTabButton(ctx, 'schedule', 'Расписание'),
    studentTabButton(ctx, 'group', 'Моя группа'),
    studentTabButton(ctx, 'requests', pending > 0 ? `Заявки (${pending})` : 'Заявки'),
    studentTabButton(ctx, 'results', 'Результаты'),
    studentTabButton(ctx, 'attendance', 'Посещаемость'),
  );
}

function studentTabButton(ctx: Ctx, tab: StudentTab, label: string): HTMLElement {
  return el(
    'button',
    {
      type: 'button',
      class: `tab${ctx.state.studentTab === tab ? ' is-active' : ''}`,
      onclick: () => ctx.setStudentTab(tab),
    },
    label,
  );
}

function studentBody(ctx: Ctx): HTMLElement {
  switch (ctx.state.studentTab) {
    case 'schedule':
      return studentScheduleTab(ctx);
    case 'group':
      return groupTab(ctx);
    case 'requests':
      return requestsTab(ctx);
    case 'results':
      return resultsTab(ctx);
    case 'attendance':
      return studentAttendanceTab(ctx);
    default:
      return examsTab(ctx);
  }
}

// ---------------------------------------------------------------------------
// Экзамены
// ---------------------------------------------------------------------------

function myGroups(ctx: Ctx): GroupOverview[] {
  return ctx.state.groups.filter((group) => group.is_member && group.status === 'active');
}

function examsTab(ctx: Ctx): HTMLElement {
  const mine = myGroups(ctx);

  return el(
    'div',
    { class: 'stack' },
    mine.length === 0
      ? el(
          'div',
          { class: 'card notice' },
          el('h2', {}, 'Вы пока без группы'),
          el(
            'p',
            { class: 'muted' },
            'Экзамены появляются после того, как преподаватель одобрит заявку на вступление в группу.',
          ),
          button('Перейти к группам', () => ctx.setStudentTab('group'), 'primary'),
        )
      : null,
    examsSection(ctx),
  );
}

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
        exam.best_score !== null
          ? exam.passed
            ? badge('сдано', 'ok')
            : badge('не сдано', 'warn')
          : null,
      ),
    ),
    el(
      'span',
      { class: 'muted small' },
      'Вопросов: ' +
        exam.questions_count +
        ' · макс. балл: ' +
        exam.max_score +
        ' · порог: ' +
        (exam.pass_percent ?? 60) +
        '%' +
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

// ---------------------------------------------------------------------------
// Группы
// ---------------------------------------------------------------------------

function groupTab(ctx: Ctx): HTMLElement {
  const mine = myGroups(ctx);
  const available = ctx.state.groups.filter(
    (group) => group.status === 'active' && !group.is_member,
  );

  return el(
    'div',
    { class: 'stack' },
    mine.length > 0 ? sectionMyGroup(mine) : noGroupNotice(),
    sectionAvailable(available, ctx),
  );
}

function noGroupNotice(): HTMLElement {
  return el(
    'div',
    { class: 'card notice' },
    el('h2', {}, 'Вы пока без группы'),
    el(
      'p',
      { class: 'muted' },
      'Подайте заявку на вступление в существующую группу или предложите своё название во вкладке «Заявки».',
    ),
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
                        ctx.setStudentTab('requests');
                        await ctx.refresh();
                      }),
                    'primary',
                  ),
            ),
          ),
        ),
  );
}

// ---------------------------------------------------------------------------
// Заявки
// ---------------------------------------------------------------------------

function requestsTab(ctx: Ctx): HTMLElement {
  return el(
    'div',
    { class: 'stack' },
    sectionMyRequests(ctx),
    sectionRequest(ctx),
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
      'Если вашей группы нет в списке, отправьте название. До одобрения преподавателем группа не появится и доступ к тестам не откроется. Если название совпадает с существующей группой, это будет заявка на вступление.',
    ),
    el('div', { class: 'inline-form' }, input, button('Отправить заявку', submit, 'primary')),
  );
}

function sectionMyRequests(ctx: Ctx): HTMLElement {
  const requests = ctx.state.myRequests;

  return el(
    'div',
    { class: 'card' },
    el('h2', {}, 'Мои заявки'),
    requests.length === 0
      ? el(
          'p',
          { class: 'muted' },
          'Заявок пока нет. Выберите группу во вкладке «Моя группа» или предложите новую ниже.',
        )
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

// ---------------------------------------------------------------------------
// Результаты
// ---------------------------------------------------------------------------

function resultsTab(ctx: Ctx): HTMLElement {
  const attempts = ctx.state.myAttempts;

  if (attempts.length === 0) {
    return el(
      'div',
      { class: 'card' },
      el('h2', {}, 'Мои результаты'),
      el(
        'p',
        { class: 'muted' },
        'Здесь появятся сданные работы с баллами и датами. Начните попытку во вкладке «Экзамены».',
      ),
    );
  }

  let current: MyAttempt | null = null;
  let rows: ReviewRow[] | null = null;
  let loading = false;
  let failed: string | null = null;

  const host = el('div', { class: 'stack' });

  const render = (): void => {
    const children: Node[] = [resultsList(attempts, current, open)];

    if (current) {
      children.push(
        reviewCard({
          attempt: current,
          rows,
          loading,
          failed,
          onClose: () => {
            current = null;
            rows = null;
            failed = null;
            render();
          },
        }),
      );
    }

    host.replaceChildren(...children);
  };

  const open = (attempt: MyAttempt): void => {
    current = attempt;
    rows = null;
    loading = true;
    failed = null;
    render();

    void examsApi
      .reviewAttempt(attempt.attempt_id)
      .then((result) => {
        if (current?.attempt_id !== attempt.attempt_id) return;
        rows = result;
        loading = false;
        render();
        host
          .querySelector('.review-card')
          ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      })
      .catch((error: unknown) => {
        if (current?.attempt_id !== attempt.attempt_id) return;
        loading = false;
        failed = error instanceof Error ? error.message : String(error);
        render();
      });
  };

  render();
  return host;
}

function resultsList(
  attempts: MyAttempt[],
  current: MyAttempt | null,
  onOpen: (attempt: MyAttempt) => void,
): HTMLElement {
  return el(
    'div',
    { class: 'card' },
    el('h2', {}, 'Мои результаты'),
    el(
      'p',
      { class: 'muted small' },
      'Нажмите «Разбор», чтобы увидеть свои ответы, правильные варианты и начисленные баллы.',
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
          el('th', {}, 'Экзамен'),
          el('th', {}, 'Попытка'),
          el('th', {}, 'Статус'),
          el('th', {}, 'Баллы'),
          el('th', {}, 'Порог'),
          el('th', {}, 'Итог'),
          el('th', {}, 'Завершена'),
          el('th', {}, ''),
        ),
      ),
      el(
        'tbody',
        {},
        ...attempts.map((attempt) =>
          el(
            'tr',
            { class: current?.attempt_id === attempt.attempt_id ? 'is-selected' : null },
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
                ? badge('завершена', 'ok')
                : badge('не завершена', 'warn'),
            ),
            el(
              'td',
              {},
              attempt.score === null ? '—' : attempt.score + ' / ' + (attempt.max_score ?? 0),
            ),
            el('td', {}, (attempt.pass_percent ?? 60) + '%'),
            el(
              'td',
              {},
              attempt.passed ? badge('сдано', 'ok') : badge('не сдано', 'warn'),
            ),
            el('td', {}, attempt.submitted_at ? formatDate(attempt.submitted_at) : '—'),
            el(
              'td',
              {},
              attempt.status === 'submitted'
                ? button('Разбор', () => onOpen(attempt), 'ghost')
                : el('span', { class: 'muted small' }, '—'),
            ),
          ),
        ),
      ),
    ),
  );
}

interface ReviewProps {
  attempt: MyAttempt;
  rows: ReviewRow[] | null;
  loading: boolean;
  failed: string | null;
  onClose: () => void;
}

function reviewCard(props: ReviewProps): HTMLElement {
  const { attempt, rows, loading, failed, onClose } = props;

  const head = el(
    'div',
    { class: 'card-head' },
    el(
      'div',
      {},
      el('h2', {}, 'Разбор: ' + attempt.exam_title),
      el(
        'p',
        { class: 'muted small' },
        'Попытка №' +
          attempt.attempt_no +
          ' · баллы: ' +
          (attempt.score ?? 0) +
          ' / ' +
          (attempt.max_score ?? 0) +
          ' · порог: ' +
          (attempt.pass_percent ?? 60) +
          '% · ' +
          (attempt.passed ? 'сдано' : 'не сдано') +
          (attempt.submitted_at ? ' · завершена ' + formatDate(attempt.submitted_at) : ''),
      ),
    ),
    button('Закрыть', onClose, 'ghost'),
  );

  if (loading) {
    return el(
      'div',
      { class: 'card review-card' },
      head,
      el('p', { class: 'muted' }, 'Загрузка разбора…'),
    );
  }

  if (failed) {
    return el(
      'div',
      { class: 'card review-card' },
      head,
      el('p', { class: 'form-error' }, failed),
    );
  }

  if (!rows) return el('div', { class: 'card review-card' }, head);

  return el(
    'div',
    { class: 'card review-card' },
    head,
    el(
      'div',
      { class: 'stack' },
      ...rows.map((row) => reviewRow(row)),
    ),
  );
}

function reviewRow(row: ReviewRow): HTMLElement {
  return el(
    'div',
    { class: 'review-question' },
    el(
      'div',
      { class: 'row-between' },
      el(
        'div',
        {},
        el('span', { class: 'list-title' }, row.prompt),
        el('span', { class: 'muted small' }, KIND_LABELS[row.kind]),
      ),
      el(
        'span',
        { class: 'row-actions' },
        badge(row.awarded + ' / ' + row.points, row.is_correct ? 'ok' : 'warn'),
        row.is_correct ? badge('верно', 'ok') : badge('неверно', 'warn'),
      ),
    ),
    el(
      'div',
      { class: 'review-answers' },
      el(
        'span',
        {},
        el('span', { class: 'review-label' }, 'Ваш ответ: '),
        answerText(row.kind, row.answer, row.options),
      ),
      el(
        'span',
        {},
        el('span', { class: 'review-label' }, 'Правильный ответ: '),
        answerText(row.kind, row.correct, row.options),
      ),
    ),
  );
}

function answerText(kind: QuestionKind, value: Json, options: string[]): string {
  if (value === null || value === undefined) return '—';

  if (kind === 'text') {
    const text = String(value);
    return text.length > 0 ? text : '—';
  }

  if (kind === 'single') {
    const index = Number(value);
    return options[index] ?? String(value);
  }

  const list = Array.isArray(value) ? value : [];
  if (list.length === 0) return '—';
  return list.map((entry) => options[Number(entry)] ?? String(entry)).join(', ');
}
