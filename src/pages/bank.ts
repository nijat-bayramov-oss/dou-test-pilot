import type { Ctx } from '../app';
import {
  EXAM_STATUS_LABELS,
  examsApi,
  KIND_LABELS,
  POLICY_LABELS,
  type AttemptPolicy,
  type ExamSummary,
  type QuestionKind,
} from '../lib/exams';
import { badge, button, confirmDialog, el, formatDate, messageDialog } from '../ui/dom';
import {
  QUESTION_IMPORT_HINT,
  downloadQuestionTemplate,
  parseQuestions,
  readSheet,
} from '../lib/importing';
import type { Json } from '../lib/types';

interface QuestionShape {
  kind: QuestionKind;
  options: string[];
  correct: Json;
}

export function selectableGroups(ctx: Ctx) {
  const role = ctx.state.identity?.role ?? 'student';
  return ctx.state.groups.filter(
    (group) => group.status === 'active' && (group.is_owner || role === 'owner' || role === 'admin'),
  );
}

export function groupSelector(
  ctx: Ctx,
  groups: { id: string; name: string }[],
  hint = 'Банк вопросов и экзамены принадлежат конкретной группе: учащиеся других групп их не видят.',
): HTMLElement {
  const current = ctx.state.activeGroupId ?? groups[0]?.id ?? '';

  const select = el(
    'select',
    {
      class: 'select',
      onchange: (event: Event) => {
        const value = (event.target as HTMLSelectElement).value;
        void ctx.setActiveGroup(value);
      },
    },
    ...groups.map((group) =>
      el('option', { value: group.id, selected: group.id === current }, group.name),
    ),
  );

  return el(
    'div',
    { class: 'card toolbar' },
    el('label', { class: 'field toolbar-field' }, el('span', {}, 'Группа'), select),
    el(
      'p',
      { class: 'muted small' },
      hint,
    ),
  );
}

function needGroupNotice(): HTMLElement {
  return el(
    'div',
    { class: 'card notice' },
    el('h2', {}, 'Сначала создайте группу'),
    el(
      'p',
      { class: 'muted' },
      'Банк вопросов и экзамены создаются для группы. Перейдите на вкладку «Группы» и создайте первую.',
    ),
  );
}

function formatCorrect(question: QuestionShape): string {
  if (question.kind === 'text') {
    return typeof question.correct === 'string' ? question.correct : '—';
  }

  if (question.kind === 'single') {
    const index = typeof question.correct === 'number' ? question.correct : -1;
    return question.options[index] ?? '—';
  }

  if (Array.isArray(question.correct)) {
    return question.correct
      .filter((value): value is number => typeof value === 'number')
      .map((index) => question.options[index] ?? String(index + 1))
      .join('; ');
  }

  return '—';
}

function correctIndexes(question: QuestionShape): Set<number> {
  if (typeof question.correct === 'number') return new Set([question.correct]);
  if (Array.isArray(question.correct)) {
    return new Set(question.correct.filter((value): value is number => typeof value === 'number'));
  }
  return new Set();
}

function questionOptionsView(question: QuestionShape): HTMLElement {
  const marks = correctIndexes(question);

  return el(
    'ol',
    { class: 'option-list' },
    ...question.options.map((option, index) =>
      el(
        'li',
        { class: marks.has(index) ? 'option is-correct' : 'option' },
        el('span', { class: 'option-mark' }, marks.has(index) ? '✔' : ''),
        el('span', {}, option),
      ),
    ),
  );
}

// ---------------------------------------------------------------------------
// Банк вопросов
// ---------------------------------------------------------------------------

export function bankTab(ctx: Ctx): HTMLElement {
  const groups = selectableGroups(ctx);

  if (groups.length === 0) return needGroupNotice();

  const groupId = ctx.state.activeGroupId ?? groups[0].id;

  return el(
    'div',
    { class: 'stack' },
    groupSelector(ctx, groups),
    questionForm(ctx, groupId),
    questionList(ctx, groupId),
  );
}

