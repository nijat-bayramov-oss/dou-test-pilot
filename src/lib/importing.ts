import type { QuestionKind } from './exams';
import type { Json } from './types';

export interface ParsedQuestion {
  row: number;
  kind: QuestionKind;
  prompt: string;
  options: string[];
  correct: Json;
  points: number;
}

export interface ParsedStudent {
  row: number;
  email: string;
  full_name: string;
}

export interface ParseResult<T> {
  items: T[];
  errors: string[];
}

export const QUESTION_IMPORT_HINT =
  'Колонки: Тип, Вопрос, Вариант 1…N, Правильные, Баллы. Тип: «Один ответ», «Несколько ответов» или «Точный ввод». В «Правильные» для выбора укажите номера вариантов через запятую.';

export const STUDENT_IMPORT_HINT =
  'Колонки: ФИО, Email. Зарегистрированные пользователи попадут в группу сразу, остальные — автоматически после регистрации с этим email.';

const MAX_STUDENTS = 500;

/** Читает первый лист XLSX или CSV в матрицу строк. */
export async function readSheet(file: File): Promise<string[][]> {
  const XLSX = await import('xlsx');
  const buffer = await file.arrayBuffer();
  const book = XLSX.read(buffer, { type: 'array' });
  const sheetName = book.SheetNames[0];

  if (!sheetName) throw new Error('В файле нет листов');

  const sheet = book.Sheets[sheetName];
  if (!sheet) throw new Error('Не удалось прочитать первый лист');

  const rows = XLSX.utils.sheet_to_json<Array<string | number>>(sheet, {
    header: 1,
    raw: false,
    defval: '',
  });

  return rows.map((row) =>
    row.map((cell) => String(cell ?? '').replace(/^\uFEFF/, '').trim()),
  );
}

function norm(value: string): string {
  return value.trim().toLowerCase().replace(/ё/g, 'е');
}

function isEmptyRow(row: string[]): boolean {
  return row.every((cell) => cell.trim().length === 0);
}

function parsePoints(raw: string): number {
  const value = Number.parseInt(raw.replace(/[^\d-]/g, ''), 10);
  return Number.isFinite(value) ? value : 1;
}

