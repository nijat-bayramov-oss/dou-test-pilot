import type { Ctx } from '../app';
import {
  POLICY_LABELS,
  type Analytics,
  type AnalyticsExam,
  type AnalyticsHardest,
  type AnalyticsQuestion,
} from '../lib/exams';
import { badge, button, el, formatDate } from '../ui/dom';
import { groupSelector, selectableGroups } from './bank';

const PASS_THRESHOLD = 60;

export function analyticsTab(ctx: Ctx): HTMLElement {
  const groups = selectableGroups(ctx);

  if (groups.length === 0) {
    return el(
      'div',
      { class: 'card notice' },
      el('h2', {}, 'Сначала создайте группу'),
      el(
        'p',
        { class: 'muted' },
        'Аналитика строится по группе. Перейдите на вкладку «Группы» и создайте первую.',
      ),
    );
  }

  const groupId = ctx.state.activeGroupId ?? groups[0].id;
  const data = ctx.state.analytics;
  const fresh = data && data.group_id === groupId ? data : null;

  return el(
    'div',
    { class: 'stack' },
    groupSelector(
      ctx,
      groups,
      'Аналитика считается по сданным попыткам: средний результат, доля сдавших, распределение и самые сложные вопросы.',
    ),
    fresh
      ? analyticsCard(ctx, fresh)
      : el('div', { class: 'card' }, el('p', { class: 'muted' }, 'Загрузка аналитики…')),
  );
}

function analyticsCard(ctx: Ctx, data: Analytics): HTMLElement {
  const hasData = data.exams_count > 0;

  return el(
    'div',
    { class: 'stack' },
    summary(data),
    el(
      'div',
      { class: 'card' },
      el(
        'div',
        { class: 'card-head' },
        el(
          'div',
          {},
          el('h2', {}, 'Аналитика: ' + data.group_name),
          el(
            'p',
            { class: 'muted small' },
            'Порог сдачи — ' +
              PASS_THRESHOLD +
              '%. Для средних учитывается та же попытка, что и в ведомости (правило экзамена).',
          ),
        ),
        el(
          'span',
          { class: 'row-actions no-print' },
          button('Обновить', () => void ctx.refresh(), 'ghost'),
          button('Печать', () => window.print(), 'ghost'),
        ),
      ),
      hasData
        ? el(
            'div',
            { class: 'stack' },
            distributionCard(data),
            ...data.exams.map((exam) => examCard(exam)),
            hardestCard(data.hardest),
          )
        : el(
            'div',
            { class: 'empty-state' },
            el('h3', {}, 'Пока нечего анализировать'),
            el(
              'p',
              { class: 'muted' },
              'Опубликуйте экзамен и дождитесь первых сдач. Аналитика появится сразу после первой завершённой попытки.',
            ),
          ),
    ),
  );
}

function summary(data: Analytics): HTMLElement {
  return el(
    'div',
    { class: 'stat-grid' },
    stat(String(data.students_count), 'учащихся'),
    stat(String(data.exams_count), 'работ'),
    stat(percentText(data.average_percent), 'средний результат'),
    stat(percentText(data.pass_share), 'сдали (≥ ' + PASS_THRESHOLD + '%)'),
  );
}

function stat(value: string, label: string): HTMLElement {
  return el(
    'div',
    { class: 'stat' },
    el('span', { class: 'stat-value' }, value),
    el('span', { class: 'stat-label' }, label),
  );
}

function distributionCard(data: Analytics): HTMLElement {
  const dist = data.distribution;
  const total = dist.failing + dist.low + dist.medium + dist.high;

  const rows: { label: string; tone: string; value: number }[] = [
    { label: '0–59% — ниже порога', tone: 'failing', value: dist.failing },
    { label: '60–74% — удовлетворительно', tone: 'low', value: dist.low },
    { label: '75–89% — хорошо', tone: 'medium', value: dist.medium },
    { label: '90–100% — отлично', tone: 'high', value: dist.high },
  ];

  return el(
    'div',
    { class: 'analytics-block' },
    el(
      'div',
      { class: 'analytics-block-head' },
      el('h3', {}, 'Распределение результатов'),
      el(
        'span',
        { class: 'muted small' },
        total === 0 ? 'нет зачтённых работ' : 'всего результатов: ' + total,
      ),
    ),
    el(
      'div',
      { class: 'dist-list' },
      ...rows.map((row) => {
        const share = total > 0 ? (row.value * 100) / total : 0;
        return el(
          'div',
          { class: 'dist-row' },
          el('span', { class: 'dist-label' }, row.label),
          el(
            'span',
            { class: 'meter' },
            el('span', {
              class: 'meter-fill is-' + row.tone,
              style: 'width: ' + share.toFixed(1) + '%',
            }),
          ),
          el(
            'span',
            { class: 'dist-value' },
            String(row.value) + (total > 0 ? ' · ' + Math.round(share) + '%' : ''),
          ),
        );
      }),
    ),
    el(
      'p',
      { class: 'muted small' },
      'Попыток сдано: ' +
        data.attempts_submitted +
        ' · учащихся с результатом: ' +
        data.students_attempted +
        '.',
    ),
  );
}

