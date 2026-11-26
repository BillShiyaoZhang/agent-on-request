function run({ fields, verifiedSourceIds, sharedFields }) {
  const meaningfulText = value => typeof value === 'string' && value.trim() !== '';
  const sourced = Object.values(fields ?? {}).some(meaningfulText) && verifiedSourceIds.length > 0;
  const shared = sourced && Object.values(sharedFields ?? {}).some(meaningfulText);
  return { sourced, shared };
}
