// Validate the full entry before normalising the decimal separator.
export function readNumberEntry(raw, {positive = false, integer = false} = {}) {
  const text = String(raw ?? "").trim();
  if (!text) return {ok: true, value: null};
  const pattern = integer ? /^[0-9]+$/ : /^(?:[0-9]+(?:[.,][0-9]+)?|[.,][0-9]+)$/;
  if (!pattern.test(text)) return {ok: false};
  const value = Number(text.replace(",", "."));
  if (!Number.isFinite(value) || (integer && !Number.isSafeInteger(value)) || (positive && value <= 0))
    return {ok: false};
  return {ok: true, value};
}
