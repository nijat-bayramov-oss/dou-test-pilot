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
import {
  examsApi,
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
  | 'requests'
  | 'access';
export type StudentTab = 'exams' | 'group' | 'requests' | 'results' | 'attendance';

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
  activeGroupId: string | null;
  questions: BankQuestion[];
  exams: ExamSummary[];
  editor: ExamEditor | null;
  gradebook: Gradebook | null;
  attendance: AttendanceMatrix | null;
  studentExams: StudentExam[];
  myAttempts: MyAttempt[];
  myAttendance: MyAttendanceRow[];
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
  activeGroupId: null,
  questions: [],
  exams: [],
  editor: null,
  gradebook: null,
  attendance: null,
  studentExams: [],
  myAttempts: [],
  myAttendance: [],
  attempt: null,
});

export function startApp(): void {
  const root = document.getElementById('app');
  if (!root) throw new Error('Не найден #app');

  const state = emptyState();
  let busy = false;
  let reloadSeq = 0;
  let signingOut = false;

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
      state.editor = null;
      state.questions = [];
      state.exams = [];
      state.gradebook = null;
      state.attendance = null;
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
      await reload(true);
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
        toast(errorText(error), 'error');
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
      } else {
        state.pending = [];
        state.members = [];
        state.gradebook = null;
        state.attendance = null;

        const [myRequests, exams, attempts, attendance] = await Promise.all([
          api.myRequests(),
          examsApi.studentExams(),
          examsApi.myAttempts(),
          attendanceApi.mine().catch((): MyAttendanceRow[] => []),
        ]);

        if (seq !== reloadSeq) return;

        state.myRequests = myRequests;
        state.studentExams = exams;
        state.myAttempts = attempts;
        state.myAttendance = attendance;
      }

      if (seq !== reloadSeq) return;

      if (state.selectedGroup) {
        const fresh = groups.find((group) => group.id === state.selectedGroup?.id) ?? null;
        state.selectedGroup = fresh;
        if (!fresh) state.groupMembers = [];
      }
    } catch (error) {
      if (seq !== reloadSeq) return;
      toast(errorText(error), 'error');
    }

    if (shouldPaint && seq === reloadSeq) paint();
  };

  void reload(true);

  // Реагируем на возврат фокуса, но не мешаем прохождению экзамена и выходу.
  window.addEventListener('focus', () => {
    if (state.attempt || signingOut) return;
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