function examCard(exam: AnalyticsExam): HTMLElement {
  return el(
    'div',
    { class: 'analytics-block' },
    el(
      'div',
      { class: 'analytics-block-head' },
      el(
        'div',
        {},
        el('h3', {}, exam.title),
        el(
          'span',
          { class: 'muted small' },
          (exam.published_at ? 'опубликован ' + formatDate(exam.published_at) : 'без даты') +
            ' · макс. балл: ' +
            exam.max_score,
        ),
      ),
      el(
        'span',
        { class: 'row-actions' },
        badge(POLICY_LABELS[exam.policy], 'neutral'),
        exam.status === 'archived' ? badge('в архиве', 'warn') : null,
      ),
    ),
    el(
      'div',
      { class: 'metric-row' },
      metric(percentText(exam.average_percent), 'средний'),
      metric(percentText(exam.best_percent), 'лучший'),
      metric(percentText(exam.pass_share), 'сдали'),
      metric(String(exam.counted_students), 'с результатом'),
      metric(String(exam.submitted_attempts), 'сдано попыток'),
    ),
    exam.questions.length === 0
      ? el('p', { class: 'muted small' }, 'В работе нет вопросов.')
      : el(
          'div',
          { class: 'question-stats' },
          ...exam.questions.map((question) => questionRow(question)),
        ),
  );
}

function metric(value: string, label: string): HTMLElement {
  return el(
    'span',
    { class: 'metric' },
    el('span', { class: 'metric-value' }, value),
    el('span', { class: 'metric-label' }, label),
  );
}

function questionRow(question: AnalyticsQuestion): HTMLElement {
  const tone = questionTone(question.correct_percent);

  return el(
    'div',
    { class: 'question-stat' },
    el(
      'div',
      { class: 'question-stat-head' },
      el(
        'span',
        { class: 'question-stat-title' },
        String(question.sort_order) + '. ' + question.prompt,
      ),
      el(
        'span',
        { class: 'muted small' },
        question.points + ' б. · ответили: ' + question.answered,
      ),
    ),
    el(
      'div',
      { class: 'question-stat-meter' },
      el(
        'span',
        { class: 'meter' },
        el('span', {
          class: 'meter-fill is-' + tone,
          style: 'width: ' + (question.correct_percent ?? 0).toFixed(1) + '%',
        }),
      ),
      el(
        'span',
        { class: 'question-stat-value' },
        question.correct_percent === null ? 'нет ответов' : question.correct_percent + '%',
      ),
    ),
  );
}

function hardestCard(questions: AnalyticsHardest[]): HTMLElement {
  return el(
    'div',
    { class: 'analytics-block' },
    el(
      'div',
      { class: 'analytics-block-head' },
      el('h3', {}, 'Самые сложные вопросы'),
      el('span', { class: 'muted small' }, 'ниже всего доля верных ответов'),
    ),
    questions.length === 0
      ? el('p', { class: 'muted small' }, 'Пока нет ответов: вопросы появятся здесь после первых сдач.')
      : el(
          'div',
          { class: 'hardest-list' },
          ...questions.map((question) =>
            el(
              'div',
              { class: 'hardest-row' },
              el(
                'div',
                { class: 'grow' },
                el('span', { class: 'list-title' }, question.prompt),
                el(
                  'span',
                  { class: 'muted small' },
                  question.exam_title +
                    ' · верно ' +
                    question.correct +
                    ' из ' +
                    question.answered,
                ),
              ),
              badge(question.correct_percent + '%', hardestTone(question.correct_percent)),
            ),
          ),
        ),
  );
}

function questionTone(percent: number | null): string {
  if (percent === null) return 'neutral';
  if (percent < 50) return 'failing';
  if (percent < 75) return 'low';
  if (percent < 90) return 'medium';
  return 'high';
}

function hardestTone(percent: number): 'ok' | 'warn' | 'neutral' {
  if (percent < 60) return 'warn';
  if (percent < 90) return 'neutral';
  return 'ok';
}

function percentText(value: number | null): string {
  return value === null ? '—' : value + '%';
}
