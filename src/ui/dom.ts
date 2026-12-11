type Child = Node | string | number | null | undefined | false;
type Attrs = Record<string, unknown>;

/** Небольшой помощник вместо JSX: el('div', { class: 'card' }, 'текст') */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Attrs = {},
  ...children: (Child | Child[])[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);

  for (const [key, value] of Object.entries(attrs)) {
    if (value === null || value === undefined || value === false) continue;

    if (key === 'class') {
      node.className = String(value);
    } else if (key === 'text') {
      node.textContent = String(value);
    } else if (key === 'dataset' && typeof value === 'object') {
      Object.assign(node.dataset, value as Record<string, string>);
    } else if (key.startsWith('on') && typeof value === 'function') {
      node.addEventListener(key.slice(2).toLowerCase(), value as EventListener);
    } else if (value === true) {
      node.setAttribute(key, '');
    } else {
      node.setAttribute(key, String(value));
    }
  }

  append(node, children);
  return node;
}

export function append(parent: Node, children: (Child | Child[])[]): void {
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    parent.appendChild(child instanceof Node ? child : document.createTextNode(String(child)));
  }
}

export function button(
  label: string,
  onClick: (event: MouseEvent) => void,
  variant: 'primary' | 'ghost' | 'danger' = 'primary',
  extra: Attrs = {},
): HTMLButtonElement {
  return el('button', { class: `btn btn-${variant}`, type: 'button', onclick: onClick, ...extra }, label);
}

export function badge(text: string, tone: 'neutral' | 'ok' | 'warn' | 'info' = 'neutral'): HTMLElement {
  return el('span', { class: `badge badge-${tone}` }, text);
}

export function formatDate(iso: string | null): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export interface DialogOptions {
  title: string;
  message?: string;
  details?: string[];
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
}

/** Своё подтверждение вместо системного window.confirm с чёрным фоном. */
export function confirmDialog(options: DialogOptions): Promise<boolean> {
  return openDialog(options, true);
}

/** Информационное окно с одной кнопкой — например, список ошибок импорта. */
export function messageDialog(options: DialogOptions): Promise<void> {
  return openDialog(options, false).then(() => undefined);
}

function openDialog(options: DialogOptions, cancellable: boolean): Promise<boolean> {
  return new Promise((resolve) => {
    const previousFocus = document.activeElement as HTMLElement | null;
    let closed = false;

    const finish = (value: boolean): void => {
      if (closed) return;
      closed = true;
      document.removeEventListener('keydown', onKey);
      overlay.remove();
      previousFocus?.focus?.();
      resolve(value);
    };

    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && cancellable) {
        event.preventDefault();
        finish(false);
      }
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        finish(true);
      }
    };

    const overlay = el('div', {
      class: 'modal-overlay',
      role: 'dialog',
      'aria-modal': 'true',
    });

    const card = el(
      'div',
      { class: 'modal-card' },
      el('h2', { class: 'modal-title' }, options.title),
      options.message ? el('p', { class: 'modal-text' }, options.message) : null,
      options.details && options.details.length > 0
        ? el(
            'ul',
            { class: 'modal-list' },
            ...options.details.map((line) => el('li', {}, line)),
          )
        : null,
      el(
        'div',
        { class: 'modal-actions' },
        cancellable
          ? button(options.cancelLabel ?? 'Отмена', () => finish(false), 'ghost')
          : null,
        button(
          options.confirmLabel ?? 'Понятно',
          () => finish(true),
          options.danger ? 'danger' : 'primary',
        ),
      ),
    );

    overlay.appendChild(card);
    overlay.addEventListener('click', (event) => {
      if (event.target === overlay && cancellable) finish(false);
    });

    document.addEventListener('keydown', onKey);
    document.body.appendChild(overlay);
    (card.querySelector('.btn-primary, .btn-danger') as HTMLElement | null)?.focus();
  });
}

let toastTimer: number | undefined;

export function toast(message: string, kind: 'ok' | 'error' = 'ok'): void {
  let host = document.getElementById('toast-host');
  if (!host) {
    host = el('div', { id: 'toast-host', class: 'toast-host' });
    document.body.appendChild(host);
  }

  host.replaceChildren(el('div', { class: `toast toast-${kind}` }, message));
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => host?.replaceChildren(), 4200);
}
