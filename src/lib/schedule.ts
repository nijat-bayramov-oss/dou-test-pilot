import { rpc } from './api';

export interface ScheduleRow {
  id: string;
  lesson_date: string;
  starts_at: string | null;
  topic: string;
  room: string;
}

export interface MyScheduleRow {
  lesson_id: string;
  group_id: string;
  group_name: string;
  lesson_date: string;
  starts_at: string | null;
  topic: string;
  room: string;
}

export interface SaveLessonInput {
  lessonId?: string | null;
  groupId: string;
  date: string;
  time: string | null;
  topic: string;
  room: string;
}

export interface CreateSeriesInput {
  groupId: string;
  date: string;
  time: string | null;
  topic: string;
  room: string;
  until: string;
}

export interface SeriesResult {
  created: number;
  skipped: number;
}

const WEEKDAYS = [
  'воскресенье',
  'понедельник',
  'вторник',
  'среда',
  'четверг',
  'пятница',
  'суббота',
];

/** Время приходит как HH:MM:SS, в интерфейсе достаточно HH:MM. */
export function formatTime(value: string | null): string {
  if (!value) return '';
  return value.slice(0, 5);
}

/** Дата приходит как YYYY-MM-DD; строим локальную дату без сдвига часового пояса. */
export function weekdayRu(value: string): string {
  const [year, month, day] = value.slice(0, 10).split('-').map(Number);
  if (!year || !month || !day) return '';
  return WEEKDAYS[new Date(year, month - 1, day).getDay()] ?? '';
}

export function todayIso(): string {
  const now = new Date();
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** Прибавляет к дате YYYY-MM-DD указанное число недель без сдвига часового пояса. */
export function addWeeksIso(iso: string, weeks: number): string {
  const [year, month, day] = iso.slice(0, 10).split('-').map(Number);
  if (!year || !month || !day) return iso;

  const date = new Date(year, month - 1, day);
  date.setDate(date.getDate() + weeks * 7);

  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export const scheduleApi = {
  list: (groupId: string) => rpc<ScheduleRow[]>('group_lessons', { p_group_id: groupId }),

  save: (input: SaveLessonInput) =>
    rpc<string>('lesson_save', {
      p_lesson_id: input.lessonId ?? null,
      p_group_id: input.groupId,
      p_date: input.date,
      p_topic: input.topic,
      p_start_time: input.time || null,
      p_room: input.room,
    }),

  createSeries: (input: CreateSeriesInput) =>
    rpc<SeriesResult>('lesson_series_create', {
      p_group_id: input.groupId,
      p_date: input.date,
      p_topic: input.topic,
      p_start_time: input.time || null,
      p_room: input.room,
      p_until: input.until,
    }),

  remove: (lessonId: string) => rpc<null>('lesson_delete', { p_lesson_id: lessonId }),

  mine: () => rpc<MyScheduleRow[]>('my_schedule'),
};
