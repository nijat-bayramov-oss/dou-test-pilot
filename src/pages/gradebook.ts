import type { Ctx } from '../app';
import {
  POLICY_LABELS,
  type Gradebook,
  type GradebookCell,
  type GradebookExam,
  type GradebookStudent,
} from '../lib/exams';
import { badge, button, el, formatDate } from '../ui/dom';
import { groupSelector, selectableGroups } from './bank';

export function gradebookTab(ctx: Ctx): HTMLElement {
  const groups = selectableGroups(ctx);

  if (groups.length === 0) {
    return el(
      'div',
      { class: 'card notice' },
      el('h2', {}, 'Сначала создайте группу'),
      el(
        'p',
        { class: 'muted' },
        'Ведомость строится по группе. Перейдите на вкладку «Группы» и создайте первую.',
      ),
    );
  }

  const groupId = ctx.state.activeGroupId ?? groups[0].id;
  const data = ctx.state.gradebook;
  const fresh = data && data.group_id === groupId ? data : null;

  return el(
    'div',
    { class: 'stack' },
    groupSelector(
      ctx,
      groups,
      'Ведомость собирается из сданных работ: отметку нельзя стереть или изменить вручную, она вычисляется из попыток по правилу экзамена.',
    ),
    fresh
      ? gradebookCard(ctx, fresh)
      : el(
          'div',
          { class: 'card' },
          el('p', { class: 'muted' }, 'Загрузка ведомости…'),
        ),
  );
}

function gradebookCard(ctx: Ctx, data: Gradebook): HTMLElement {
  const open = new Set<string>();
  const tableHost = el('div', { class: 'table-wrap' });

  const render = (): void => {
    tableHost.replaceChildren(matrix(data, open, render));
  };
  render();

  const hasData = data.exams.length > 0 && data.students.length > 0;

  return el(
    'div',
    { class: 'stack' },
    summary(data),
    el(
      'div',
      { class: 'card' },
      el(
        'div',
        { class: 'card-head no-print' },
        el(
          'div',
          {},
          el('h2', {}, 'Ведомость: ' + data.group_name),
          el(
            'p',
            { class: 'muted small' },
            'Нажмите на отметку, чтобы увидеть все попытки: даты, номера и баллы.',
          ),
        ),
        el(
          'span',
          { class: 'row-actions' },
          button('Обновить', () => void ctx.refresh(), 'ghost'),
          button('Печать', () => window.print(), 'ghost'),
          button(
            'Экспорт XLSX',
            () =>
              void ctx.run(async () => {
                await exportGradebook(data);
                ctx.notify('Файл ведомости сформирован');
              }),
            'primary',
          ),
        ),
      ),
      hasData
        ? tableHost
        : el(
            'div',
            { class: 'empty-state' },
            el(
              'h3',
              {},
              data.exams.length === 0
                ? 'Нет опубликованных работ'
                : 'В группе пока нет учащихся',
            ),
            el(
              'p',
              { class: 'muted' },
              data.exams.length === 0
                ? 'Опубликуйте экзамен на вкладке «Экзамены» — он появится здесь колонкой с датой и максимальным баллом.'
                : 'Учащиеся появятся в ведомости после одобрения их заявок на вступление.',
            ),
          ),
    ),
    legend(data),
  );
}

function summary(data: Gradebook): HTMLElement {
  const students = data.students.length;
  const exams = data.exams.length;
  const averages = data.students
    .map((student) => student.average_percent)
    .filter((value): value is number => value !== null);
  const groupAverage =
    averages.length > 0 ? averages.reduce((sum, value) => sum + value, 0) / averages.length : null;

  return el(
    'div',
    { class: 'stat-grid' },
    stat('Учащихся', String(students)),
    stat('Работ', String(exams)),
    stat(
      'Средний результат',
      groupAverage === null ? '—' : groupAverage.toFixed(1) + '%',
    ),
    stat(
      'Сдали работы',
      String(data.exams.reduce((sum, exam) => sum + exam.passed_count, 0)),
    ),
  );
}

function stat(label: string, value: string): HTMLElement {
  return el(
    'div',
    { class: 'stat' },
    el('span', { class: 'stat-value' }, value),
    el('span', { class: 'stat-label' }, label),
  );
}

