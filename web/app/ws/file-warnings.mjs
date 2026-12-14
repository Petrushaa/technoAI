// PDF geometry messages include the exact filename and page. Do not match
// a similarly named drawing, or treat a status for another file as its own.
export function warningsForFile(warnings, name) {
  if (!name || !Array.isArray(warnings)) return [];
  const pagePrefix = name + ", лист ";
  return warnings.filter(w => typeof w === "string" && (
    w.startsWith(name + ": ") ||
    (w.startsWith(pagePrefix) && /^[1-9]\d*:\s/.test(w.slice(pagePrefix.length)))
  ));
}
