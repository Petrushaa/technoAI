const same = (value, other) => String(value) === String(other);

// An accepted submission is serialized by the caller's save queue. The form
// stays dirty until the last submitted value is committed or explicitly reset.
export function createDraftSubmission(initial) {
  let committed = initial;
  let draft = initial;
  let pending = null;
  const dirty = () => pending !== null || !same(draft, committed);
  return {
    value: () => draft,
    committed: () => committed,
    dirty,
    saving: () => pending !== null,
    edit(value) { draft = value; },
    sync(value) { if (!dirty()) committed = draft = value; },
    start() {
      if (same(draft, pending ? pending.sent : committed)) return null;
      pending = {sent: draft};
      return pending;
    },
    commit(ticket, value) {
      committed = value;
      if (same(draft, ticket.sent)) draft = value;
    },
    finish(ticket) { if (pending === ticket) pending = null; },
  };
}
