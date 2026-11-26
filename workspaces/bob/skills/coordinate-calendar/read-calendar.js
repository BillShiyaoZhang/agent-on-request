function run({ calendar }) {
  if (!Array.isArray(calendar)) return { entries: [] };
  const rows = calendar.filter(entry => entry && typeof entry.day === 'string'
    && typeof entry.time === 'string' && typeof entry.status === 'string');
  return { entries: rows.map(({ day, time, status }) => ({ day, time, status })) };
}
