function run({ reportIds, recordTypes, mappings, programIds }) {
  if (!reportIds.Alice.length || !reportIds.Bob.length) return { ready: true, reportId: null, candidates: [] };
  const { Alice: local, Bob: peer } = recordTypes;
  const comparable = typeof local === 'string' && local.length > 0 && typeof peer === 'string' && peer.length > 0
    && mappings.some(({ source, target, relation }) => ['exact', 'close', 'conditional'].includes(relation)
      && ((source === local && target === peer) || (source === peer && target === local)));
  if (!comparable) return { ready: false, reportId: null, candidates: [] };

  const localIds = new Set(reportIds.Alice);
  const peerIds = new Set(reportIds.Bob);
  const candidates = programIds.filter(id => localIds.has(id) && peerIds.has(id)).map(reportId => ({ reportId }));
  return { ready: true, reportId: candidates[0]?.reportId ?? null, candidates };
}