function questionForm(ctx: Ctx, groupId: string): HTMLElement {
  const body = el('div', { class: 'form' });

  let kind: QuestionKind = 'single';

  const render = (): void => {
    const prompt = el('textarea', {
      class: 'input',
      rows: '3',
      placeholder: 'Например: Что такое производная функции?',
      maxlength: '2000',
    });

    const options = el('textarea', {
      class: 'input',
      rows: '4',
      placeholder: 'Каждый вариант — с новой строки',
    });

    const correct = el('input', {
      class: 'input',
      type: 'text',
      placeholder: kind === 'text' ? 'Правильный ответ' : 'Например: 2',
    });

    const points = el('input', {
      class: 'input input-narrow',
      type: 'number',
      min: '1',
      max: '100',
      value: '1',
    });

    const fields: HTMLElement[] = [];

    const kindLabel = el(
      'label',
      { class: 'field' },
      el('span', {}, 'Тип вопроса'),
      el(
        'select',
        {
          class: 'select',
          onchange: (event: Event) => {
            kind = (event.target as HTMLSelectElement).value as QuestionKind;
            render();
          },
        },
        ...(['single', 'multiple', 'text'] as QuestionKind[]).map((value) =>
          el('option', { value, selected: value === kind }, KIND_LABELS[value]),
        ),
      ),
    );

    fields.push(kindLabel);

    fields.push(
      el('label', { class: 'field' }, el('span', {}, 'Формулировка'), prompt),
    );

    if (kind !== 'text') {
      fields.push(
        el('label', { class: 'field' }, el('span', {}, 'Варианты ответа'), options),
      );
    }

    const correctLabel =
      kind === 'text'
        ? 'Правильный ответ (регистр не важен)'
        : kind === 'single'
          ? 'Номер правильного варианта (1, 2, …)'
          : 'Номера правильных вариантов через запятую (1, 3)';

    fields.push(
      el('label', { class: 'field' }, el('span', {}, correctLabel), correct),
      el('label', { class: 'field field-narrow' }, el('span', {}, 'Баллы'), points),
    );

    const submit = button(
      'Добавить вопрос',
      () =>
        void ctx.run(async () => {
          const promptValue = prompt.value.trim();
          const optionValues = options.value
            .split('\n')
            .map((line) => line.trim())
            .filter(Boolean);

          let correctValue: Json;

          if (kind === 'text') {
            correctValue = correct.value.trim();
          } else if (kind === 'single') {
            correctValue = Number.parseInt(correct.value.trim(), 10);
          } else {
            correctValue = correct.value
              .split(',')
              .map((part) => Number.parseInt(part.trim(), 10))
              .filter((value) => !Number.isNaN(value));
          }

          await examsApi.saveQuestion({
            groupId,
            kind,
            prompt: promptValue,
            options: optionValues,
            correct: correctValue,
            points: Number.parseInt(points.value, 10) || 1,
          });

          ctx.notify('Вопрос добавлен в банк');
          await ctx.refresh();
        }),
      'primary',
    );

    body.replaceChildren(...fields, submit);
  };

  render();

  return el(
    'div',
    { class: 'card' },
    el('h2', {}, 'Новый вопрос'),
    el(
      'p',
      { class: 'muted' },
      'Вопросы хранятся в банке группы. При публикации экзамена создаётся неизменяемый снимок: правки в банке не изменят уже сданные работы.',
    ),
    body,
  );
}

