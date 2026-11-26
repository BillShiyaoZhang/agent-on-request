import { requireThat } from './errors.mjs';

const timeZone = 'Asia/Shanghai';
const dayMs = 86_400_000;
const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const localDate = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
const localTime = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const isoDate = instant => new Date(instant).toISOString().slice(0, 10);

function parseDate(value) {
  const valid = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? Date.parse(value) : NaN;
  requireThat(Number.isFinite(valid) && isoDate(valid) === value, 'RESEARCH_TIME_WINDOW', 'Use valid YYYY-MM-DD calendar dates.');
  return valid;
}

/** Resolve owner-relative weeks once. The demo calendar is a weekly seed in Asia/Shanghai. */
export function normalizeResearchTimeWindow(value, { now = Date.now() } = {}) {
  if (value === undefined) return undefined;
  requireThat(value && typeof value === 'object' && !Array.isArray(value), 'RESEARCH_TIME_WINDOW', 'Provide a date range or choose this week or next week.');
  let start, end;
  if (Object.hasOwn(value, 'relativeWeek')) {
    requireThat(Object.keys(value).length === 1 && ['this_week', 'next_week'].includes(value.relativeWeek),
      'RESEARCH_TIME_WINDOW', 'Choose exactly this_week or next_week for a relative window.');
    const parts = Object.fromEntries(localDate.formatToParts(now).map(({ type, value }) => [type, value]));
    const today = parseDate(`${parts.year}-${parts.month}-${parts.day}`);
    const daysSinceMonday = (new Date(today).getUTCDay() + 6) % 7;
    start = today + ((value.relativeWeek === 'next_week' ? 7 : 0) - daysSinceMonday) * dayMs;
    end = start + 6 * dayMs;
  } else {
    requireThat(Object.keys(value).every(key => ['startDate', 'endDate', 'timeZone'].includes(key))
      && (!Object.hasOwn(value, 'timeZone') || value.timeZone === timeZone), 'RESEARCH_TIME_WINDOW',
    'Use startDate and endDate in the demo calendar timezone Asia/Shanghai.');
    start = parseDate(value.startDate);
    end = parseDate(value.endDate);
  }
  requireThat(end >= start && end - start < 31 * dayMs, 'RESEARCH_TIME_WINDOW', 'Choose a date window of 1–31 days.');
  return { startDate: isoDate(start), endDate: isoDate(end), timeZone };
}

export function scopedResearchAvailability(calendar, timeWindow) {
  const offered = calendar.filter(row => row.status === 'Free').map(({ day, time, status }) => ({ day, time, status }));
  if (!timeWindow) return offered;
  const slots = [];
  const end = parseDate(timeWindow.endDate);
  for (let date = parseDate(timeWindow.startDate); date <= end; date += dayMs) {
    const day = weekdays[new Date(date).getUTCDay()];
    for (const row of offered) if (row.day === day) slots.push({ ...row, date: isoDate(date) });
  }
  return slots;
}

export function researchScheduleStart(instant) {
  const minute = Math.ceil(Date.parse(instant) / 60_000) * 60_000;
  const [hour, minutes] = localTime.format(minute).split(':').map(Number);
  return { date: localDate.format(minute), minutes: hour * 60 + minutes };
}
