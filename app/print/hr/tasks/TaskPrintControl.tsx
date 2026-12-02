"use client";

import { useEffect, useRef } from "react";

export function TaskPrintControl({ printNow }: { printNow: boolean }) {
  const printed = useRef(false);
  useEffect(() => {
    if (!printNow || printed.current) return;
    printed.current = true;
    const url = new URL(window.location.href);
    url.searchParams.delete("print");
    window.history.replaceState(window.history.state, "", url);
    window.print();
  }, [printNow]);
  function printCurrentTasks() {
    // A fresh document rechecks this account and its assigned rows before opening print.
    const url = new URL(window.location.href);
    url.searchParams.set("print", "1");
    window.location.assign(url);
  }
  return <div className="mt-4 text-center print:hidden">
    <button type="button" onClick={printCurrentTasks} className="rounded-lg bg-navy-800 px-4 py-2 text-sm font-bold text-white">اطبع</button>
  </div>;
}
