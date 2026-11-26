import { requireThat } from './errors.mjs';

const timeZone = 'Asia/Shanghai';
const dayMs = 86_400_000;
const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const localDate = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
const localTime = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const isoDate = instant => new Date(instant).toISOString().slice(0, 10);
const defaultChatWindowDays = 14;
const ownerDateExpressions = [
  /\b(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)\b(?!['’]s)/iu,
  /\b(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2}(?:st|nd|rd|th)?\b/iu,
  /\b\d{1,2}(?:st|nd|rd|th)?\s+(?:January|February|March|April|May|June|July|August|September|October|November|December)\b/iu,
  /\b(?:within|next)\s+(?:\d+|[a-z]+)\s+(?:days?|weeks?)\b|\b(?:this|next)\s+(?:weekend|month)\b/iu,
  /\d{1,2}月\d{1,2}[日号號]|(?:[周週]|星期)[一二三四五六日天]|[\d一二三四五六七八九十两兩]+\s*天内|(?:本|这|這|下)月|周末|週末/u
];

function parseDate(value) {
  const valid = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? Date.parse(value) : NaN;
  requireThat(Number.isFinite(valid) && isoDate(valid) === value, 'RESEARCH_TIME_WINDOW', 'Use valid YYYY-MM-DD calendar dates.');
  return valid;
}

function shanghaiDate(instant) {
  const parts = Object.fromEntries(localDate.formatToParts(instant).map(({ type, value }) => [type, value]));
  return parseDate(`${parts.year}-${parts.month}-${parts.day}`);
}

/** Resolve owner-relative weeks once. The demo calendar is a weekly seed in Asia/Shanghai. */
export function normalizeResearchTimeWindow(value, { now = Date.now() } = {}) {
  if (value === undefined) return undefined;
  requireThat(value && typeof value === 'object' && !Array.isArray(value), 'RESEARCH_TIME_WINDOW', 'Provide a date range or choose this week or next week.');
  let start, end;
  if (Object.hasOwn(value, 'relativeWeek')) {
    requireThat(Object.keys(value).length === 1 && ['this_week', 'next_week'].includes(value.relativeWeek),
      'RESEARCH_TIME_WINDOW', 'Choose exactly this_week or next_week for a relative window.');
    const today = shanghaiDate(now);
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

/** Prefer calendar constraints from the authenticated owner turn over a tool proposal. */
export function resolveChatScheduleWindow(ownerText, proposedWindow, { now = Date.now() } = {}) {
  const text = ownerText.normalize('NFKC');
  const days = [...text.matchAll(/\b\d{4}-\d{2}-\d{2}\b/g)];
  if (days.length === 2) {
    const conjunction = text.slice(days[0].index + days[0][0].length, days[1].index).trim();
    const betweenDates = /^and$/iu.test(conjunction) && /\bbetween\s*$/iu.test(text.slice(0, days[0].index));
    if (betweenDates || /^(?:to|through|until|至|到|—|–|~|-)$/iu.test(conjunction)) {
      return normalizeResearchTimeWindow({ startDate: days[0][0], endDate: days[1][0] });
    }
  }
  const openBoundary = /(?:\b(?:before|after|by|since|until|from)\s+\d{4}-\d{2}-\d{2}|\d{4}-\d{2}-\d{2}\s*(?:之前|之后|以前|以後|以后|起))/iu.test(text);
  if (days.length === 1 && !openBoundary) {
    return normalizeResearchTimeWindow({ startDate: days[0][0], endDate: days[0][0] });
  }

  const thisWeek = /\bthis week\b(?!['’]s)|(?:本|这|這)[周週](?!末)|(?:本|这|這)星期/iu.test(text);
  const nextWeek = /\bnext week\b(?!['’]s)|下[周週](?!末)|下星期/iu.test(text);
  const moreSpecificDate = ownerDateExpressions.some(expression => expression.test(text));
  if (thisWeek && /\b(?:not|except|avoid) this week\b|(?:本[周週]|[这這][周週])\s*不行|(?:不要(?:安排(?:在)?)?|不在|避开|別在|别在)\s*(?:本[周週]|[这這][周週])/iu.test(text)) {
    const next = normalizeResearchTimeWindow({ relativeWeek: 'next_week' }, { now });
    return nextWeek ? next : { ...next, endDate: isoDate(parseDate(next.startDate) + (defaultChatWindowDays - 1) * dayMs) };
  }
  if (thisWeek && nextWeek) {
    const current = normalizeResearchTimeWindow({ relativeWeek: 'this_week' }, { now });
    const next = normalizeResearchTimeWindow({ relativeWeek: 'next_week' }, { now });
    return { ...current, endDate: next.endDate };
  }
  if (thisWeek || nextWeek) {
    const week = normalizeResearchTimeWindow({ relativeWeek: thisWeek ? 'this_week' : 'next_week' }, { now });
    if (!moreSpecificDate) return week;
    requireThat(proposedWindow?.startDate && proposedWindow?.endDate, 'RESEARCH_TIME_WINDOW',
      'Use specific startDate and endDate for the day or range within the requested week, or ask the owner to clarify.', 422);
    const proposed = normalizeResearchTimeWindow(proposedWindow, { now });
    requireThat(proposed.startDate >= week.startDate && proposed.endDate <= week.endDate, 'RESEARCH_TIME_WINDOW',
      'Keep the proposed date range within the week specified by your owner.', 422);
    return proposed;
  }

  const today = shanghaiDate(now);
  const sameDay = /\btoday\b(?!['’]s)|今天|今日/iu.test(text);
  const nextDay = /\btomorrow\b(?!['’]s)|明天|明日/iu.test(text);
  if (sameDay || nextDay) {
    return { startDate: isoDate(today + (sameDay ? 0 : dayMs)), endDate: isoDate(today + (nextDay ? dayMs : 0)), timeZone };
  }
  if (days.length > 0 || moreSpecificDate) {
    requireThat(proposedWindow?.startDate && proposedWindow?.endDate, 'RESEARCH_TIME_WINDOW',
      'Use specific startDate and endDate for the date or range mentioned by your owner, or ask the owner to clarify.', 422);
    return normalizeResearchTimeWindow(proposedWindow, { now });
  }

  return { startDate: isoDate(today), endDate: isoDate(today + (defaultChatWindowDays - 1) * dayMs), timeZone };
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

export function researchIntervalMinutes(value) {
  const match = /^([01]\d|2[0-3]):([0-5]\d)\s*[–—-]\s*([01]\d|2[0-4]):([0-5]\d)$/.exec(value);
  if (!match || match[3] === '24' && match[4] !== '00') return null;
  const start = Number(match[1]) * 60 + Number(match[2]);
  const end = Number(match[3]) * 60 + Number(match[4]);
  return start < end ? { start, end } : null;
}

export function sharedResearchIntervals({ slots, durationMinutes, timeWindow, earliest }) {
  const shared = [];
  for (const local of slots.Alice) {
    const { day, date } = local;
    const interval = local.status === 'Free' && researchIntervalMinutes(local.time);
    if (!interval || !weekdays.includes(day)) continue;
    if (timeWindow && (!date || date < timeWindow.startDate || date > timeWindow.endDate || date < earliest.date)) continue;
    for (const peer of slots.Bob) {
      if (peer.status !== 'Free' || peer.day !== day || timeWindow && peer.date !== date) continue;
      const peerInterval = researchIntervalMinutes(peer.time);
      if (!peerInterval) continue;
      const start = Math.max(interval.start, peerInterval.start, timeWindow && date === earliest.date ? earliest.minutes : 0);
      const end = Math.min(interval.end, peerInterval.end);
      if (end - start >= durationMinutes) shared.push({ day, ...(timeWindow ? { date } : {}), start, end });
    }
  }
  return shared;
}
