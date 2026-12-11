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
  const list = el(
    'div',
    { class: 'stack' },
    el('p', { class: 'muted' }, 'Загрузка вопросов…'),
  );

  const submitButton = button('Сдать работу', () => void submit(false), 'primary');

  const deadline = attempt.deadlineAt ? new Date(attempt.deadlineAt).getTime() : null;

  const submit = async (auto: boolean): Promise<void> => {
    if (submitted) return;

    submitted = true;
    stopAttemptTimer();
    submitButton.disabled = true;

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

  if (deadline !== null) {
    updateTimer();
    timerId = window.setInterval(updateTimer, 1000);
  }

  const load = async (): Promise<void> => {
    try {
      const questions = await examsApi.attemptQuestions(attempt.id);
      list.replaceChildren(...questions.map((question) => renderQuestion(question, answers)));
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
        button('Отложить', () => ctx.cancelAttempt(), 'ghost'),
      ),
    ),
    el(
      'div',
      { class: 'card notice' },
      el(
        'p',
        { class: 'muted small' },
        'Отвечайте на вопросы. Попытка засчитывается после нажатия «Сдать работу»; до этого можно отложить и вернуться.',
      ),
    ),
    list,
    el(
      'div',
      { class: 'card exam-footer' },
      el(
        'p',
        { class: 'muted small' },
        'Проверка выполняется на сервере: баллы нельзя изменить из браузера.',
      ),
      submitButton,
    ),
  );
}

function renderQuestion(question: AttemptQuestion, answers: Map<string, AnswerValue>): HTMLElement {
  const body = el('div', { class: 'question-body' });

  if (question.kind === 'text') {
    const input = el('input', {
      class: 'input',
      type: 'text',
      placeholder: 'Ваш ответ',
      autocomplete: 'off',
      oninput: (event: Event) => {
        answers.set(question.id, (event.target as HTMLInputElement).value.trim());
      },
    });

    body.appendChild(input);
  } else if (question.kind === 'single') {
    question.options.forEach((option, index) => {
      const input = el('input', {
        type: 'radio',
        name: 'q-' + question.id,
        onchange: () => answers.set(question.id, index),
      });

      body.appendChild(
        el('label', { class: 'check-row' }, input, el('span', {}, option)),
      );
    });
  } else {
    const boxes: HTMLInputElement[] = question.options.map((option) => {
      const input = el('input', { type: 'checkbox' });

      input.addEventListener('change', () => {
        answers.set(
          question.id,
          boxes.map((box, i) => (box.checked ? i : -1)).filter((i) => i >= 0),
        );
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
