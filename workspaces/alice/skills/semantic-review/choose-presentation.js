function run({ reportIds, recordTypes, mappings, programIds }) {
  const { Alice: local, Bob: peer } = recordTypes;
  const comparable = typeof local === 'string' && local.length > 0 && typeof peer === 'string' && peer.length > 0
    && mappings.some(({ source, target, relation }) => ['exact', 'close', 'conditional'].includes(relation)
      && ((source === local && target === peer) || (source === peer && target === local)));
  if (!comparable) return { ready: false, reportId: null };

  const localIds = new Set(reportIds.Alice);
  const peerIds = new Set(reportIds.Bob);
  const reportId = programIds.find(id => localIds.has(id) && peerIds.has(id)) ?? null;
  return { ready: true, reportId };
}