function matrix(
  data: Gradebook,
  open: Set<string>,
  rerender: () => void,
): HTMLElement {
  const rows: HTMLElement[] = [];

  for (const student of data.students) {
    const cells = new Map(student.cells.map((cell) => [cell.exam_id, cell]));

    rows.push(
      el(
        'tr',
        {},
        el(
          'th',
          { class: 'student-cell', scope: 'row' },
          el('span', { class: 'list-title' }, student.full_name || student.email || 'Без имени'),
          student.email && student.full_name
            ? el('span', { class: 'muted small' }, student.email)
            : null,
        ),
        ...data.exams.map((exam) => matrixCell(student, exam, cells.get(exam.id), open, rerender)),
        el(
          'td',
          { class: 'average-cell' },
          student.average_percent === null
            ? el('span', { class: 'muted' }, '—')
            : badge(student.average_percent.toFixed(1) + '%', toneFor(student.average_percent)),
          el(
            'span',
            { class: 'muted small' },
            student.total_max > 0 ? student.total_score + ' / ' + student.total_max : '',
          ),
        ),
      ),
    );

    for (const exam of data.exams) {
      const key = student.user_id + ':' + exam.id;
      if (!open.has(key)) continue;

      const cell = cells.get(exam.id);
      rows.push(detailRow(student, exam, cell, data.exams.length + 2));
    }
  }

  return el(
    'table',
    { class: 'table gradebook' },
    el(
      'thead',
      {},
      el(
        'tr',
        {},
        el('th', { class: 'student-cell', scope: 'col' }, 'Учащийся'),
        ...data.exams.map((exam) =>
          el(
            'th',
            { scope: 'col', class: 'exam-col' },
            el('span', { class: 'cell-title' }, exam.title),
            el(
              'span',
              { class: 'cell-sub' },
              formatDate(exam.published_at) +
                ' · макс. ' +
                exam.max_score +
                ' б. · порог ' +
                (exam.pass_percent ?? 60) +
                '% · ' +
                POLICY_LABELS[exam.policy],
            ),
            exam.status === 'archived' ? badge('архив', 'neutral') : null,
          ),
        ),
        el('th', { scope: 'col', class: 'average-cell' }, 'Средний'),
      ),
    ),
    el('tbody', {}, ...rows),
    el(
      'tfoot',
      {},
      el(
        'tr',
        {},
        el('th', { class: 'student-cell', scope: 'row' }, 'Средний по работе'),
        ...data.exams.map((exam) =>
          el(
            'td',
            { class: 'average-cell' },
            exam.average_percent === null
              ? el('span', { class: 'muted' }, '—')
              : badge(exam.average_percent.toFixed(1) + '%', toneFor(exam.average_percent)),
            el(
              'span',
              { class: 'muted small' },
              'сдали: ' + exam.passed_count + ' из ' + data.students.length,
            ),
          ),
        ),
        el('td', {}),
      ),
    ),
  );
}

function matrixCell(
  student: GradebookStudent,
  exam: GradebookExam,
  cell: GradebookCell | undefined,
  open: Set<string>,
  rerender: () => void,
): HTMLElement {
  const attempts = cell?.attempts ?? [];
  const key = student.user_id + ':' + exam.id;

  if (attempts.length === 0) {
    return el('td', { class: 'grade-cell is-empty' }, el('span', { class: 'muted' }, '—'));
  }

  const score = cell?.score ?? null;
  const percent =
    score !== null && exam.max_score > 0 ? (score * 100) / exam.max_score : null;

  const content: HTMLElement[] = [];

  if (score === null) {
    content.push(
      el(
        'span',
        { class: 'grade-value is-muted' },
        cell?.in_progress ? 'идёт…' : 'нет оценки',
      ),
    );
  } else {
    content.push(
      el(
        'span',
        { class: 'grade-value' + (cell?.passed === false ? ' is-failing' : '') },
        String(score),
        el('span', { class: 'grade-max' }, ' / ' + exam.max_score),
      ),
    );
  }

  if (attempts.length > 1) {
    content.push(el('span', { class: 'muted small' }, 'попыток: ' + attempts.length));
  }

  if (cell?.in_progress) {
    content.push(badge('есть открытая', 'warn'));
  }

  return el(
    'td',
    { class: 'grade-cell' },
    el(
      'button',
      {
        type: 'button',
        class: 'grade-button' + (open.has(key) ? ' is-open' : ''),
        title: 'Показать попытки',
        onclick: () => {
          if (open.has(key)) open.delete(key);
          else open.add(key);
          rerender();
        },
      },
      ...content,
      el(
        'span',
        { class: 'grade-tone' },
        percent === null ? '' : percent.toFixed(0) + '%',
      ),
    ),
  );
}

