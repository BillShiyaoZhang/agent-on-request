function run({ reportIds, recordTypes, mappings, programIds }) {
  if (!reportIds.Bob.length || !reportIds.Alice.length) return { ready: true, reportId: null, candidates: [] };
  const ownType = recordTypes.Bob;
  const peerType = recordTypes.Alice;
  if (typeof ownType !== 'string' || !ownType || typeof peerType !== 'string' || !peerType) {
    return { ready: false, reportId: null, candidates: [] };
  }
  const approvedRelations = new Set(['exact', 'close', 'conditional']);
  const matching = mappings.some(mapping => approvedRelations.has(mapping.relation)
    && ((mapping.source === ownType && mapping.target === peerType)
      || (mapping.target === ownType && mapping.source === peerType)));
  if (!matching) return { ready: false, reportId: null, candidates: [] };

  const ownIds = new Set(reportIds.Bob);
  const peerIds = new Set(reportIds.Alice);
  const candidates = [];
  for (const reportId of programIds) {
    if (ownIds.has(reportId) && peerIds.has(reportId)) candidates.push({ reportId });
  }
  return { ready: true, reportId: candidates[0]?.reportId ?? null, candidates };
}
