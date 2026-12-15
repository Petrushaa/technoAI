export function reviewTarget(field, fields, stage) {
  if (typeof field !== "string" || !field) return null;
  return fields.find(f => f.id === field && !(stage === 2 && f.op)) || null;
}

export function focusReviewField(row) {
  if (!row) return false;
  const block = row.closest?.("details.stage-data-block");
  if (block && !block.open) block.open = true;
  const control = row.querySelector(
    'input:not(:disabled):not([readonly]), select:not(:disabled), textarea:not(:disabled):not([readonly])'
  ) || row.querySelector("[data-review-control]:not(:disabled)") || row;
  control.focus({preventScroll: true});
  row.scrollIntoView({block: "center", behavior: "auto"});
  return true;
}