export function parseQuestions(rows: string[][]): ParseResult<ParsedQuestion> {
  const items: ParsedQuestion[] = [];
  const errors: string[] = [];

  const headerRow = rows.findIndex((row) =>
    row.some((cell) => norm(cell).includes('вопрос')),
  );

  if (headerRow < 0) {
    return {
      items,
      errors: ['Не найдена строка заголовков: нужна колонка «Вопрос». Скачайте шаблон и заполните его.'],
    };
  }

  const header = rows[headerRow].map(norm);
  const promptIdx = header.findIndex((cell) => cell.includes('вопрос'));
  const kindIdx = header.findIndex(
    (cell) => cell.startsWith('тип') || cell === 'kind' || cell === 'type',
  );
  const correctIdx = header.findIndex(
    (cell) => cell.includes('правильн') || cell === 'ответ' || cell === 'correct',
  );
  const pointsIdx = header.findIndex(
    (cell) => cell.startsWith('балл') || cell === 'points',
  );
  const optionIdxs = header
    .map((cell, index) => ({ cell, index }))
    .filter(({ cell }) => /^(вариант|вар\.?|option)/.test(cell))
    .map(({ index }) => index);

  if (promptIdx < 0) {
    return { items, errors: ['В заголовках нет колонки «Вопрос».'] };
  }

  if (correctIdx < 0) {
    return {
      items,
      errors: ['В заголовках нет колонки «Правильные» (или «Ответ»).'],
    };
  }

  for (let index = headerRow + 1; index < rows.length; index += 1) {
    const row = rows[index];
    if (!row || isEmptyRow(row)) continue;

    const rowLabel = 'Строка ' + (index + 1) + ': ';
    const prompt = (row[promptIdx] ?? '').trim();
    const options = optionIdxs
      .map((optionIndex) => (row[optionIndex] ?? '').trim())
      .filter((option) => option.length > 0);
    const correctRaw = (row[correctIdx] ?? '').trim();
    const kindRaw = kindIdx >= 0 ? (row[kindIdx] ?? '') : '';
    const kind = detectKind(kindRaw, options.length, correctRaw, options);

    if (prompt.length < 3) {
      errors.push(rowLabel + 'вопрос слишком короткий.');
      continue;
    }

    if (prompt.length > 2000) {
      errors.push(rowLabel + 'вопрос длиннее 2000 символов.');
      continue;
    }

    const points = parsePoints(pointsIdx >= 0 ? (row[pointsIdx] ?? '1') : '1');

    if (points < 1 || points > 100) {
      errors.push(rowLabel + 'баллы должны быть от 1 до 100.');
      continue;
    }

    if (kind === 'text') {
      if (correctRaw.length === 0) {
        errors.push(rowLabel + 'для точного ввода не указан правильный ответ.');
        continue;
      }

      items.push({
        row: index + 1,
        kind,
        prompt,
        options: [],
        correct: correctRaw,
        points,
      });
      continue;
    }

    if (options.length < 2) {
      errors.push(rowLabel + 'нужно не меньше двух вариантов ответа.');
      continue;
    }

    if (kind === 'single') {
      const parsed = parseSingleCorrect(correctRaw, options);

      if (parsed === null) {
        errors.push(rowLabel + 'не удалось определить правильный вариант.');
        continue;
      }

      items.push({
        row: index + 1,
        kind,
        prompt,
        options,
        correct: parsed,
        points,
      });
      continue;
    }

    const parsed = parseMultipleCorrect(correctRaw, options);

    if (parsed.length === 0) {
      errors.push(rowLabel + 'не удалось определить правильные варианты.');
      continue;
    }

    items.push({
      row: index + 1,
      kind,
      prompt,
      options,
      correct: parsed,
      points,
    });
  }

  if (items.length === 0 && errors.length === 0) {
    errors.push('В файле нет строк с вопросами.');
  }

  return { items, errors };
}

function detectKind(
  raw: string,
  optionsCount: number,
  correctRaw: string,
  options: string[],
): QuestionKind {
  const value = norm(raw);

  if (value.includes('один') || value.includes('одиноч') || value.includes('single')) {
    return 'single';
  }

  if (value.includes('неск') || value.includes('множ') || value.includes('multiple')) {
    return 'multiple';
  }

  if (value.includes('текст') || value.includes('ввод') || value.includes('text')) {
    return 'text';
  }

  if (optionsCount === 0) return 'text';

  const tokens = correctRaw.split(/[,;]+/).filter((token) => token.trim().length > 0);

  if (tokens.length > 1) return 'multiple';

  if (tokens.length === 1) {
    const token = norm(tokens[0]);

    if (/^\d+$/.test(token)) return 'single';

    const byText = options.some((option) => norm(option) === token);
    if (byText) return 'single';
  }

  return /[,;]/.test(correctRaw) ? 'multiple' : 'single';
}

function parseSingleCorrect(raw: string, options: string[]): number | null {
  const value = raw.trim();
  if (value.length === 0) return null;

  if (/^\d+$/.test(value)) {
    const index = Number.parseInt(value, 10);
    return index >= 1 && index <= options.length ? index : null;
  }

  const byText = options.findIndex((option) => norm(option) === norm(value));
  return byText >= 0 ? byText + 1 : null;
}

function parseMultipleCorrect(raw: string, options: string[]): number[] {
  const tokens = raw
    .split(/[,;]+/)
    .map((token) => token.trim())
    .filter((token) => token.length > 0);
  const result = new Set<number>();

  for (const token of tokens) {
    if (/^\d+$/.test(token)) {
      const index = Number.parseInt(token, 10);
      if (index >= 1 && index <= options.length) result.add(index);
      continue;
    }

    const byText = options.findIndex((option) => norm(option) === norm(token));
    if (byText >= 0) result.add(byText + 1);
  }

  return Array.from(result).sort((a, b) => a - b);
}

