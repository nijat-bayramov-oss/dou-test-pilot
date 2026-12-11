import type { Ctx } from '../app';
import {
  ATTENDANCE_LABELS,
  ATTENDANCE_ORDER,
  ATTENDANCE_SHORT,
  attendanceApi,
  formatLessonDate,
  nextStatus,
  todayIso,
  type AttendanceLesson,
  type AttendanceMatrix,
  type AttendanceStatus,
} from '../lib/attendance';
import { badge, button, confirmDialog, el } from '../ui/dom';
import { groupSelector, selectableGroups } from './bank';

// ---------------------------------------------------------------------------
// Преподаватель: журнал посещаемости
// ---------------------------------------------------------------------------

export function attendanceTab(ctx: Ctx): HTMLElement {
  const groups = selectableGroups(ctx);

  if (groups.length === 0) {
    return el(
      'div',
      { class: 'card notice' },
      el('h2', {}, 'Сначала создайте группу'),
      el(
        'p',
        { class: 'muted' },
        'Журнал посещаемости ведётся по группе. Перейдите на вкладку «Группы» и создайте первую.',
      ),
    );
  }

  const groupId = ctx.state.activeGroupId ?? groups[0].id;
  const data =
    ctx.state.attendance && ctx.state.attendance.group_id === groupId
      ? ctx.state.attendance
      : null;

  return el(
    'div',
    { class: 'stack' },
    groupSelector(
      ctx,
      groups,
      'Журнал посещаемости: занятия по датам и явка учащихся. Отметки сохраняются сразу и не пропадают при обновлении страницы.',
    ),
    data
      ? journal(ctx, data)
      : el('div', { class: 'card' }, el('p', { class: 'muted' }, 'Загрузка журнала…')),
  );
}

function journal(ctx: Ctx, data: AttendanceMatrix): HTMLElement {
  return el(
    'div',
    { class: 'stack' },
    lessonForm(ctx, data.group_id),
    matrixCard(ctx, data),
    legendCard(),
  );
}

function lessonForm(ctx: Ctx, groupId: string): HTMLElement {
  const date = el('input', {
    class: 'input input-narrow',
    type: 'date',
    value: todayIso(),
    min: '2000-01-01',
    max: '2100-12-31',
  });

  const topic = el('input', {
    class: 'input',
    type: 'text',
    placeholder: 'Тема занятия (необязательно)',
    maxlength: '200',
  });

  const submit = () =>
    void ctx.run(async () => {
      if (!date.value) {
        ctx.notify('Укажите дату занятия', 'error');
        return;
      }
      await attendanceApi.saveLesson(groupId, date.value, topic.value.trim());
      ctx.notify('Занятие добавлено в журнал');
      await ctx.refresh();
    });

  topic.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') submit();
  });

  return el(
    'div',
    { class: 'card' },
    el('h2', {}, 'Новое занятие'),
    el(
      'p',
      { class: 'muted small' },
      'Дата — колонка журнала. В один день можно добавить несколько занятий; время и аудиторию удобнее указывать в разделе «Расписание».',
    ),
    el(
      'div',
      { class: 'form-row' },
      el('label', { class: 'field field-narrow' }, el('span', {}, 'Дата'), date),
      el('label', { class: 'field grow' }, el('span', {}, 'Тема'), topic),
      button('Добавить занятие', submit, 'primary'),
    ),
  );
}

function matrixCard(ctx: Ctx, data: AttendanceMatrix): HTMLElement {
  const hasData = data.lessons.length > 0 && data.students.length > 0;

  return el(
    'div',
    { class: 'card' },
    el(
      'div',
      { class: 'card-head no-print' },
      el(
        'div',
        {},
        el('h2', {}, 'Журнал: ' + data.group_name),
        el(
          'p',
          { class: 'muted small' },
          'Левый клик по клетке — следующий статус, правый клик — очистить. Над каждой датой можно отметить всех присутствующими.',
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
              await exportAttendance(data);
              ctx.notify('Файл журнала сформирован');
            }),
          'primary',
        ),
      ),
    ),
    hasData
      ? matrixTable(ctx, data)
      : el(
          'div',
          { class: 'empty-state' },
          el(
            'h3',
            {},
            data.lessons.length === 0 ? 'В журнале нет занятий' : 'В группе пока нет учащихся',
          ),
          el(
            'p',
            { class: 'muted' },
            data.lessons.length === 0
              ? 'Добавьте первое занятие в форме выше — появится колонка с датой.'
              : 'Учащиеся появятся после одобрения их заявок на вступление.',
          ),
        ),
  );
}

