import { signIn, signUp } from '../lib/session';
import { el, button, toast } from '../ui/dom';
import type { Ctx } from '../app';

type Mode = 'login' | 'signup';

export function authPage(ctx: Ctx): HTMLElement {
  let mode: Mode = 'login';

  const card = el('div', { class: 'card auth-card' });
  const tabs = el('div', { class: 'tabs' });
  const form = el('form', { class: 'form' });

  const errorBox = el('div', { class: 'form-error', hidden: true });

  function setMode(next: Mode): void {
    mode = next;
    errorBox.hidden = true;
    errorBox.textContent = '';
    paint();
  }

  function paint(): void {
    tabs.replaceChildren(
      el(
        'button',
        {
          type: 'button',
          class: `tab${mode === 'login' ? ' is-active' : ''}`,
          onclick: () => setMode('login'),
        },
        'Вход',
      ),
      el(
        'button',
        {
          type: 'button',
          class: `tab${mode === 'signup' ? ' is-active' : ''}`,
          onclick: () => setMode('signup'),
        },
        'Регистрация',
      ),
    );

    const nameInput = el('input', {
      class: 'input',
      type: 'text',
      name: 'fullName',
      placeholder: 'Иванов Иван Иванович',
      autocomplete: 'name',
      required: true,
    });

    const emailInput = el('input', {
      class: 'input',
      type: 'email',
      name: 'email',
      placeholder: 'student@example.com',
      autocomplete: 'email',
      required: true,
    });

    const passwordInput = el('input', {
      class: 'input',
      type: 'password',
      name: 'password',
      placeholder: 'Не менее 6 символов',
      autocomplete: mode === 'login' ? 'current-password' : 'new-password',
      minlength: '6',
      required: true,
    });

    const submit = button(mode === 'login' ? 'Войти' : 'Создать аккаунт', () => {}, 'primary', {
      type: 'submit',
    });

    form.replaceChildren(
      ...(mode === 'signup'
        ? [el('label', { class: 'field' }, el('span', {}, 'ФИО'), nameInput)]
        : []),
      el('label', { class: 'field' }, el('span', {}, 'Email'), emailInput),
      el('label', { class: 'field' }, el('span', {}, 'Пароль'), passwordInput),
      errorBox,
      submit,
    );

    form.onsubmit = (event) => {
      event.preventDefault();
      errorBox.hidden = true;
      submit.disabled = true;

      const fullName = nameInput.value.trim();
      const email = emailInput.value.trim();
      const password = passwordInput.value;

      const task =
        mode === 'login'
          ? signIn(email, password).then(() => ctx.refresh())
          : signUp(email, password, fullName).then((hasSession) => {
              if (hasSession) {
                return ctx.refresh();
              }
              toast(
                'Аккаунт создан. Подтвердите email, затем войдите — либо попросите включить авто-подтверждение.',
                'ok',
              );
              return undefined;
            });

      void task
        .catch((error: unknown) => {
          errorBox.textContent = error instanceof Error ? error.message : String(error);
          errorBox.hidden = false;
        })
        .finally(() => {
          submit.disabled = false;
        });
    };

    card.replaceChildren(
      tabs,
      el('p', { class: 'muted auth-hint' }, 'Вход по email и паролю. Регистрация создаёт профиль учащегося.'),
      form,
    );
  }

  paint();

  return el(
    'section',
    { class: 'auth-wrap' },
    el(
      'div',
      { class: 'auth-intro' },
      el('h1', {}, 'Тестирование и ведомость'),
      el(
        'p',
        { class: 'muted' },
        'Пилотная версия: группы, заявки и роли. Данные тестовые, реальных студентов сюда вносить нельзя.',
      ),
    ),
    card,
  );
}
