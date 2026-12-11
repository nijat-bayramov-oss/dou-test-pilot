import { rpc } from './api';

export type AttendanceStatus = 'present' | 'late' | 'absent' | 'excused' | 'sick';

export interface AttendanceLesson {
  id: string;
  lesson_date: string;
  starts_at: string | null;
  topic: string;
  room: string;
  present_count: number;
  absent_count: number;
}

export interface AttendanceMark {
  lesson_id: string;
  status: AttendanceStatus;
}

export interface AttendanceTotals {
  present: number;
  late: number;
  absent: number;
  excused: number;
  sick: number;
}

export interface AttendanceStudent {
  user_id: string;
  full_name: string;
  email: string | null;
  statuses: AttendanceMark[];
  totals: AttendanceTotals;
}

export interface AttendanceMatrix {
  group_id: string;
  group_name: string;
  lessons: AttendanceLesson[];
  students: AttendanceStudent[];
}

export interface MyAttendanceRow {
  lesson_id: string;
  group_name: string;
  lesson_date: string;
  topic: string;
  status: AttendanceStatus;
}

export const ATTENDANCE_LABELS: Record<AttendanceStatus, string> = {
  present: 'Был',
  late: 'Опоздал',
  absent: 'Не был',
  excused: 'Уважительная причина',
  sick: 'Болезнь',
};

export const ATTENDANCE_SHORT: Record<AttendanceStatus, string> = {
  present: 'П',
  late: 'О',
  absent: 'Н',
  excused: 'У',
  sick: 'Б',
};

export const ATTENDANCE_ORDER: AttendanceStatus[] = [
  'present',
  'late',
  'absent',
  'excused',
  'sick',
];

export function nextStatus(status: AttendanceStatus | null): AttendanceStatus | null {
  switch (status) {
    case null:
      return 'present';
    case 'present':
      return 'absent';
    case 'absent':
      return 'late';
    case 'late':
      return 'excused';
    case 'excused':
      return 'sick';
    default:
      return null;
  }
}

/** Дата занятия приходит как YYYY-MM-DD, часовой пояс тут не нужен. */
export function formatLessonDate(value: string): string {
  const [year, month, day] = value.slice(0, 10).split('-');
  if (!year || !month || !day) return value;
  return `${day}.${month}.${year}`;
}

export function todayIso(): string {
  const now = new Date();
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export const attendanceApi = {
  matrix: (groupId: string) => rpc<AttendanceMatrix>('attendance_matrix', { p_group_id: groupId }),

  saveLesson: (groupId: string, date: string, topic: string, lessonId: string | null = null) =>
    rpc<string>('lesson_save', {
      p_lesson_id: lessonId,
      p_group_id: groupId,
      p_date: date,
      p_topic: topic,
      p_start_time: null,
      p_room: '',
    }),

  deleteLesson: (lessonId: string) =>
    rpc<null>('lesson_delete', { p_lesson_id: lessonId }),

  setStatus: (
    lessonId: string,
    studentId: string,
    status: AttendanceStatus | null,
  ) =>
    rpc<null>('attendance_set', {
      p_lesson_id: lessonId,
      p_student_id: studentId,
      p_status: status,
    }),

  fill: (lessonId: string, status: AttendanceStatus) =>
    rpc<null>('attendance_fill', { p_lesson_id: lessonId, p_status: status }),

  mine: () => rpc<MyAttendanceRow[]>('my_attendance'),
};
