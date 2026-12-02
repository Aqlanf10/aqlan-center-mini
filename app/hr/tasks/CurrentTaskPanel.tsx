"use client";

import { useSession } from "@/components/SessionProvider";
import { HrTasksPanel } from "@/components/hr/TasksPanel";

export function CurrentTaskPanel() {
  const session = useSession();
  return <HrTasksPanel session={session} />;
}
