// Use the status returned after saving, not the button label or HTTP success alone.
export function confirmationDestination(n, result) {
  if (!Number.isInteger(n) || n < 1 || n > 8 || result?.step?.n !== n ||
      result.step.state !== "confirmed") return null;
  return n === 8 ? "release" : n + 1;
}
