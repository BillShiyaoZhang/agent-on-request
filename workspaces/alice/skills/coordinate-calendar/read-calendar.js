function run({ calendar }) {
  const entries = [];
  for (const record of Array.isArray(calendar) ? calendar : []) {
    if (!record) continue;
    const { day, time, status } = record;
    if ([day, time, status].every(value => typeof value === 'string')) entries.push({ day, time, status });
  }
  return { entries };
}
