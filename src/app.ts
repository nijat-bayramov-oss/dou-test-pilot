import { api } from './lib/api';
import { loadIdentity, signOut } from './lib/session';
import { supabase } from './lib/supabase';
import {
  isStaff,
  ROLE_LABELS,
  type GroupInvite,
  type GroupMember,
  type GroupOverview,
  type Identity,
  type MemberRecord,
  type MyRequest,
  type PendingRequest,
  type SystemState,
} from './lib/types';
import {
  examsApi,
  type Analytics,
  type BankQuestion,
  type ExamAttemptRow,
  type ExamSummary,
  type Gradebook,
  type MyAttempt,
  type StudentExam,
  type TeacherQuestion,
} from './lib/exams';
import {
  attendanceApi,
  type AttendanceMatrix,
  type MyAttendanceRow,
} from './lib/attendance';
import {
  scheduleApi,
  type MyScheduleRow,
  type ScheduleRow,
} from './lib/schedule';
import { APP_SUBTITLE, APP_TITLE } from './lib/config';
import { badge, button, el, toast } from './ui/dom';
import { authPage } from './pages/auth';
import { studentPage } from './pages/student';
import { staffPage } from './pages/staff';
import { stopAttemptTimer } from './pages/exam';

export type Tab =
  | 'groups'
  | 'questions'
  | 'exams'
  | 'gradebook'
  | 'attendance'
  | 'schedule'
  | 'analytics'
  | 'requests'
  | 'access';
export type StudentTab =
  | 'exams'
  | 'schedule'
  | 'group'
  | 'requests'
  | 'results'
  | 'attendance';

export interface ExamEditor {
  exam: ExamSummary;
  questions: TeacherQuestion[];
  attempts: ExamAttemptRow[];
  selectedIds: string[];
}

export interface ActiveAttempt {
  id: string;
  examTitle: string;
  groupName: string;
  deadlineAt: string | null;
}

export interface AppState {
  identity: Identity | null;
  system: SystemState;
  groups: GroupOverview[];
  pending: PendingRequest[];
  myRequests: MyRequest[];
  members: MemberRecord[];
  tab: Tab;
  studentTab: StudentTab;
  selectedGroup: GroupOverview | null;
  groupMembers: GroupMember[];
  groupInvites: GroupInvite[];
  activeGroupId: string | null;
  questions: BankQuestion[];
  exams: ExamSummary[];
  editor: ExamEditor | null;
  gradebook: Gradebook | null;
  attendance: AttendanceMatrix | null;
  schedule: ScheduleRow[] | null;
  analytics: Analytics | null;
  studentExams: StudentExam[];
  myAttempts: MyAttempt[];
  myAttendance: MyAttendanceRow[];
  mySchedule: MyScheduleRow[];
  attempt: ActiveAttempt | null;
}

export interface Ctx {
  state: AppState;
  refresh: () => Promise<void>;
  setTab: (tab: Tab) => void;
  setStudentTab: (tab: StudentTab) => void;
  setActiveGroup: (groupId: string) => Promise<void>;
  selectGroup: (group: GroupOverview) => Promise<void>;
  closeGroup: () => void;
  openExam: (examId: string) => Promise<void>;
  closeExam: () => void;
  openAttempt: (attemptId: string, exam: StudentExam, deadlineAt: string | null) => void;
  cancelAttempt: () => void;
  finishAttempt: () => void;
  run: (action: () => Promise<void>) => Promise<void>;
  notify: (message: string, kind?: 'ok' | 'error') => void;
  logout: () => Promise<void>;
}

const emptyState = (): AppState => ({
  identity: null,
  system: { has_owner: false, user_role: null },
  groups: [],
  pending: [],
  myRequests: [],
  members: [],
  tab: 'groups',
  studentTab: 'exams',
  selectedGroup: null,
  groupMembers: [],
  groupInvites: [],
  activeGroupId: null,
  questions: [],
  exams: [],
  editor: null,
  gradebook: null,
  attendance: null,
  schedule: null,
  analytics: null,
  studentExams: [],
  myAttempts: [],
  myAttendance: [],
  mySchedule: [],
  attempt: null,
});

