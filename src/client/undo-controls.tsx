import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Undo2, X } from "lucide-react";
import { syncNow } from "./api";
import { getUndoState, isAppUndoShortcut, subscribeUndo, undoLastAction } from "./action-history";

export function UndoControls() {
  const state = useSyncExternalStore(subscribeUndo, getUndoState);
  const [visible, setVisible] = useState(false);
  const busy = useRef(false);
  async function undo() {
    if (busy.current) return;
    busy.current = true;
    try {
      if (await undoLastAction()) void syncNow().catch(() => undefined);
    } finally { busy.current = false; }
  }
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isAppUndoShortcut(event)) return;
      event.preventDefault();
      if (!event.repeat) void undo();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
  useEffect(() => {
    setVisible(Boolean(state.message));
    const timer = window.setTimeout(() => setVisible(false), state.error ? 10000 : 6000);
    return () => window.clearTimeout(timer);
  }, [state.revision]);
  if (!visible) return null;
  return <div className={`undo-notice${state.error ? " is-error" : ""}`} role="status" aria-live="polite">
    <span>{state.message}</span>
    {state.count > 0 && !state.error && <button type="button" title="撤销上一步（Ctrl+Z）" onMouseDown={event => event.preventDefault()} onClick={() => void undo()}><Undo2 size={16} />撤销</button>}
    <button type="button" className="undo-notice-close" aria-label="关闭撤销提示" onMouseDown={event => event.preventDefault()} onClick={() => setVisible(false)}><X size={16} /></button>
  </div>;
}