function detailRow(
  student: GradebookStudent,
  exam: GradebookExam,
  cell: GradebookCell | undefined,
  colSpan: number,
): HTMLElement {
  const attempts = [...(cell?.attempts ?? [])].sort((a, b) => a.attempt_no - b.attempt_no);

  return el(
    'tr',
    { class: 'detail-row' },
    el(
      'td',
      { colspan: String(colSpan) },
      el(
        'div',
        { class: 'detail-box' },
        el(
          'p',
          { class: 'detail-title' },
          (student.full_name || student.email || 'Учащийся') +
            ' · ' +
            exam.title +
            ' · ' +
            POLICY_LABELS[exam.policy],
        ),
        attempts.length === 0
          ? el('p', { class: 'muted small' }, 'Попыток нет.')
          : el(
              'table',
              { class: 'table detail-table' },
              el(
                'thead',
                {},
                el(
                  'tr',
                  {},
                  el('th', {}, 'Попытка'),
                  el('th', {}, 'Статус'),
                  el('th', {}, 'Баллы'),
                  el('th', {}, 'Начата'),
                  el('th', {}, 'Сдана'),
                ),
              ),
              el(
                'tbody',
                {},
                ...attempts.map((attempt) =>
                  el(
                    'tr',
                    {},
                    el('td', {}, '№' + attempt.attempt_no),
                    el(
                      'td',
                      {},
                      attempt.status === 'submitted'
                        ? badge('сдана', 'ok')
                        : badge('идёт', 'warn'),
                    ),
                    el(
                      'td',
                      {},
                      attempt.score === null
                        ? '—'
                        : attempt.score + ' / ' + (attempt.max_score ?? 0),
                    ),
                    el('td', {}, formatDate(attempt.started_at)),
                    el('td', {}, attempt.submitted_at ? formatDate(attempt.submitted_at) : '—'),
                  ),
                ),
              ),
            ),
      ),
    ),
  );
}

function legend(data: Gradebook): HTMLElement {
  return el(
    'div',
    { class: 'card no-print' },
    el('h2', {}, 'Как считается отметка'),
    el(
      'ul',
      { class: 'plain-list' },
      ...data.exams.map((exam) =>
        el(
          'li',
          {},
          el(
            'div',
            {},
            el('span', { class: 'list-title' }, exam.title),
            el(
              'span',
              { class: 'muted small' },
              formatDate(exam.published_at) +
                ' · максимум ' +
                exam.max_score +
                ' б. · порог ' +
                (exam.pass_percent ?? 60) +
                '% · учитывается: ' +
                POLICY_LABELS[exam.policy],
            ),
          ),
          badge(exam.status === 'archived' ? 'в архиве' : 'опубликован', exam.status === 'archived' ? 'neutral' : 'ok'),
        ),
      ),
      data.exams.length === 0 ? el('li', { class: 'muted' }, 'Работ пока нет.') : null,
    ),
    el(
      'p',
      { class: 'muted small' },
      '«Первая» — балл за попытку №1, «лучшая» — максимальный из сданных, «последняя» — самая свежая сдача. Средний процент считается только по работам, где есть результат.',
    ),
  );
}

function toneFor(percent: number): 'ok' | 'info' | 'warn' {
  if (percent >= 80) return 'ok';
  if (percent >= 50) return 'info';
  return 'warn';
}