function questionList(ctx: Ctx, groupId: string): HTMLElement {
  const questions = ctx.state.questions;

  const fileInput = el('input', {
    type: 'file',
    accept: '.xlsx,.xls,.csv',
    hidden: true,
    onchange: (event: Event) => {
      const input = event.target as HTMLInputElement;
      const file = input.files?.[0];
      input.value = '';
      if (file) void importQuestions(ctx, groupId, file);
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
        el('h2', {}, 'Банк вопросов'),
        el('p', { class: 'muted small' }, QUESTION_IMPORT_HINT),
      ),
      el(
        'span',
        { class: 'row-actions no-print' },
        button('Шаблон XLSX', () => void downloadQuestionTemplate(), 'ghost'),
        button('Импорт из файла', () => fileInput.click(), 'ghost'),
        fileInput,
      ),
    ),
    questions.length === 0
      ? el('p', { class: 'muted' }, 'В банке пока нет вопросов.')
      : el(
          'ul',
          { class: 'plain-list' },
          ...questions.map((question) =>
            el(
              'li',
              { class: 'stack-item' },
              el(
                'div',
                { class: 'grow' },
                el(
                  'div',
                  { class: 'row-between' },
                  el('span', { class: 'list-title' }, question.prompt),
                  el(
                    'span',
                    { class: 'row-actions' },
                    badge(KIND_LABELS[question.kind], 'info'),
                    badge(question.points + ' б.', 'neutral'),
                  ),
                ),
                question.kind === 'text'
                  ? el(
                      'p',
                      { class: 'muted small' },
                      'Правильный ответ: ' + formatCorrect(question),
                    )
                  : questionOptionsView(question),
              ),
              button(
                'Удалить',
                () =>
                  void ctx.run(async () => {
                    await examsApi.archiveQuestion(question.id);
                    ctx.notify('Вопрос убран из банка');
                    await ctx.refresh();
                  }),
                'danger',
              ),
            ),
          ),
        ),
  );
}

async function importQuestions(ctx: Ctx, groupId: string, file: File): Promise<void> {
  void ctx.run(async () => {
    let rows: string[][];

    try {
      rows = await readSheet(file);
    } catch (error) {
      ctx.notify(error instanceof Error ? error.message : String(error), 'error');
      return;
    }

    const parsed = parseQuestions(rows);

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
      title: 'Импорт вопросов',
      message:
        'Добавить ' +
        parsed.items.length +
        ' вопросов в банк группы? Существующие вопросы не изменятся.',
      confirmLabel: 'Импортировать',
    });

    if (!confirmed) return;

    let done = 0;
    const failures: string[] = [];

    for (const item of parsed.items) {
      try {
        await examsApi.saveQuestion({
          groupId,
          kind: item.kind,
          prompt: item.prompt,
          options: item.options,
          correct: item.correct,
          points: item.points,
        });
        done += 1;
      } catch (error) {
        failures.push(
          'Строка ' +
            item.row +
            ': ' +
            (error instanceof Error ? error.message : String(error)),
        );
      }
    }

    if (failures.length === 0) {
      ctx.notify('Импортировано вопросов: ' + done);
    } else {
      await messageDialog({
        title: 'Импорт завершён с ошибками',
        message: 'Добавлено: ' + done + '. Не удалось: ' + failures.length + '.',
        details: failures.slice(0, 12),
        confirmLabel: 'Закрыть',
      });
    }

    await ctx.refresh();
  });
}

// ---------------------------------------------------------------------------
// Экзамены
// ---------------------------------------------------------------------------

export function examsTab(ctx: Ctx): HTMLElement {
  const editor = ctx.state.editor;
  if (editor) return editorView(ctx, editor);

  const groups = selectableGroups(ctx);
  if (groups.length === 0) return needGroupNotice();

  const groupId = ctx.state.activeGroupId ?? groups[0].id;

  return el(
    'div',
    { class: 'stack' },
    groupSelector(ctx, groups),
    examForm(ctx, groupId),
    examList(ctx),
  );
}

