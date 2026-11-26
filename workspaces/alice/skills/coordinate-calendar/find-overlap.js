function clockMinutes(value) {
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  if (!match) return NaN;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  return minutes < 60 && (hours < 24 || hours === 24 && minutes === 0) ? hours * 60 + minutes : NaN;
}

function freeInterval(slot) {
  if (slot.status !== 'Free' || typeof slot.time !== 'string') return null;
  const pieces = slot.time.split(/[–—-]/);
  if (pieces.length !== 2) return null;
  const [start, end] = pieces.map(value => clockMinutes(value.trim()));
  return start < end ? { start, end } : null;
}

function displayTime(value) {
  const hours = String(Math.floor(value / 60)).padStart(2, '0');
  const minutes = String(value % 60).padStart(2, '0');
  return `${hours}:${minutes}`;
}

function isCalendarDate(date) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const midnight = new Date(`${date}T00:00:00Z`);
  return Number.isFinite(midnight.valueOf()) && midnight.toISOString().slice(0, 10) === date;
}

function run({ slots, durationMinutes, timeWindow, earliest }) {
  if (!Number.isInteger(durationMinutes) || durationMinutes < 1 || durationMinutes > 1440) return { meeting: null, candidates: [] };
  const options = new Map();
  for (const own of slots.Alice) {
    const ownInterval = freeInterval(own);
    if (!ownInterval) continue;
    if (timeWindow && (!isCalendarDate(own.date)
      || own.date < timeWindow.startDate || own.date > timeWindow.endDate || (earliest && own.date < earliest.date))) continue;

    for (const peer of slots.Bob) {
      if (own.day !== peer.day || (timeWindow && own.date !== peer.date)) continue;
      const peerInterval = freeInterval(peer);
      if (!peerInterval) continue;
      const boundary = earliest && own.date === earliest.date ? earliest.minutes : 0;
      const first = Math.max(ownInterval.start, peerInterval.start, boundary);
      const last = Math.min(ownInterval.end, peerInterval.end) - durationMinutes;
      if (last < first) continue;
      for (const start of [first, last]) {
        const time = `${displayTime(start)}–${displayTime(start + durationMinutes)}`;
        const candidate = { day: own.day, ...(timeWindow ? { date: own.date } : {}), time };
        options.set(`${own.date ?? own.day}/${time}`, candidate);
      }
    }
  }
  const candidates = [...options.values()];
  return { meeting: candidates[0] ?? null, candidates };
}
