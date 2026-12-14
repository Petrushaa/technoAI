import {useEffect, useRef, useState} from "react";
import {createDraftSubmission} from "./draft-submission.mjs";

export function useDraftInput(saved, onDirty) {
  const ref = useRef(null);
  if (!ref.current) ref.current = createDraftSubmission(saved);
  const control = ref.current;
  const [value, setValue] = useState(saved);
  const [saving, setSaving] = useState(false);
  const syncState = () => {
    setValue(control.value());
    setSaving(control.saving());
    onDirty(control.dirty());
  };
  useEffect(() => {
    control.sync(saved);
    setValue(control.value());
  }, [control, saved]);
  useEffect(() => () => onDirty(false), [onDirty]);
  return {
    value, saving, current: control.value, committed: control.committed,
    dirty: control.dirty(),
    edit(next) { control.edit(next); syncState(); },
    submit(send) {
      const ticket = control.start();
      if (!ticket) return;
      syncState();
      const finish = () => { control.finish(ticket); syncState(); };
      const commit = value => { control.commit(ticket, value); syncState(); };
      try {
        Promise.resolve(send(commit)).then(finish, finish);
      } catch (error) {
        finish();
        throw error;
      }
    },
  };
}