function examForm(ctx: Ctx, groupId: string, editing?: ExamSummary): HTMLElement {
  const title = el('input', {
    class: 'input',
    type: 'text',
    placeholder: 'Например: Контрольная работа №1',
    maxlength: '200',
    value: editing?.title ?? '',
  });

  const instructions = el('textarea', {
    class: 'input',
    rows: '2',
    placeholder: 'Инструкция для учащихся (необязательно)',
    value: editing?.instructions ?? '',
  });

  const timeLimit = el('input', {
    class: 'input input-narrow',
    type: 'number',
    min: '1',
    max: '600',
    placeholder: 'Без ограничения',
    value: editing?.time_limit_minutes ? String(editing.time_limit_minutes) : '',
  });

  const policy = el(
    'select',
    { class: 'select' },
    ...(['best', 'first', 'latest'] as AttemptPolicy[]).map((value) =>
      el(
        'option',
        { value, selected: value === (editing?.attempt_policy ?? 'best') },
        POLICY_LABELS[value],
      ),
    ),
  );

  const maxAttempts = el('input', {
    class: 'input input-narrow',
    type: 'number',
    min: '0',
    max: '100',
    value: String(editing?.max_attempts ?? 0),
  });

  const passPercent = el('input', {
    class: 'input input-narrow',
    type: 'number',
    min: '1',
    max: '100',
    value: String(editing?.pass_percent ?? 60),
  });

  return el(
    'div',
    { class: 'card' },
    el('h2', {}, editing ? 'Параметры экзамена' : 'Новый экзамен'),
    el(
      'div',
      { class: 'form' },
      el('label', { class: 'field' }, el('span', {}, 'Название'), title),
      el('label', { class: 'field' }, el('span', {}, 'Инструкция'), instructions),
      el(
        'div',
        { class: 'form-row' },
        el(
          'label',
          { class: 'field field-narrow' },
          el('span', {}, 'Время, мин'),
          timeLimit,
        ),
        el(
          'label',
          { class: 'field field-narrow' },
          el('span', {}, 'Учитывается'),
          policy,
        ),
        el(
          'label',
          { class: 'field field-narrow' },
          el('span', {}, 'Попыток (0 — без лимита)'),
          maxAttempts,
        ),
        el(
          'label',
          { class: 'field field-narrow' },
          el('span', {}, 'Порог сдачи, %'),
          passPercent,
        ),
      ),
      button(
        editing ? 'Сохранить параметры' : 'Создать черновик',
        () =>
          void ctx.run(async () => {
            await examsApi.saveExam({
              examId: editing?.id ?? null,
              groupId,
              title: title.value.trim(),
              instructions: instructions.value.trim(),
              timeLimit: timeLimit.value.trim() ? Number.parseInt(timeLimit.value, 10) : null,
              policy: policy.value as AttemptPolicy,
              maxAttempts: Number.parseInt(maxAttempts.value, 10) || 0,
              passPercent: Number.parseInt(passPercent.value, 10) || 60,
            });

            ctx.notify(editing ? 'Параметры сохранены' : 'Черновик создан — добавьте вопросы');
            await ctx.refresh();
          }),
        'primary',
      ),
    ),
  );
}

