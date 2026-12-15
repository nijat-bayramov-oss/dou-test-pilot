import type { Ctx } from '../app';
import { examsApi, KIND_LABELS, type AttemptQuestion } from '../lib/exams';
import { badge, button, el, toast } from '../ui/dom';

let timerId: number | undefined;

export function stopAttemptTimer(): void {
  if (timerId !== undefined) {
    window.clearInterval(timerId);
    timerId = undefined;
  }
}

type AnswerValue = number | number[] | string;

export function attemptPage(ctx: Ctx): HTMLElement {
  const attempt = ctx.state.attempt;
  if (!attempt) return el('div');

  const answers = new Map<string, AnswerValue>();
  let submitted = false;

  const timer = el('div', { class: 'timer' }, 'Без ограничения времени');
  const draftStatus = el('span', { class: 'draft-status muted small' }, '');
  const list = el(
    'div',
    { class: 'stack' },
    el('p', { class: 'muted' }, 'Загрузка вопросов…'),
  );

  const submitButton = button('Сдать работу', () => void submit(false), 'primary');

  const deadline = attempt.deadlineAt ? new Date(attempt.deadlineAt).getTime() : null;

  let saveChain: Promise<void> = Promise.resolve();
  let pendingSaves = 0;
  const debounceTimers = new Map<string, number>();

  const setDraftStatus = (text: string, isError = false): void => {
    draftStatus.textContent = text;
    draftStatus.classList.toggle('is-error', isError);
  };

  const saveNow = (questionId: string, value: AnswerValue): void => {
    pendingSaves += 1;
    setDraftStatus('Сохранение черновика…');

    saveChain = saveChain
      .then(async () => {
        await examsApi.saveAnswer(attempt.id, questionId, value);
        pendingSaves = Math.max(0, pendingSaves - 1);
        if (pendingSaves === 0 && !submitted) {
          setDraftStatus('Черновик сохранён');
        }
      })
      .catch((error: unknown) => {
        pendingSaves = Math.max(0, pendingSaves - 1);
        if (submitted) return;
        setDraftStatus(
          'Черновик не сохранён: ' +
            (error instanceof Error ? error.message : String(error)),
          true,
        );
      });
  };

  const queueSave = (questionId: string, value: AnswerValue): void => {
    const previous = debounceTimers.get(questionId);
    if (previous !== undefined) window.clearTimeout(previous);

    const id = window.setTimeout(() => {
      debounceTimers.delete(questionId);
      if (!submitted) saveNow(questionId, value);
    }, 250);

    debounceTimers.set(questionId, id);
  };

  const flushSaves = async (): Promise<void> => {
    for (const [questionId, id] of Array.from(debounceTimers.entries())) {
      window.clearTimeout(id);
      debounceTimers.delete(questionId);
      const value = answers.get(questionId);
      if (value !== undefined) saveNow(questionId, value);
    }

    await saveChain;
  };

  const submit = async (auto: boolean): Promise<void> => {
    if (submitted) return;

    submitted = true;
    stopAttemptTimer();

    for (const id of debounceTimers.values()) window.clearTimeout(id);
    debounceTimers.clear();

    submitButton.disabled = true;
    draftStatus.classList.remove('is-error');
    draftStatus.textContent = '';

    const payload = Array.from(answers.entries()).map(([question_id, value]) => ({
      question_id,
      value,
    }));

    try {
      const rows = await examsApi.submitAttempt(attempt.id, payload);
      const result = rows[0];

      ctx.notify(
        result ? `Работа сдана: ${result.score} из ${result.max_score} баллов` : 'Работа сдана',
      );
      ctx.finishAttempt();
      await ctx.refresh();
    } catch (error) {
      submitted = false;
      submitButton.disabled = false;
      toast(error instanceof Error ? error.message : String(error), 'error');

      if (auto) {
        timer.textContent = 'Время вышло — нажмите «Сдать работу»';
      }
    }
  };

  const updateTimer = (): void => {
    if (deadline === null) return;

    const left = deadline - Date.now();

    if (left <= 0) {
      timer.textContent = 'Время вышло';
      stopAttemptTimer();
      void submit(true);
      return;
    }

    const total = Math.floor(left / 1000);
    const minutes = Math.floor(total / 60);
    const seconds = total % 60;
    timer.textContent = `Осталось ${minutes}:${String(seconds).padStart(2, '0')}`;
    timer.classList.toggle('timer-low', left < 60_000);
  };

  const load = async (): Promise<void> => {
    try {
      const questions = await examsApi.attemptQuestions(attempt.id);

      let restored = false;

      for (const question of questions) {
        const saved = readSaved(question);
        if (saved !== undefined) {
          answers.set(question.id, saved);
          restored = true;
        }
      }

      list.replaceChildren(
        ...questions.map((question) =>
          renderQuestion(question, answers, (value) => queueSave(question.id, value)),
        ),
      );

      if (restored) setDraftStatus('Черновик восстановлен');

      // Таймер запускаем только после загрузки вопросов и черновиков:
      // иначе при уже истёкшем времени автосдача ушла бы с пустыми ответами.
      if (deadline !== null) {
        updateTimer();
        timerId = window.setInterval(updateTimer, 1000);
      }
    } catch (error) {
      list.replaceChildren(
        el(
          'p',
          { class: 'form-error' },
          error instanceof Error ? error.message : String(error),
        ),
        button('Вернуться к экзаменам', () => ctx.cancelAttempt(), 'ghost'),
      );
    }
  };

  void load();

  return el(
    'div',
    { class: 'stack' },
    el(
      'div',
      { class: 'card exam-head' },
      el(
        'div',
        {},
        el('h2', {}, attempt.examTitle),
        el('p', { class: 'muted small' }, 'Группа: ' + attempt.groupName),
      ),
      el(
        'div',
        { class: 'exam-head-side' },
        timer,
        button(
          'Отложить',
          () => {
            void (async () => {
              await flushSaves();
              if (!submitted) ctx.cancelAttempt();
            })();
          },
          'ghost',
        ),
      ),
    ),
    el(
      'div',
      { class: 'card notice' },
      el(
        'p',
        { class: 'muted small' },
        'Ответы автоматически сохраняются как черновик — можно отложить и вернуться, время при этом продолжает идти. Когда время выйдет, работа сдастся автоматически по сохранённым ответам.',
      ),
    ),
    list,
    el(
      'div',
      { class: 'card exam-footer' },
      el(
        'div',
        { class: 'exam-footer-info' },
        el(
          'p',
          { class: 'muted small' },
          'Проверка выполняется на сервере: баллы нельзя изменить из браузера.',
        ),
        draftStatus,
      ),
      submitButton,
    ),
  );
}

