import { api } from './lib/api';
import { loadIdentity, signOut } from './lib/session';
import {
  isStaff,
  ROLE_LABELS,
  type GroupMember,
  type GroupOverview,
  type Identity,
  type MemberRecord,
  type MyRequest,
  type PendingRequest,
  type SystemState,
} from './lib/types';
import { APP_SUBTITLE, APP_TITLE } from './lib/config';
import { badge, button, el, toast } from './ui/dom';
import { authPage } from './pages/auth';
import { studentPage } from './pages/student';
import { staffPage } from './pages/staff';

export type Tab = 'groups' | 'requests' | 'access';

export interface AppState {
  identity: Identity | null;
  system: SystemState;
  groups: GroupOverview[];
  pending: PendingRequest[];
  myRequests: MyRequest[];
  members: MemberRecord[];
  tab: Tab;
  selectedGroup: GroupOverview | null;
  groupMembers: GroupMember[];
}

export interface Ctx {
  state: AppState;
  refresh: () => Promise<void>;
  setTab: (tab: Tab) => void;
  selectGroup: (group: GroupOverview) => Promise<void>;
  closeGroup: () => void;
  run: (action: () => Promise<void>) => Promise<void>;
  notify: (message: string, kind?: 'ok' | 'error') => void;
  logout: () => Promise<void>;
}

const emptyState = (): AppState => ({
  identity: null,
  system: { has_owner: false, current_role: null },
  groups: [],
  pending: [],
  myRequests: [],
  members: [],
  tab: 'groups',
  selectedGroup: null,
  groupMembers: [],
});

export function startApp(): void {
  const root = document.getElementById('app');
  if (!root) throw new Error('Не найден #app');

  const state = emptyState();
  let busy = false;

  const paint = (): void => {
    root.replaceChildren(renderHeader(ctx), renderMain(ctx));
  };

  const ctx: Ctx = {
    state,
    refresh: async () => {
      await reload(true);
    },
    setTab: (tab) => {
      state.tab = tab;
      state.selectedGroup = null;
      state.groupMembers = [];
      paint();
    },
    selectGroup: async (group) => {
      state.selectedGroup = group;
      state.groupMembers = [];
      paint();
      try {
        state.groupMembers = await api.groupMembers(group.id);
      } catch (error) {
        toast(errorText(error), 'error');
      }
      paint();
    },
    closeGroup: () => {
      state.selectedGroup = null;
      state.groupMembers = [];
      paint();
    },
    run: async (action) => {
      if (busy) return;
      busy = true;
      try {
        await action();
      } catch (error) {
        toast(errorText(error), 'error');
      } finally {
        busy = false;
      }
    },
    notify: (message, kind = 'ok') => toast(message, kind),
    logout: async () => {
      await signOut();
      Object.assign(state, emptyState());
      paint();
    },
  };

  const reload = async (shouldPaint: boolean): Promise<void> => {
    const identity = await loadIdentity();

    if (!identity) {
      Object.assign(state, emptyState());
      if (shouldPaint) paint();
      return;
    }

    const [systemRows, groups] = await Promise.all([api.systemState(), api.groupsOverview()]);
    const system = systemRows[0] ?? { has_owner: true, current_role: identity.role };
    const role = system.current_role ?? identity.role;
    const staff = isStaff(role);

    const [pending, myRequests, members] = await Promise.all([
      staff ? api.pendingRequests() : Promise.resolve<PendingRequest[]>([]),
      staff ? Promise.resolve<MyRequest[]>([]) : api.myRequests(),
      role === 'owner' || role === 'admin' ? api.membersList() : Promise.resolve<MemberRecord[]>([]),
    ]);

    state.identity = { ...identity, role };
    state.system = system;
    state.groups = groups;
    state.pending = pending;
    state.myRequests = myRequests;
    state.members = members;

    if (state.selectedGroup) {
      const fresh = groups.find((group) => group.id === state.selectedGroup?.id) ?? null;
      state.selectedGroup = fresh;
      if (!fresh) state.groupMembers = [];
    }

    if (shouldPaint) paint();
  };

  void reload(true).then(paint);

  // Реагируем на вход/выход в других вкладках
  window.addEventListener('focus', () => {
    void reload(true);
  });
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function renderHeader(ctx: Ctx): HTMLElement {
  const { identity } = ctx.state;

  return el(
    'header',
    { class: 'app-header' },
    el(
      'div',
      { class: 'brand' },
      el('div', { class: 'brand-mark' }, 'Д'),
      el(
        'div',
        {},
        el('div', { class: 'brand-title' }, APP_TITLE),
        el('div', { class: 'brand-subtitle' }, APP_SUBTITLE),
      ),
    ),
    identity
      ? el(
          'div',
          { class: 'header-user' },
          badge(ROLE_LABELS[identity.role], 'info'),
          el('span', { class: 'header-name' }, identity.fullName || identity.email),
          button('Выйти', () => void ctx.logout(), 'ghost'),
        )
      : el('div', { class: 'header-user' }, badge('Пилот на вымышленных данных', 'warn')),
  );
}

function renderMain(ctx: Ctx): HTMLElement {
  const { identity } = ctx.state;

  if (!identity) return authPage(ctx);

  const content = isStaff(identity.role) ? staffPage(ctx) : studentPage(ctx);
  const banner = ctx.state.system.has_owner ? null : ownerBanner(ctx);

  return el('main', { class: 'app-main' }, banner, content);
}

function ownerBanner(ctx: Ctx): HTMLElement {
  return el(
    'div',
    { class: 'card notice notice-warn' },
    el('h2', {}, 'В проекте ещё нет владельца'),
    el(
      'p',
      { class: 'muted' },
      'Первый зарегистрированный пользователь может назначить себя владельцем и управлять ролями. Это делается один раз.',
    ),
    button(
      'Стать владельцем',
      () =>
        void ctx.run(async () => {
          await api.claimOwner();
          ctx.notify('Вы назначены владельцем');
          await ctx.refresh();
        }),
      'primary',
    ),
  );
}