function examList(ctx: Ctx): HTMLElement {
  const exams = ctx.state.exams;

  return el(
    'div',
    { class: 'card' },
    el('h2', {}, 'Экзамены'),
    exams.length === 0
      ? el('p', { class: 'muted' }, 'Экзаменов пока нет.')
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
              el('th', {}, 'Вопросов'),
              el('th', {}, 'Макс. балл'),
              el('th', {}, 'Порог'),
              el('th', {}, 'Сдач'),
              el('th', {}, ''),
            ),
          ),
          el(
            'tbody',
            {},
            ...exams.map((exam) =>
              el(
                'tr',
                { class: exam.status === 'archived' ? 'is-muted' : '' },
                el('td', {}, exam.title),
                el(
                  'td',
                  {},
                  exam.status === 'published'
                    ? badge(EXAM_STATUS_LABELS[exam.status], 'ok')
                    : exam.status === 'draft'
                      ? badge(EXAM_STATUS_LABELS[exam.status], 'warn')
                      : badge(EXAM_STATUS_LABELS[exam.status], 'neutral'),
                ),
                el('td', {}, String(exam.questions_count)),
                el('td', {}, String(exam.max_score)),
                el('td', {}, (exam.pass_percent ?? 60) + '%'),
                el('td', {}, String(exam.attempts_count)),
                el(
                  'td',
                  { class: 'cell-actions' },
                  el(
                    'span',
                    { class: 'row-actions' },
                    button('Открыть', () => void ctx.openExam(exam.id), 'ghost'),
                    exam.status === 'draft'
                      ? button(
                          'Опубликовать',
                          () =>
                            void ctx.run(async () => {
                              await examsApi.publishExam(exam.id);
                              ctx.notify('Экзамен опубликован');
                              await ctx.refresh();
                            }),
                          'primary',
                        )
                      : null,
                    exam.status === 'published'
                      ? button(
                          'В архив',
                          () =>
                            void ctx.run(async () => {
                              await examsApi.archiveExam(exam.id);
                              ctx.notify('Экзамен отправлен в архив');
                              await ctx.refresh();
                            }),
                          'danger',
                        )
                      : null,
                  ),
                ),
              ),
            ),
          ),
        ),
  );
}

function editorView(ctx: Ctx, editor: NonNullable<Ctx['state']['editor']>): HTMLElement {
  const exam = editor.exam;
  const isDraft = exam.status === 'draft';

  return el(
    'div',
    { class: 'stack' },
    el(
      'div',
      { class: 'card' },
      el(
        'div',
        { class: 'card-head' },
        el(
          'div',
          {},
          el('h2', {}, exam.title),
          el(
            'p',
            { class: 'muted small' },
            'Вопросов: ' +
              exam.questions_count +
              ' · макс. балл: ' +
              exam.max_score +
              ' · порог: ' +
              (exam.pass_percent ?? 60) +
              '%' +
              ' · ' +
              POLICY_LABELS[exam.attempt_policy] +
              ' · ' +
              (exam.time_limit_minutes ? exam.time_limit_minutes + ' мин' : 'без ограничения времени'),
          ),
        ),
        el(
          'span',
          { class: 'row-actions' },
          exam.status === 'published'
            ? badge(EXAM_STATUS_LABELS.published, 'ok')
            : badge(EXAM_STATUS_LABELS[exam.status], 'warn'),
          button('К списку', () => ctx.closeExam(), 'ghost'),
        ),
      ),
      exam.instructions ? el('p', {}, exam.instructions) : null,
      isDraft
        ? el(
            'p',
            { class: 'muted small' },
            'Отметьте вопросы из банка группы. Состав фиксируется при публикации и дальше не меняется.',
          )
        : el(
            'p',
            { class: 'muted small' },
            'Экзамен опубликован: состав вопросов зафиксирован. Правки в банке на него не влияют.',
          ),
    ),
    isDraft ? examForm(ctx, ctx.state.activeGroupId ?? '', exam) : null,
    isDraft ? questionPicker(ctx, editor) : snapshotList(editor),
    attemptsCard(ctx, editor),
  );
}