export function parseStudents(rows: string[][]): ParseResult<ParsedStudent> {
  const items: ParsedStudent[] = [];
  const errors: string[] = [];
  const seen = new Set<string>();

  const headerRow = rows.findIndex((row) =>
    row.some((cell) => {
      const value = norm(cell);
      return value.includes('email') || value.includes('почта') || value.includes('e-mail');
    }),
  );

  if (headerRow < 0) {
    return {
      items,
      errors: ['Не найдена строка заголовков: нужна колонка «Email». Скачайте шаблон и заполните его.'],
    };
  }

  const header = rows[headerRow].map(norm);
  const emailIdx = header.findIndex(
    (cell) => cell.includes('email') || cell.includes('почта') || cell.includes('e-mail'),
  );
  const nameIdx = header.findIndex(
    (cell) => cell.includes('фио') || cell.includes('имя') || cell.includes('студент') || cell === 'name',
  );

  if (emailIdx < 0) {
    return { items, errors: ['В заголовках нет колонки «Email».'] };
  }

  for (let index = headerRow + 1; index < rows.length; index += 1) {
    const row = rows[index];
    if (!row || isEmptyRow(row)) continue;

    if (items.length >= MAX_STUDENTS) {
      errors.push('За один импорт можно добавить не больше ' + MAX_STUDENTS + ' учащихся.');
      break;
    }

    const rowLabel = 'Строка ' + (index + 1) + ': ';
    const email = (row[emailIdx] ?? '').trim().toLowerCase();
    const fullName = nameIdx >= 0 ? (row[nameIdx] ?? '').trim() : '';

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
      errors.push(rowLabel + 'некорректный email «' + email + '».');
      continue;
    }

    if (seen.has(email)) {
      errors.push(rowLabel + 'email ' + email + ' уже указан выше.');
      continue;
    }

    seen.add(email);
    items.push({ row: index + 1, email, full_name: fullName });
  }

  if (items.length === 0 && errors.length === 0) {
    errors.push('В файле нет строк с учащимися.');
  }

  return { items, errors };
}

// ---------------------------------------------------------------------------
// Шаблоны
// ---------------------------------------------------------------------------

export async function downloadQuestionTemplate(): Promise<void> {
  const XLSX = await import('xlsx');

  const sheet = XLSX.utils.aoa_to_sheet([
    ['Тип', 'Вопрос', 'Вариант 1', 'Вариант 2', 'Вариант 3', 'Вариант 4', 'Правильные', 'Баллы'],
    ['Один ответ', 'Сколько будет 2 + 2?', '3', '4', '5', '', '2', 1],
    ['Несколько ответов', 'Какие числа простые?', '2', '4', '7', '', '1, 3', 2],
    ['Точный ввод', 'Столица России?', '', '', '', '', 'Москва', 1],
  ]);
  sheet['!cols'] = [
    { wch: 18 },
    { wch: 42 },
    { wch: 18 },
    { wch: 18 },
    { wch: 18 },
    { wch: 18 },
    { wch: 18 },
    { wch: 8 },
  ];

  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, 'Вопросы');
  XLSX.writeFile(book, 'shablon-voprosov.xlsx');
}

export async function downloadStudentTemplate(): Promise<void> {
  const XLSX = await import('xlsx');

  const sheet = XLSX.utils.aoa_to_sheet([
    ['ФИО', 'Email'],
    ['Иванов Иван Иванович', 'ivanov@mail.ru'],
    ['Петрова Мария Сергеевна', 'petrova@yandex.ru'],
  ]);
  sheet['!cols'] = [{ wch: 32 }, { wch: 30 }];

  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, 'Учащиеся');
  XLSX.writeFile(book, 'shablon-uchashchihsya.xlsx');
}
