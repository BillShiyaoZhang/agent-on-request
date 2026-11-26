function hasContent(fields) {
  return Object.values(fields ?? {}).some(value => typeof value === 'string' && value.trim().length > 0);
}

function run({ fields, verifiedSourceIds, sharedFields }) {
  const sourced = verifiedSourceIds.length > 0 && hasContent(fields);
  return { sourced, shared: sourced && hasContent(sharedFields) };
}