function questionPicker(ctx: Ctx, editor: NonNullable<Ctx['state']['editor']>): HTMLElement {
  const bank = ctx.state.questions;
  const selected = new Set(editor.selectedIds);

  const save = () =>
    void ctx.run(async () => {
      await examsApi.setExamQuestions(editor.exam.id, editor.selectedIds);
      ctx.notify('Состав экзамена сохранён');
      await ctx.refresh();
    });

  return el(
    'div',
    { class: 'card' },
    el('h2', {}, 'Вопросы из банка'),
    bank.length === 0
      ? el('p', { class: 'muted' }, 'В банке группы нет вопросов — добавьте их на вкладке «Банк вопросов».')
      : el(
          'ul',
          { class: 'plain-list' },
          ...bank.map((question) => {
            const checkbox = el('input', {
              type: 'checkbox',
              checked: selected.has(question.id),
              onchange: (event: Event) => {
                if ((event.target as HTMLInputElement).checked) editor.selectedIds.push(question.id);
                else
                  editor.selectedIds = editor.selectedIds.filter((id) => id !== question.id);
              },
            });

            return el(
              'li',
              {},
              el(
                'label',
                { class: 'check-row grow' },
                checkbox,
                el(
                  'span',
                  {},
                  el('span', { class: 'list-title' }, question.prompt),
                  el(
                    'span',
                    { class: 'muted small' },
                    KIND_LABELS[question.kind] + ' · ' + question.points + ' б.',
                  ),
                ),
              ),
            );
          }),
        ),
    el(
      'div',
      { class: 'row-actions' },
      button('Сохранить состав', save, 'ghost'),
      button('Сохранить и опубликовать', () => {
        const selectedCount = editor.selectedIds.length;
        if (selectedCount === 0) {
          ctx.notify('Выберите хотя бы один вопрос', 'error');
          return;
        }
        void ctx.run(async () => {
          await examsApi.setExamQuestions(editor.exam.id, editor.selectedIds);
          await examsApi.publishExam(editor.exam.id);
          ctx.notify('Экзамен опубликован');
          await ctx.refresh();
        });
      }, 'primary'),
    ),
  );
}

function snapshotList(editor: NonNullable<Ctx['state']['editor']>): HTMLElement {
  return el(
    'div',
    { class: 'card' },
    el('h2', {}, 'Вопросы экзамена'),
    editor.questions.length === 0
      ? el('p', { class: 'muted' }, 'В экзамене нет вопросов.')
      : el(
          'ol',
          { class: 'question-list' },
          ...editor.questions.map((question) =>
            el(
              'li',
              { class: 'question' },
              el(
                'div',
                { class: 'row-between' },
                el('span', { class: 'list-title' }, question.prompt),
                badge(question.points + ' б.', 'neutral'),
              ),
              question.kind === 'text'
                ? el('p', { class: 'muted small' }, 'Ответ: ' + formatCorrect(question))
                : questionOptionsView(question),
            ),
          ),
        ),
  );
}

function attemptsCard(ctx: Ctx, editor: NonNullable<Ctx['state']['editor']>): HTMLElement {
  return el(
    'div',
    { class: 'card' },
    el(
      'div',
      { class: 'card-head' },
      el('h2', {}, 'Попытки учащихся'),
      button('Обновить', () => void ctx.refresh(), 'ghost'),
    ),
    editor.attempts.length === 0
      ? el('p', { class: 'muted' }, 'Пока никто не сдавал этот экзамен.')
      : el(
          'table',
          { class: 'table' },
          el(
            'thead',
            {},
            el(
              'tr',
              {},
              el('th', {}, 'Учащийся'),
              el('th', {}, 'Попытка'),
              el('th', {}, 'Статус'),
              el('th', {}, 'Баллы'),
              el('th', {}, 'Сдано'),
            ),
          ),
          el(
            'tbody',
            {},
            ...editor.attempts.map((attempt) =>
              el(
                'tr',
                {},
                el(
                  'td',
                  {},
                  attempt.student_name || attempt.student_email || '—',
                ),
                el('td', {}, '№' + attempt.attempt_no),
                el(
                  'td',
                  {},
                  attempt.status === 'submitted'
                    ? badge('сдано', 'ok')
                    : badge('идёт', 'warn'),
                ),
                el(
                  'td',
                  {},
                  attempt.score === null || attempt.score === undefined
                    ? '—'
                    : attempt.score + ' / ' + (attempt.max_score ?? 0),
                ),
                el(
                  'td',
                  {},
                  attempt.submitted_at ? formatDate(attempt.submitted_at) : '—',
                ),
              ),
            ),
          ),
        ),
  );
}
