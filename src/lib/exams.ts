import { rpc } from './api';
import type { Json } from './types';
export type QuestionKind = 'single' | 'multiple' | 'text';
export type ExamStatus = 'draft' | 'published' | 'archived';
export type AttemptPolicy = 'first' | 'best' | 'latest';
export type AttemptStatus = 'in_progress' | 'submitted';

export interface BankQuestion {
  id: string;
  kind: QuestionKind;
  prompt: string;
  options: string[];
  correct: Json;
  points: number;
  created_at: string;
}

export interface ExamSummary {
  id: string;
  title: string;
  instructions: string;
  time_limit_minutes: number | null;
  attempt_policy: AttemptPolicy;
  max_attempts: number;
  pass_percent: number;
  status: ExamStatus;
  questions_count: number;
  max_score: number;
  published_at: string | null;
  attempts_count: number;
}

export interface TeacherQuestion {
  id: string;
  source_question_id: string | null;
  sort_order: number;
  kind: QuestionKind;
  prompt: string;
  options: string[];
  correct: Json;
  points: number;
}

export interface ExamAttemptRow {
  attempt_id: string;
  student_id: string;
  student_name: string | null;
  student_email: string | null;
  attempt_no: number;
  status: AttemptStatus;
  score: number | null;
  max_score: number | null;
  started_at: string;
  submitted_at: string | null;
}

export interface StudentExam {
  id: string;
  group_name: string;
  title: string;
  instructions: string;
  time_limit_minutes: number | null;
  attempt_policy: AttemptPolicy;
  max_attempts: number;
  questions_count: number;
  max_score: number;
  pass_percent: number;
  attempts_used: number;
  best_score: number | null;
  passed: boolean;
  open_attempt_id: string | null;
  open_deadline: string | null;
}

export interface AttemptQuestion {
  id: string;
  sort_order: number;
  kind: QuestionKind;
  prompt: string;
  options: string[];
  points: number;
  saved_answer: Json | null;
}

export interface StartAttemptRow {
  attempt_id: string;
  deadline_at: string | null;
  resumed: boolean;
}

export interface SubmitResult {
  score: number;
  max_score: number;
}

export interface MyAttempt {
  attempt_id: string;
  exam_id: string;
  exam_title: string;
  group_name: string;
  attempt_no: number;
  status: AttemptStatus;
  started_at: string;
  submitted_at: string | null;
  score: number | null;
  max_score: number | null;
  pass_percent: number;
  passed: boolean;
}

export interface ReviewRow {
  sort_order: number;
  kind: QuestionKind;
  prompt: string;
  options: string[];
  correct: Json;
  answer: Json;
  awarded: number;
  points: number;
  is_correct: boolean;
}

export interface GradebookAttempt {
  attempt_id: string;
  attempt_no: number;
  status: AttemptStatus;
  score: number | null;
  max_score: number | null;
  started_at: string;
  submitted_at: string | null;
}

export interface GradebookCell {
  exam_id: string;
  score: number | null;
  passed: boolean | null;
  attempts_count: number;
  in_progress: boolean;
  last_submitted_at: string | null;
  attempts: GradebookAttempt[];
}

export interface GradebookStudent {
  user_id: string;
  full_name: string;
  email: string | null;
  cells: GradebookCell[];
  total_score: number;
  total_max: number;
  average_percent: number | null;
}

export interface GradebookExam {
  id: string;
  title: string;
  published_at: string | null;
  max_score: number;
  policy: AttemptPolicy;
  pass_percent: number;
  status: ExamStatus;
  submitted_count: number;
  passed_count: number;
  average_percent: number | null;
}

export interface Gradebook {
  group_id: string;
  group_name: string;
  exams: GradebookExam[];
  students: GradebookStudent[];
}

export interface AnalyticsQuestion {
  sort_order: number;
  prompt: string;
  kind: QuestionKind;
  points: number;
  answered: number;
  correct: number;
  correct_percent: number | null;
}

export interface AnalyticsExam {
  id: string;
  title: string;
  status: ExamStatus;
  published_at: string | null;
  max_score: number;
  policy: AttemptPolicy;
  pass_percent: number;
  submitted_attempts: number;
  counted_students: number;
  average_percent: number | null;
  best_percent: number | null;
  pass_share: number | null;
  questions: AnalyticsQuestion[];
}

export interface AnalyticsHardest {
  exam_id: string;
  exam_title: string;
  prompt: string;
  answered: number;
  correct: number;
  correct_percent: number;
}

