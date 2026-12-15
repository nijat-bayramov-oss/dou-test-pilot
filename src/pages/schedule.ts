import type { Ctx } from '../app';
import { formatLessonDate } from '../lib/attendance';
import {
  addWeeksIso,
  formatTime,
  scheduleApi,
  todayIso,
  weekdayRu,
  type MyScheduleRow,
  type ScheduleRow,
} from '../lib/schedule';
import { badge, button, confirmDialog, el } from '../ui/dom';
import { groupSelector, selectableGroups } from './bank';

// ---------------------------------------------------------------------------
// Преподаватель: расписание группы
// ---------------------------------------------------------------------------

export function scheduleTab(ctx: Ctx): HTMLElement {
  const groups = selectableGroups(ctx);

  if (groups.length === 0) {
    return el(
      'div',
      { class: 'card notice' },
      el('h2', {}, 'Сначала создайте группу'),
      el(
        'p',
        { class: 'muted' },
        'Расписание ведётся по группе. Перейдите на вкладку «Группы» и создайте первую.',
      ),
    );
  }

  const groupId = ctx.state.activeGroupId ?? groups[0].id;
  const rows = ctx.state.schedule;

  return el(
    'div',
    { class: 'stack' },
    groupSelector(
      ctx,
      groups,
      'Занятие из расписания сразу появляется в журнале посещаемости — дата, тема, время и аудитория общие.',
    ),
    rows
      ? journal(ctx, groupId, rows)
      : el('div', { class: 'card' }, el('p', { class: 'muted' }, 'Загрузка расписания…')),
  );
}

function journal(ctx: Ctx, groupId: string, rows: ScheduleRow[]): HTMLElement {
  let editing: ScheduleRow | null = null;

  const formHost = el('div');
  const listHost = el('div');

  const render = (): void => {
    formHost.replaceChildren(
      lessonForm(ctx, groupId, editing, () => {
        editing = null;
        render();
      }),
    );
    listHost.replaceChildren(
      lessonList(ctx, rows, (row) => {
        editing = row;
        render();
        formHost.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }),
    );
  };

  render();

  return el('div', { class: 'stack' }, formHost, listHost);
}

function lessonForm(
  ctx: Ctx,
  groupId: string,
  editing: ScheduleRow | null,
  onCancel: () => void,
): HTMLElement {
  const date = el('input', {
    class: 'input input-narrow',
    type: 'date',
    value: editing?.lesson_date ?? todayIso(),
    min: '2000-01-01',
    max: '2100-12-31',
  });

  const time = el('input', {
    class: 'input input-narrow',
    type: 'time',
    value: editing?.starts_at ? formatTime(editing.starts_at) : '',
  });

  const topic = el('input', {
    class: 'input',
    type: 'text',
    placeholder: 'Тема занятия',
    maxlength: '200',
    value: editing?.topic ?? '',
  });

  const room = el('input', {
    class: 'input input-narrow',
    type: 'text',
    placeholder: 'Аудитория',
    maxlength: '120',
    value: editing?.room ?? '',
  });

  const editingId = editing?.id ?? null;

  const repeatInput = el('input', {
    type: 'checkbox',
    checked: false,
  });

  const untilInput = el('input', {
    class: 'input input-narrow',
    type: 'date',
    value: addWeeksIso(date.value, 8),
    min: date.value,
    max: '2100-12-31',
  });

  const repeatHint = el(
    'span',
    { class: 'muted small' },
    'Каждую неделю по ' + weekdayRu(date.value) + ' — создастся серия занятий.',
  );

  const untilField = el(
    'label',
    { class: 'field field-narrow' },
    el('span', {}, 'Повторять до'),
    untilInput,
  );

  const repeatRow = el(
    'div',
    { class: 'schedule-repeat', hidden: true },
    el('label', { class: 'check-row' }, repeatInput, el('span', {}, 'Повторять каждую неделю')),
    untilField,
    repeatHint,
  );

  let untilTouched = false;

  const syncRepeat = (): void => {
    repeatRow.hidden = !repeatInput.checked || Boolean(editingId);
    untilField.hidden = !repeatInput.checked;
    if (repeatInput.checked) {
      untilInput.min = date.value;
      repeatHint.textContent =
        'Каждую неделю по ' + weekdayRu(date.value) + ' — создастся серия занятий.';
    }
  };

  date.addEventListener('change', () => {
    if (!untilTouched) untilInput.value = addWeeksIso(date.value, 8);
    syncRepeat();
  });

  untilInput.addEventListener('change', () => {
    untilTouched = true;
  });

  repeatInput.addEventListener('change', syncRepeat);

  if (editingId) repeatRow.hidden = true;

  const submit = () =>
    void ctx.run(async () => {
      if (!date.value) {
        ctx.notify('Укажите дату занятия', 'error');
        return;
      }

      if (!editingId && repeatInput.checked) {
        if (!untilInput.value) {
          ctx.notify('Укажите дату окончания серии', 'error');
          return;
        }

        if (untilInput.value < date.value) {
          ctx.notify('Дата окончания раньше даты первого занятия', 'error');
          return;
        }

        const result = await scheduleApi.createSeries({
          groupId,
          date: date.value,
          time: time.value || null,
          topic: topic.value.trim(),
          room: room.value.trim(),
          until: untilInput.value,
        });

        ctx.notify(
          'Создано занятий: ' +
            result.created +
            (result.skipped > 0 ? '; пропущено дублей: ' + result.skipped : ''),
        );
      } else {
        await scheduleApi.save({
          lessonId: editingId,
          groupId,
          date: date.value,
          time: time.value || null,
          topic: topic.value.trim(),
          room: room.value.trim(),
        });

        ctx.notify(editingId ? 'Занятие обновлено' : 'Занятие добавлено в расписание');
      }

      await ctx.refresh();
    });

  topic.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') submit();
  });

  return el(
    'div',
    { class: 'card' },
    el('h2', {}, editing ? 'Редактировать занятие' : 'Новое занятие'),
    el(
      'p',
      { class: 'muted small' },
      'В один день можно добавить несколько занятий: укажите разное время. Полностью одинаковые записи не сохраняются. Для регулярных пар отметьте «Повторять каждую неделю».',
    ),
    el(
      'div',
      { class: 'form' },
      el(
        'div',
        { class: 'form-row schedule-form' },
        el('label', { class: 'field field-narrow' }, el('span', {}, 'Дата'), date),
        el('label', { class: 'field field-narrow' }, el('span', {}, 'Время'), time),
        el('label', { class: 'field grow' }, el('span', {}, 'Тема'), topic),
        el('label', { class: 'field field-narrow' }, el('span', {}, 'Аудитория'), room),
      ),
      editingId ? null : repeatRow,
      el(
        'div',
        { class: 'row-actions' },
        button(editing ? 'Сохранить' : 'Добавить занятие', submit, 'primary'),
        editing ? button('Отмена', onCancel, 'ghost') : null,
      ),
    ),
  );
}

