function minutesFromClock(clock) {
  const parts = /^(\d{2}):(\d{2})$/.exec(clock.trim());
  if (!parts) return NaN;
  const hour = Number(parts[1]);
  const minute = Number(parts[2]);
  if (minute >= 60 || hour > 24 || (hour === 24 && minute !== 0)) return NaN;
  return hour * 60 + minute;
}

function offeredBounds(entry) {
  if (entry.status !== 'Free' || typeof entry.time !== 'string') return null;
  const parts = entry.time.split(/[–—-]/);
  if (parts.length !== 2) return null;
  const [start, end] = parts.map(minutesFromClock);
  return end > start ? [start, end] : null;
}

function formatClock(minutes) {
  return [Math.floor(minutes / 60), minutes % 60].map(part => String(part).padStart(2, '0')).join(':');
}

function isOfferedDate(date, window, earliest) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)
    || date < window.startDate || date > window.endDate || (earliest && date < earliest.date)) return false;
  const instant = Date.parse(date);
  return Number.isFinite(instant) && new Date(instant).toISOString().startsWith(`${date}T`);
}

function run({ slots, durationMinutes, timeWindow, earliest }) {
  if (!Number.isInteger(durationMinutes) || durationMinutes < 1 || durationMinutes > 1440) return { meeting: null, candidates: [] };
  const ownOffers = slots.Bob.map(entry => ({ entry, bounds: offeredBounds(entry) })).filter(offer => offer.bounds);
  const candidates = [];
  const seen = new Set();
  for (const peer of slots.Alice) {
    const peerBounds = offeredBounds(peer);
    if (!peerBounds) continue;
    if (timeWindow && !isOfferedDate(peer.date, timeWindow, earliest)) continue;
    const lowerBound = earliest && peer.date === earliest.date ? earliest.minutes : 0;

    for (const { entry, bounds } of ownOffers) {
      if (entry.day !== peer.day || (timeWindow && entry.date !== peer.date)) continue;
      const earliestStart = Math.max(lowerBound, bounds[0], peerBounds[0]);
      const latestStart = Math.min(bounds[1], peerBounds[1]) - durationMinutes;
      if (latestStart < earliestStart) continue;
      for (const start of [earliestStart, latestStart]) {
        const time = `${formatClock(start)}–${formatClock(start + durationMinutes)}`;
        const key = `${peer.date ?? peer.day}/${time}`;
        if (seen.has(key)) continue;
        seen.add(key);
        candidates.push({ day: peer.day, ...(timeWindow ? { date: peer.date } : {}), time });
      }
    }
  }
  return { meeting: candidates[0] ?? null, candidates };
}