function matrixTable(ctx: Ctx, data: AttendanceMatrix): HTMLElement {
  const marks = new Map<string, AttendanceStatus>();

  for (const student of data.students) {
    for (const mark of student.statuses) {
      marks.set(student.user_id + ':' + mark.lesson_id, mark.status);
    }
  }

  return el(
    'div',
    { class: 'table-wrap' },
    el(
      'table',
      { class: 'table attendance' },
      el(
        'thead',
        {},
        el(
          'tr',
          {},
          el('th', { class: 'student-cell', scope: 'col' }, 'Учащийся'),
          ...data.lessons.map((lesson) => lessonHead(ctx, lesson, data.students.length)),
          el('th', { class: 'att-totals-cell', scope: 'col' }, 'Итоги'),
        ),
      ),
      el(
        'tbody',
        {},
        ...data.students.map((student) =>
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
            ...data.lessons.map((lesson) =>
              statusCell(
                ctx,
                lesson.id,
                student.user_id,
                marks.get(student.user_id + ':' + lesson.id) ?? null,
              ),
            ),
            el(
              'td',
              { class: 'att-totals-cell' },
              el(
                'span',
                { class: 'att-totals' },
                ...ATTENDANCE_ORDER.filter((status) => student.totals[status] > 0).map((status) =>
                  el(
                    'span',
                    { class: 'att-total is-' + status },
                    ATTENDANCE_SHORT[status] + ' ' + student.totals[status],
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
      el(
        'tfoot',
        {},
        el(
          'tr',
          {},
          el('th', { class: 'student-cell', scope: 'row' }, 'Итого за занятие'),
          ...data.lessons.map((lesson) =>
            el(
              'td',
              { class: 'att-totals-cell' },
              el('span', { class: 'att-total is-present' }, 'П ' + lesson.present_count),
              el('span', { class: 'att-total is-absent' }, 'Н ' + lesson.absent_count),
            ),
          ),
          el('td', {}),
        ),
      ),
    ),
  );
}

function lessonHead(ctx: Ctx, lesson: AttendanceLesson, studentsCount: number): HTMLElement {
  return el(
    'th',
    { class: 'lesson-col', scope: 'col' },
    el('span', { class: 'cell-title' }, formatLessonDate(lesson.lesson_date)),
    lesson.starts_at
      ? el('span', { class: 'cell-sub' }, lesson.starts_at.slice(0, 5))
      : null,
    lesson.topic ? el('span', { class: 'cell-sub' }, lesson.topic) : null,
    lesson.room ? el('span', { class: 'cell-sub' }, 'ауд. ' + lesson.room) : null,
    el(
      'span',
      { class: 'cell-sub' },
      'П ' + lesson.present_count + ' · Н ' + lesson.absent_count + ' из ' + studentsCount,
    ),
    el(
      'span',
      { class: 'lesson-actions no-print' },
      el(
        'button',
        {
          type: 'button',
          class: 'mini-btn',
          title: 'Отметить всех присутствующими',
          onclick: () =>
            void ctx.run(async () => {
              await attendanceApi.fill(lesson.id, 'present');
              ctx.notify('Все отмечены присутствующими');
              await ctx.refresh();
            }),
        },
        'все П',
      ),
      el(
        'button',
        {
          type: 'button',
          class: 'mini-btn is-danger',
          title: 'Удалить занятие',
          onclick: () => {
            void confirmDialog({
              title: 'Удалить занятие?',
              message:
                'Занятие от ' +
                formatLessonDate(lesson.lesson_date) +
                ' исчезнет из журнала и расписания. Отметки посещаемости за этот день тоже удалятся.',
              confirmLabel: 'Удалить',
              danger: true,
            }).then((confirmed) => {
              if (!confirmed) return;
              void ctx.run(async () => {
                await attendanceApi.deleteLesson(lesson.id);
                ctx.notify('Занятие удалено');
                await ctx.refresh();
              });
            });
          },
        },
        '×',
      ),
    ),
  );
}

function statusCell(
  ctx: Ctx,
  lessonId: string,
  studentId: string,
  status: AttendanceStatus | null,
): HTMLElement {
  const next = nextStatus(status);
  const title =
    (status ? ATTENDANCE_LABELS[status] : 'Не отмечен') +
    (next ? ' · нажмите: ' + ATTENDANCE_LABELS[next] : ' · нажмите, чтобы очистить') +
    ' · правый клик — очистить';

  const set = (value: AttendanceStatus | null): void =>
    void ctx.run(async () => {
      await attendanceApi.setStatus(lessonId, studentId, value);
      await ctx.refresh();
    });

  return el(
    'td',
    { class: 'att-cell-wrap' },
    el(
      'button',
      {
        type: 'button',
        class: 'att-cell' + (status ? ' is-' + status : ' is-empty'),
        title,
        onclick: () => set(next),
        oncontextmenu: (event: Event) => {
          event.preventDefault();
          set(null);
        },
      },
      status ? ATTENDANCE_SHORT[status] : '·',
    ),
  );
}

function legendCard(): HTMLElement {
  return el(
    'div',
    { class: 'card no-print' },
    el('h2', {}, 'Обозначения'),
    el(
      'div',
      { class: 'att-legend' },
      ...ATTENDANCE_ORDER.map((status) =>
        el(
          'span',
          { class: 'att-legend-item' },
          el('span', { class: 'att-cell is-' + status }, ATTENDANCE_SHORT[status]),
          el('span', {}, ATTENDANCE_LABELS[status]),
        ),
      ),
      el(
        'span',
        { class: 'att-legend-item' },
        el('span', { class: 'att-cell is-empty' }, '·'),
        el('span', {}, 'Не отмечен'),
      ),
    ),
    el(
      'p',
      { class: 'muted small' },
      'П — был, О — опоздал, Н — не был, У — уважительная причина, Б — болезнь. Посещением считаются П и О; Н, У и Б — пропуск.',
    ),
  );
}

// ---------------------------------------------------------------------------
// Учащийся: моя посещаемость
// ---------------------------------------------------------------------------

export function studentAttendanceTab(ctx: Ctx): HTMLElement {
  const rows = ctx.state.myAttendance;

  if (rows.length === 0) {
    return el(
      'div',
      { class: 'card' },
      el('h2', {}, 'Моя посещаемость'),
      el(
        'p',
        { class: 'muted' },
        'Здесь появятся занятия с отметками преподавателя. Пока записей нет.',
      ),
    );
  }

  const present = rows.filter((row) => row.status === 'present' || row.status === 'late').length;
  const missed = rows.length - present;

  return el(
    'div',
    { class: 'stack' },
    el(
      'div',
      { class: 'stat-grid stat-grid-3' },
      stat('Занятий', String(rows.length)),
      stat('Посещено', String(present)),
      stat('Пропущено', String(missed)),
    ),
    el(
      'div',
      { class: 'card' },
      el('h2', {}, 'Моя посещаемость'),
      el(
        'table',
        { class: 'table' },
        el(
          'thead',
          {},
          el(
            'tr',
            {},
            el('th', {}, 'Дата'),
            el('th', {}, 'Группа'),
            el('th', {}, 'Тема'),
            el('th', {}, 'Отметка'),
          ),
        ),
        el(
          'tbody',
          {},
          ...rows.map((row) =>
            el(
              'tr',
              {},
              el('td', {}, formatLessonDate(row.lesson_date)),
              el('td', {}, row.group_name),
              el('td', {}, row.topic || '—'),
              el(
                'td',
                {},
                badge(ATTENDANCE_LABELS[row.status], attendanceTone(row.status)),
              ),
            ),
          ),
        ),
      ),
    ),
  );
}

function attendanceTone(status: AttendanceStatus): 'ok' | 'warn' | 'info' | 'neutral' {
  switch (status) {
    case 'present':
      return 'ok';
    case 'late':
      return 'warn';
    case 'absent':
      return 'warn';
    case 'excused':
      return 'info';
    default:
      return 'neutral';
  }
}

function stat(label: string, value: string): HTMLElement {
  return el(
    'div',
    { class: 'stat' },
    el('span', { class: 'stat-value' }, value),
    el('span', { class: 'stat-label' }, label),
  );
}

// ---------------------------------------------------------------------------
// Экспорт
// ---------------------------------------------------------------------------

async function exportAttendance(data: AttendanceMatrix): Promise<void> {
  const XLSX = await import('xlsx');

  const marks = new Map<string, AttendanceStatus>();
  for (const student of data.students) {
    for (const mark of student.statuses) {
      marks.set(student.user_id + ':' + mark.lesson_id, mark.status);
    }
  }

  const header = [
    'Учащийся',
    'Email',
    ...data.lessons.map((lesson) => formatLessonDate(lesson.lesson_date)),
    'П',
    'О',
    'Н',
    'У',
    'Б',
  ];

  const rows = data.students.map((student) => [
    student.full_name || 'Без имени',
    student.email ?? '',
    ...data.lessons.map((lesson) => {
      const status = marks.get(student.user_id + ':' + lesson.id);
      return status ? ATTENDANCE_SHORT[status] : '';
    }),
    ...ATTENDANCE_ORDER.map((status) => student.totals[status]),
  ]);

  const sheet = XLSX.utils.aoa_to_sheet([header, ...rows]);
  sheet['!cols'] = [
    { wch: 32 },
    { wch: 28 },
    ...data.lessons.map(() => ({ wch: 12 })),
    { wch: 5 },
    { wch: 5 },
    { wch: 5 },
    { wch: 5 },
    { wch: 5 },
  ];

  const marksHeader = ['Учащийся', 'Email', 'Дата', 'Тема', 'Статус'];
  const marksRows: (string | number)[][] = [];

  for (const student of data.students) {
    for (const lesson of data.lessons) {
      const status = marks.get(student.user_id + ':' + lesson.id);
      if (!status) continue;
      marksRows.push([
        student.full_name || 'Без имени',
        student.email ?? '',
        formatLessonDate(lesson.lesson_date),
        lesson.topic,
        ATTENDANCE_LABELS[status],
      ]);
    }
  }

  const marksSheet = XLSX.utils.aoa_to_sheet([
    marksHeader,
    ...(marksRows.length > 0
      ? marksRows
      : [['Отметок пока нет', '', '', '', '']]),
  ]);
  marksSheet['!cols'] = [
    { wch: 32 },
    { wch: 28 },
    { wch: 12 },
    { wch: 32 },
    { wch: 22 },
  ];

  const lessonsSheet = XLSX.utils.aoa_to_sheet([
    ['Дата', 'Тема', 'Присутствовали', 'Отсутствовали', 'Всего учащихся'],
    ...data.lessons.map((lesson) => [
      formatLessonDate(lesson.lesson_date),
      lesson.topic,
      lesson.present_count,
      lesson.absent_count,
      data.students.length,
    ]),
  ]);
  lessonsSheet['!cols'] = [
    { wch: 12 },
    { wch: 32 },
    { wch: 16 },
    { wch: 15 },
    { wch: 15 },
  ];

  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, 'Посещаемость');
  XLSX.utils.book_append_sheet(book, marksSheet, 'Отметки');
  XLSX.utils.book_append_sheet(book, lessonsSheet, 'Занятия');

  const safeName = data.group_name.replace(/[\\/:*?"<>|]/g, '-').trim() || 'group';
  const date = new Date().toISOString().slice(0, 10);
  XLSX.writeFile(book, 'poseshchaemost-' + safeName + '-' + date + '.xlsx');
}
