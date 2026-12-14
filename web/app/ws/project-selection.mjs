// A response belongs to a single selection, not just to a project ID:
// leaving and reopening the same project starts a new selection.
export function createProjectSelection() {
  let pending = null;
  let active = null;
  let latestRead = null;

  function expectProject(snapshot, id) {
    if (snapshot?.project?.id !== id) throw new Error("Сервер вернул данные другого проекта.");
    return snapshot;
  }

  return {
    async open(id, load, apply) {
      const selection = {id};
      pending = selection;
      let snapshot;
      try {
        snapshot = await load(id);
        if (pending !== selection) return false;
        expectProject(snapshot, id);
      } catch (error) {
        if (pending !== selection) return false;
        pending = null;
        throw error;
      }
      pending = null;
      active = selection;
      latestRead = null;
      apply(snapshot);
      return true;
    },
    clear() {
      pending = null;
      active = null;
      latestRead = null;
    },
    async update(id, load, apply, {mutation = false} = {}) {
      const selection = active;
      if (!selection || selection.id !== id) return false;
      const read = {};
      if (!mutation) latestRead = read;
      const current = () => active === selection && (mutation || latestRead === read);
      try {
        const snapshot = await load(id);
        if (!current()) return false;
        expectProject(snapshot, id);
        // Any in-flight read may have fetched an older snapshot; the mutation
        // response is authoritative for the action that just completed.
        if (mutation) latestRead = null;
        apply(snapshot);
        return true;
      } catch (error) {
        if (!current()) return false;
        throw error;
      }
    },
  };
}