function lessonList(
  ctx: Ctx,
  rows: ScheduleRow[],
  onEdit: (row: ScheduleRow) => void,
): HTMLElement {
  const today = todayIso();
  const upcoming = rows
    .filter((row) => row.lesson_date >= today)
    .sort(compareAsc);
  const past = rows
    .filter((row) => row.lesson_date < today)
    .sort(compareDesc);

  return el(
    'div',
    { class: 'card' },
    el(
      'div',
      { class: 'card-head' },
      el(
        'div',
        {},
        el('h2', {}, 'Расписание'),
        el(
          'p',
          { class: 'muted small' },
          'Ближайшие занятия — сверху. Прошедшие остаются ниже для истории.',
        ),
      ),
      el(
        'span',
        { class: 'row-actions no-print' },
        button('Обновить', () => void ctx.refresh(), 'ghost'),
        button('Печать', () => window.print(), 'ghost'),
      ),
    ),
    rows.length === 0
      ? el(
          'div',
          { class: 'empty-state' },
          el('h3', {}, 'Расписание пока пустое'),
          el('p', { class: 'muted' }, 'Добавьте первое занятие в форме выше.'),
        )
      : el(
          'div',
          { class: 'stack' },
          scheduleSection('Ближайшие занятия', upcoming, ctx, onEdit, true),
          scheduleSection('Прошедшие занятия', past, ctx, onEdit, false),
        ),
  );
}

function scheduleSection(
  title: string,
  rows: ScheduleRow[],
  ctx: Ctx,
  onEdit: (row: ScheduleRow) => void,
  upcoming: boolean,
): HTMLElement | null {
  if (rows.length === 0) return null;

  return el(
    'div',
    { class: 'schedule-section' },
    el('h3', { class: 'schedule-section-title' }, title),
    el(
      'div',
      { class: 'schedule-list' },
      ...rows.map((row) => teacherRow(ctx, row, onEdit, upcoming)),
    ),
  );
}

