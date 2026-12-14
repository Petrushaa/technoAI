// Keep a legacy operation without a known type editable alongside its route,
// but do not save a new operation until the user picks a supported type.
export function routeKindChanges(saved, draft, kinds) {
  const prior = new Map(saved.map(op => [op.id, op.kind || null]));
  const valid = new Set(kinds.map(kind => kind.key));
  const needsKind = [];
  const resetsData = [];
  for (const op of draft) {
    const kind = op.kind || null;
    if (!valid.has(kind) && (!prior.has(op.id) || kind !== null || prior.get(op.id) !== null))
      needsKind.push(op.id);
    if (prior.has(op.id) && prior.get(op.id) !== kind)
      resetsData.push(op.id);
  }
  return {needsKind, resetsData};
}