export interface AnalyticsDistribution {
  failing: number;
  low: number;
  medium: number;
  high: number;
}

export interface Analytics {
  group_id: string;
  group_name: string;
  students_count: number;
  exams_count: number;
  attempts_submitted: number;
  students_attempted: number;
  average_percent: number | null;
  pass_share: number | null;
  distribution: AnalyticsDistribution;
  exams: AnalyticsExam[];
  hardest: AnalyticsHardest[];
}

export interface SaveQuestionInput {
  groupId: string;
  id?: string | null;
  kind: QuestionKind;
  prompt: string;
  options: string[];
  correct: Json;
  points: number;
}

export interface SaveExamInput {
  examId?: string | null;
  groupId: string;
  title: string;
  instructions: string;
  timeLimit: number | null;
  policy: AttemptPolicy;
  maxAttempts: number;
  passPercent: number;
}

export const KIND_LABELS: Record<QuestionKind, string> = {
  single: 'Один ответ',
  multiple: 'Несколько ответов',
  text: 'Точный ввод',
};

export const POLICY_LABELS: Record<AttemptPolicy, string> = {
  first: 'Первая попытка',
  best: 'Лучшая попытка',
  latest: 'Последняя попытка',
};

export const EXAM_STATUS_LABELS: Record<ExamStatus, string> = {
  draft: 'Черновик',
  published: 'Опубликован',
  archived: 'В архиве',
};

export const examsApi = {
  questions: (groupId: string) => rpc<BankQuestion[]>('question_list', { p_group_id: groupId }),

  saveQuestion: (input: SaveQuestionInput) =>
    rpc<string>('save_question', {
      p_group_id: input.groupId,
      p_id: input.id ?? null,
      p_kind: input.kind,
      p_prompt: input.prompt,
      p_options: input.options,
      p_correct: input.correct,
      p_points: input.points,
    }),

  archiveQuestion: (id: string) => rpc<null>('archive_question', { p_id: id }),

  examList: (groupId: string) => rpc<ExamSummary[]>('exam_list', { p_group_id: groupId }),

  saveExam: (input: SaveExamInput) =>
    rpc<string>('exam_save', {
      p_exam_id: input.examId ?? null,
      p_group_id: input.groupId,
      p_title: input.title,
      p_instructions: input.instructions,
      p_time_limit: input.timeLimit,
      p_policy: input.policy,
      p_max_attempts: input.maxAttempts,
      p_pass_percent: input.passPercent,
    }),

  setExamQuestions: (examId: string, questionIds: string[]) =>
    rpc<null>('exam_set_questions', { p_exam_id: examId, p_question_ids: questionIds }),

  publishExam: (examId: string) => rpc<null>('exam_publish', { p_exam_id: examId }),

  archiveExam: (examId: string) => rpc<null>('exam_archive', { p_exam_id: examId }),

  examQuestionsTeacher: (examId: string) =>
    rpc<TeacherQuestion[]>('exam_questions_teacher', { p_exam_id: examId }),

  examAttempts: (examId: string) => rpc<ExamAttemptRow[]>('exam_attempts', { p_exam_id: examId }),

  studentExams: () => rpc<StudentExam[]>('student_exams'),

  startAttempt: (examId: string) =>
    rpc<StartAttemptRow[]>('start_attempt', { p_exam_id: examId }),

  attemptQuestions: (attemptId: string) =>
    rpc<AttemptQuestion[]>('attempt_questions', { p_attempt_id: attemptId }),

  saveAnswer: (attemptId: string, questionId: string, value: number | number[] | string) =>
    rpc<null>('save_attempt_answer', {
      p_attempt_id: attemptId,
      p_question_id: questionId,
      p_value: value,
    }),

  submitAttempt: (
    attemptId: string,
    answers: { question_id: string; value: number | number[] | string }[],
  ) => rpc<SubmitResult[]>('submit_attempt', { p_attempt_id: attemptId, p_answers: answers }),

  myAttempts: () => rpc<MyAttempt[]>('my_attempts'),

  reviewAttempt: (attemptId: string) =>
    rpc<ReviewRow[]>('attempt_review', { p_attempt_id: attemptId }),

  gradebook: (groupId: string) => rpc<Gradebook>('group_gradebook', { p_group_id: groupId }),

  analytics: (groupId: string) => rpc<Analytics>('group_analytics', { p_group_id: groupId }),
};