function teacherRow(
  ctx: Ctx,
  row: ScheduleRow,
  onEdit: (row: ScheduleRow) => void,
  upcoming: boolean,
): HTMLElement {
  const isToday = row.lesson_date === todayIso();

  return el(
    'div',
    { class: 'schedule-row' + (isToday ? ' is-today' : '') },
    dateBlock(row.lesson_date, isToday),
    el('span', { class: 'schedule-time' }, row.starts_at ? formatTime(row.starts_at) : '—'),
    el(
      'div',
      { class: 'schedule-main' },
      el('span', { class: 'list-title' }, row.topic || 'Без темы'),
      el(
        'span',
        { class: 'muted small' },
        (row.room ? 'ауд. ' + row.room + ' · ' : '') +
          (upcoming ? 'занятие запланировано' : 'занятие прошло'),
      ),
    ),
    el(
      'span',
      { class: 'row-actions no-print' },
      el(
        'button',
        {
          type: 'button',
          class: 'mini-btn',
          onclick: () => onEdit(row),
        },
        'Изменить',
      ),
      el(
        'button',
        {
          type: 'button',
          class: 'mini-btn is-danger',
          onclick: () => {
            void confirmDialog({
              title: 'Удалить занятие?',
              message:
                'Занятие от ' +
                formatLessonDate(row.lesson_date) +
                ' исчезнет из расписания и журнала посещаемости. Отметки, сделанные на этом занятии, тоже удалятся.',
              confirmLabel: 'Удалить',
              danger: true,
            }).then((confirmed) => {
              if (!confirmed) return;
              void ctx.run(async () => {
                await scheduleApi.remove(row.id);
                ctx.notify('Занятие удалено');
                await ctx.refresh();
              });
            });
          },
        },
        'Удалить',
      ),
    ),
  );
}

// ---------------------------------------------------------------------------
// Учащийся: моё расписание
// ---------------------------------------------------------------------------

export function studentScheduleTab(ctx: Ctx): HTMLElement {
  const rows = ctx.state.mySchedule;

  if (rows.length === 0) {
    return el(
      'div',
      { class: 'card' },
      el('h2', {}, 'Расписание'),
      el(
        'p',
        { class: 'muted' },
        'Занятия появятся здесь, когда преподаватель добавит их в расписание вашей группы.',
      ),
    );
  }

  const today = todayIso();
  const upcoming = rows.filter((row) => row.lesson_date >= today).sort(compareMyAsc);
  const past = rows.filter((row) => row.lesson_date < today).sort(compareMyDesc);

  return el(
    'div',
    { class: 'stack' },
    el(
      'div',
      { class: 'card' },
      el('h2', {}, 'Расписание'),
      el(
        'p',
        { class: 'muted small' },
        'Время и аудиторию указывает преподаватель. Если тема не указана, занятие всё равно состоится по расписанию.',
      ),
      el(
        'div',
        { class: 'stack' },
        scheduleSectionMy('Ближайшие занятия', upcoming, true),
        scheduleSectionMy('Прошедшие занятия', past, false),
      ),
    ),
  );
}

function scheduleSectionMy(
  title: string,
  rows: MyScheduleRow[],
  upcoming: boolean,
): HTMLElement | null {
  if (rows.length === 0) return null;

  return el(
    'div',
    { class: 'schedule-section' },
    el('h3', { class: 'schedule-section-title' }, title),
    el(
      'div',
      { class: 'schedule-list' },
      ...rows.map((row) => studentRow(row, upcoming)),
    ),
  );
}

function studentRow(row: MyScheduleRow, upcoming: boolean): HTMLElement {
  const isToday = row.lesson_date === todayIso();

  return el(
    'div',
    { class: 'schedule-row' + (isToday ? ' is-today' : '') },
    dateBlock(row.lesson_date, isToday),
    el('span', { class: 'schedule-time' }, row.starts_at ? formatTime(row.starts_at) : '—'),
    el(
      'div',
      { class: 'schedule-main' },
      el('span', { class: 'list-title' }, row.topic || 'Без темы'),
      el(
        'span',
        { class: 'muted small' },
        row.group_name + (row.room ? ' · ауд. ' + row.room : ''),
      ),
    ),
    upcoming
      ? isToday
        ? badge('сегодня', 'ok')
        : null
      : badge('прошло', 'neutral'),
  );
}

// ---------------------------------------------------------------------------
// Общее
// ---------------------------------------------------------------------------

function dateBlock(iso: string, isToday: boolean): HTMLElement {
  return el(
    'div',
    { class: 'schedule-date' },
    el('span', { class: 'schedule-day' }, formatLessonDate(iso)),
    el(
      'span',
      { class: 'schedule-weekday' },
      isToday ? 'сегодня' : weekdayRu(iso),
    ),
  );
}

function compareAsc(a: ScheduleRow, b: ScheduleRow): number {
  return (a.lesson_date + (a.starts_at ?? '')).localeCompare(
    b.lesson_date + (b.starts_at ?? ''),
  );
}

function compareDesc(a: ScheduleRow, b: ScheduleRow): number {
  return compareAsc(b, a);
}

function compareMyAsc(a: MyScheduleRow, b: MyScheduleRow): number {
  return (a.lesson_date + (a.starts_at ?? '')).localeCompare(
    b.lesson_date + (b.starts_at ?? ''),
  );
}

function compareMyDesc(a: MyScheduleRow, b: MyScheduleRow): number {
  return compareMyAsc(b, a);
}
