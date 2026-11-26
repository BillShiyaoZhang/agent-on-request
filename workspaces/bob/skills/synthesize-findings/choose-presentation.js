function run({ reportIds, recordTypes, mappings, programIds }) {
  const ownType = recordTypes.Bob;
  const peerType = recordTypes.Alice;
  if (typeof ownType !== 'string' || !ownType || typeof peerType !== 'string' || !peerType) {
    return { ready: false, reportId: null };
  }
  const approvedRelations = new Set(['exact', 'close', 'conditional']);
  const matching = mappings.some(mapping => approvedRelations.has(mapping.relation)
    && ((mapping.source === ownType && mapping.target === peerType)
      || (mapping.target === ownType && mapping.source === peerType)));
  if (!matching) return { ready: false, reportId: null };

  const ownIds = new Set(reportIds.Bob);
  const peerIds = new Set(reportIds.Alice);
  for (const id of programIds) if (ownIds.has(id) && peerIds.has(id)) return { ready: true, reportId: id };
  return { ready: true, reportId: null };
}