async function exportGradebook(data: Gradebook): Promise<void> {
  const XLSX = await import('xlsx');

  const shortDate = (iso: string | null): string => {
    if (!iso) return '—';
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? '—' : date.toLocaleDateString('ru-RU');
  };

  const header = [
    'Учащийся',
    'Email',
    ...data.exams.map((exam) => exam.title + ' (' + shortDate(exam.published_at) + ')'),
    'Итог',
    'Средний %',
  ];

  const rows = data.students.map((student) => {
    const cells = new Map(student.cells.map((cell) => [cell.exam_id, cell]));

    return [
      student.full_name || 'Без имени',
      student.email ?? '',
      ...data.exams.map((exam) => {
        const cell = cells.get(exam.id);
        if (!cell || cell.score === null) return '';
        return cell.score + '/' + exam.max_score;
      }),
      student.total_max > 0 ? student.total_score + '/' + student.total_max : '',
      student.average_percent === null ? '' : student.average_percent,
    ];
  });

  const footer = [
    'Средний по работе',
    '',
    ...data.exams.map((exam) => (exam.average_percent === null ? '' : exam.average_percent)),
    '',
    '',
  ];

  const sheet = XLSX.utils.aoa_to_sheet([header, ...rows, footer]);
  sheet['!cols'] = [
    { wch: 32 },
    { wch: 28 },
    ...data.exams.map(() => ({ wch: 22 })),
    { wch: 10 },
    { wch: 11 },
  ];

  const attemptsHeader = [
    'Учащийся',
    'Email',
    'Работа',
    'Попытка',
    'Статус',
    'Баллы',
    'Максимум',
    'Начата',
    'Сдана',
  ];

  const attemptsRows: (string | number)[][] = [];

  for (const student of data.students) {
    for (const exam of data.exams) {
      const cell = student.cells.find((item) => item.exam_id === exam.id);
      for (const attempt of cell?.attempts ?? []) {
        attemptsRows.push([
          student.full_name || 'Без имени',
          student.email ?? '',
          exam.title,
          attempt.attempt_no,
          attempt.status === 'submitted' ? 'сдана' : 'идёт',
          attempt.score ?? '',
          attempt.max_score ?? '',
          formatDate(attempt.started_at),
          attempt.submitted_at ? formatDate(attempt.submitted_at) : '',
        ]);
      }
    }
  }

  const attemptsSheet = XLSX.utils.aoa_to_sheet([
    attemptsHeader,
    ...(attemptsRows.length > 0
      ? attemptsRows
      : [['Попыток пока нет', '', '', '', '', '', '', '', '']]),
  ]);
  attemptsSheet['!cols'] = [
    { wch: 32 },
    { wch: 28 },
    { wch: 28 },
    { wch: 9 },
    { wch: 10 },
    { wch: 8 },
    { wch: 10 },
    { wch: 18 },
    { wch: 18 },
  ];

  const examsSheet = XLSX.utils.aoa_to_sheet([
    ['Работа', 'Дата', 'Максимум', 'Порог, %', 'Учитывается', 'Статус', 'Сдано', 'Сдали', 'Средний %'],
    ...data.exams.map((exam) => [
      exam.title,
      shortDate(exam.published_at),
      exam.max_score,
      exam.pass_percent ?? 60,
      POLICY_LABELS[exam.policy],
      exam.status === 'archived' ? 'в архиве' : 'опубликован',
      exam.submitted_count,
      exam.passed_count,
      exam.average_percent ?? '',
    ]),
  ]);
  examsSheet['!cols'] = [
    { wch: 32 },
    { wch: 12 },
    { wch: 10 },
    { wch: 10 },
    { wch: 18 },
    { wch: 13 },
    { wch: 8 },
    { wch: 8 },
    { wch: 11 },
  ];

  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, 'Ведомость');
  XLSX.utils.book_append_sheet(book, attemptsSheet, 'Попытки');
  XLSX.utils.book_append_sheet(book, examsSheet, 'Работы');

  const safeName = data.group_name.replace(/[\\/:*?"<>|]/g, '-').trim() || 'group';
  const date = new Date().toISOString().slice(0, 10);
  XLSX.writeFile(book, 'vedomost-' + safeName + '-' + date + '.xlsx');
}
