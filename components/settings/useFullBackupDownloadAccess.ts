"use client";
import { useEffect, useState } from "react";
export function useFullBackupDownloadAccess(username: string | undefined): boolean {
  const [snapshot, setSnapshot] = useState<{ username: string; allowed: boolean } | null>(null);
  useEffect(() => {
    if (!username) return;
    let active = true;
    let seq = 0;
    const check = async () => {
      const request = ++seq;
      try {
        const res = await fetch("/api/backup/access", { cache: "no-store" });
        const data = await res.json();
        if (active && request === seq) setSnapshot({ username, allowed: res.ok && data.allowed === true });
      } catch { if (active && request === seq) setSnapshot({ username, allowed: false }); }
    };
    void check();
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void check(); }, 4000);
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      active = false; window.clearInterval(timer);
      window.removeEventListener("focus", check); document.removeEventListener("visibilitychange", check);
    };
  }, [username]);
  return snapshot?.username === username && snapshot?.allowed === true;
}
