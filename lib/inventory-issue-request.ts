import { useRef } from "react";

/** Keep the id across a transport failure. A confirmed operation and a newly
 * edited form each get their own id. Only the in-memory form owns its fields. */
export function useInventoryIssueRequest() {
  const pending = useRef<{ snapshot: string; id: string } | null>(null);
  return {
    forInput(value: unknown) {
      const snapshot = JSON.stringify(value);
      if (pending.current?.snapshot !== snapshot) pending.current = { snapshot, id: crypto.randomUUID() };
      return pending.current.id;
    },
    complete() {
      pending.current = null;
    },
  };
}