function readSaved(question: AttemptQuestion): AnswerValue | undefined {
  const raw = question.saved_answer;
  if (raw === null || raw === undefined) return undefined;

  if (question.kind === 'text') {
    return typeof raw === 'string' ? raw : String(raw);
  }

  if (question.kind === 'single') {
    const value = typeof raw === 'number' ? raw : Number(raw);
    return Number.isFinite(value) ? value : undefined;
  }

  if (Array.isArray(raw)) {
    return raw.map((item) => Number(item)).filter((item) => Number.isFinite(item));
  }

  return undefined;
}

function renderQuestion(
  question: AttemptQuestion,
  answers: Map<string, AnswerValue>,
  onAnswer: (value: AnswerValue) => void,
): HTMLElement {
  const body = el('div', { class: 'question-body' });
  const saved = answers.get(question.id);

  if (question.kind === 'text') {
    const input = el('input', {
      class: 'input',
      type: 'text',
      placeholder: 'Ваш ответ',
      autocomplete: 'off',
      value: typeof saved === 'string' ? saved : '',
    });

    input.addEventListener('input', () => {
      const value = input.value.trim();
      answers.set(question.id, value);
      onAnswer(value);
    });

    body.appendChild(input);
  } else if (question.kind === 'single') {
    question.options.forEach((option, index) => {
      const input = el('input', {
        type: 'radio',
        name: 'q-' + question.id,
        checked: saved === index,
      });

      input.addEventListener('change', () => {
        answers.set(question.id, index);
        onAnswer(index);
      });

      body.appendChild(
        el('label', { class: 'check-row' }, input, el('span', {}, option)),
      );
    });
  } else {
    const initial = Array.isArray(saved) ? saved : [];

    const boxes: HTMLInputElement[] = question.options.map((option, index) => {
      const input = el('input', { type: 'checkbox', checked: initial.includes(index) });

      input.addEventListener('change', () => {
        const value = boxes
          .map((box, boxIndex) => (box.checked ? boxIndex : -1))
          .filter((boxIndex) => boxIndex >= 0);

        answers.set(question.id, value);
        onAnswer(value);
      });

      body.appendChild(el('label', { class: 'check-row' }, input, el('span', {}, option)));

      return input;
    });
  }

  return el(
    'div',
    { class: 'card question' },
    el(
      'div',
      { class: 'row-between' },
      el(
        'div',
        {},
        el('span', { class: 'list-title' }, question.prompt),
        el('span', { class: 'muted small' }, KIND_LABELS[question.kind]),
      ),
      badge(question.points + ' б.', 'neutral'),
    ),
    body,
  );
}