export function startApp(): void {
  const root = document.getElementById('app');
  if (!root) throw new Error('Не найден #app');

  const state = emptyState();
  let busy = false;
  let reloadSeq = 0;
  let signingOut = false;
  let authRetryAt = 0;

  const paint = (): void => {
    stopAttemptTimer();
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
      state.groupInvites = [];
      state.editor = null;
      state.questions = [];
      state.exams = [];
      state.gradebook = null;
      state.attendance = null;
      state.schedule = null;
      state.analytics = null;
      void reload(true);
    },
    setStudentTab: (tab) => {
      state.studentTab = tab;
      paint();
    },
    setActiveGroup: async (groupId) => {
      state.activeGroupId = groupId;
      state.questions = [];
      state.exams = [];
      state.editor = null;
      state.gradebook = null;
      state.attendance = null;
      state.schedule = null;
      state.analytics = null;
      await reload(true);
    },
    selectGroup: async (group) => {
      state.selectedGroup = group;
      state.groupMembers = [];
      state.groupInvites = [];
      paint();
      try {
        const [members, invites] = await Promise.all([
          api.groupMembers(group.id),
          // Список приглашений появился в миграции 0008. Пока она не применена,
          // участники должны открываться как обычно.
          api.groupInvites(group.id).catch(() => [] as GroupInvite[]),
        ]);
        state.groupMembers = members;
        state.groupInvites = invites;
      } catch (error) {
        toast(errorText(error), 'error');
      }
      paint();
    },
    closeGroup: () => {
      state.selectedGroup = null;
      state.groupMembers = [];
      state.groupInvites = [];
      paint();
    },
    openExam: async (examId) => {
      const exam = state.exams.find((item) => item.id === examId);
      if (!exam) return;
      state.editor = { exam, questions: [], attempts: [], selectedIds: [] };
      await reload(true);
    },
    closeExam: () => {
      state.editor = null;
      void reload(true);
    },
    openAttempt: (attemptId, exam, deadlineAt) => {
      state.attempt = {
        id: attemptId,
        examTitle: exam.title,
        groupName: exam.group_name,
        deadlineAt,
      };
      paint();
    },
    cancelAttempt: () => {
      state.attempt = null;
      paint();
    },
    finishAttempt: () => {
      state.attempt = null;
      paint();
    },
    run: async (action) => {
      if (busy) return;
      busy = true;
      try {
        await action();
      } catch (error) {
        const message = errorText(error);
        if (!(await handleAuthIssue(message))) {
          toast(message, 'error');
        }
      } finally {
        busy = false;
      }
    },
    notify: (message, kind = 'ok') => toast(message, kind),
    logout: async () => {
      signingOut = true;
      reloadSeq += 1;
      try {
        await signOut();
      } catch {
        // Если сервер недоступен, локальную сессию всё равно очищаем и показываем вход.
      } finally {
        Object.assign(state, emptyState());
        signingOut = false;
        paint();
      }
    },
  };

  const reload = async (shouldPaint: boolean): Promise<void> => {
    const seq = ++reloadSeq;

    try {
      const identity = await loadIdentity();

      if (seq !== reloadSeq) return;

      if (!identity) {
        Object.assign(state, emptyState());
        if (shouldPaint) paint();
        return;
      }

      // Приглашение преподавателя срабатывает при первом входе с этим email.
      const claimed = await api.claimInvites().catch(() => 0);

      if (seq !== reloadSeq) return;

      if (claimed > 0) {
        toast('Вы добавлены в группу по приглашению преподавателя');
      }

      const [systemRows, groups] = await Promise.all([api.systemState(), api.groupsOverview()]);

      if (seq !== reloadSeq) return;

      const system = systemRows[0] ?? { has_owner: true, user_role: identity.role };
      const role = system.user_role ?? identity.role;
      const staff = isStaff(role);

      state.identity = { ...identity, role };
      state.system = system;
      state.groups = groups;

      if (staff) {
        const [pending, members] = await Promise.all([
          api.pendingRequests(),
          role === 'owner' || role === 'admin'
            ? api.membersList()
            : Promise.resolve<MemberRecord[]>([]),
        ]);

        state.pending = pending;
        state.members = members;
        state.myRequests = [];

        if (seq !== reloadSeq) return;

        const selectable = groups.filter(
          (group) =>
            group.status === 'active' &&
            (group.is_owner || role === 'owner' || role === 'admin'),
        );

        if (!state.activeGroupId || !selectable.some((g) => g.id === state.activeGroupId)) {
          state.activeGroupId = selectable[0]?.id ?? null;
        }

        if (state.activeGroupId && (state.tab === 'questions' || state.tab === 'exams')) {
          state.questions = await examsApi.questions(state.activeGroupId);
        }

        if (state.activeGroupId && state.tab === 'exams') {
          state.exams = await examsApi.examList(state.activeGroupId);

          if (state.editor) {
            const fresh = state.exams.find((exam) => exam.id === state.editor?.exam.id) ?? null;

            if (!fresh) {
              state.editor = null;
            } else {
              const [questions, attempts] = await Promise.all([
                examsApi.examQuestionsTeacher(fresh.id),
                examsApi.examAttempts(fresh.id),
              ]);

              state.editor = {
                exam: fresh,
                questions,
                attempts,
                selectedIds: questions
                  .map((question) => question.source_question_id)
                  .filter((id): id is string => Boolean(id)),
              };
            }
          }
        }
        if (state.activeGroupId && state.tab === 'gradebook') {
          state.gradebook = await examsApi.gradebook(state.activeGroupId);
        }

        if (state.activeGroupId && state.tab === 'attendance') {
          state.attendance = await attendanceApi.matrix(state.activeGroupId);
        }

        if (state.activeGroupId && state.tab === 'schedule') {
          state.schedule = await scheduleApi.list(state.activeGroupId);
        }

        if (state.activeGroupId && state.tab === 'analytics') {
          state.analytics = await examsApi.analytics(state.activeGroupId);
        }
      } else {
        state.pending = [];
        state.members = [];
        state.gradebook = null;
        state.attendance = null;
        state.schedule = null;
        state.analytics = null;

        const [myRequests, exams, attempts, attendance, schedule] = await Promise.all([
          api.myRequests(),
          examsApi.studentExams(),
          examsApi.myAttempts(),
          attendanceApi.mine().catch((): MyAttendanceRow[] => []),
          scheduleApi.mine().catch((): MyScheduleRow[] => []),
        ]);

        if (seq !== reloadSeq) return;

        state.myRequests = myRequests;
        state.studentExams = exams;
        state.myAttempts = attempts;
        state.myAttendance = attendance;
        state.mySchedule = schedule;
      }

      if (seq !== reloadSeq) return;

      if (state.selectedGroup) {
        const fresh = groups.find((group) => group.id === state.selectedGroup?.id) ?? null;
        state.selectedGroup = fresh;
        if (!fresh) state.groupMembers = [];
      }
    } catch (error) {
      if (seq !== reloadSeq) return;
      const message = errorText(error);
      if (await handleAuthIssue(message)) return;
      toast(message, 'error');
    }

    if (shouldPaint && seq === reloadSeq) paint();
  };

  /**
   * Потеря сессии или гонка обновления токена выглядит как permission denied
   * на RPC. В этом случае либо показываем вход, либо один раз пробуем
   * перезагрузить данные — в зависимости от того, жива ли сессия.
   */
  const handleAuthIssue = async (message: string): Promise<boolean> => {
    if (!isAuthIssue(message)) return false;

    const identity = await loadIdentity().catch(() => null);

    if (!identity) {
      reloadSeq += 1;
      Object.assign(state, emptyState());
      paint();
      return true;
    }

    if (Date.now() - authRetryAt > 5000) {
      authRetryAt = Date.now();
      window.setTimeout(() => void reload(true), 800);
    } else {
      toast('Не удалось получить данные. Проверьте интернет и повторите.', 'error');
    }

    return true;
  };

  // Выход в другой вкладке или сбой обновления токена должен сразу вернуть вход.
  supabase.auth.onAuthStateChange((event) => {
    if (event !== 'SIGNED_OUT') return;
    reloadSeq += 1;
    Object.assign(state, emptyState());
    paint();
  });

  void reload(true);

  // Реагируем на возврат фокуса, но не мешаем прохождению экзамена и выходу.
  window.addEventListener('focus', () => {
    if (state.attempt || signingOut) return;
    void reload(true);
  });
}

function errorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);

  if (/failed to fetch|networkerror|load failed|fetch failed|network request failed/i.test(message)) {
    return 'Нет связи с сервером. Проверьте интернет и повторите.';
  }

  return message;
}

function isAuthIssue(message: string): boolean {
  return /permission denied for (function|table)|jwt|not authenticated|invalid claim/i.test(
    message,
  );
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
