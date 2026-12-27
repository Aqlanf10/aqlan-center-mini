"use client";

import { Crosshair } from "lucide-react";
import { CEPH_LANDMARKS_CATALOG, type Point2D } from "@/lib/orthocore/orthoMath";
import { CEPH_LANDMARK_GROUPS } from "./constants";

type CephLandmarksCatalogProps = {
  tool: string;
  landmarks: Record<string, Point2D>;
  suggestedKeys: ReadonlySet<string>;
  onSelectLandmark: (key: string) => void;
};

export function CephLandmarksCatalog({
  tool,
  landmarks,
  suggestedKeys,
  onSelectLandmark,
}: CephLandmarksCatalogProps) {
  const activeMeta = CEPH_LANDMARKS_CATALOG.find((item) => item.key === tool);

  return (
    <div className="max-h-[38rem] overflow-auto rounded-xl border border-slate-200 bg-slate-50/50 p-2.5 text-xs space-y-2.5">
      {activeMeta && (
        <div className="rounded-lg bg-navy-900 text-white p-2 space-y-0.5">
          <div className="font-bold flex items-center gap-1">
            <Crosshair className="w-3.5 h-3.5 text-amber-400" />
            <span>
              {activeMeta.key} — {activeMeta.ar}
            </span>
          </div>
          <p className="text-[11px] text-slate-300">{activeMeta.hintAr}</p>
        </div>
      )}
      {(Object.keys(CEPH_LANDMARK_GROUPS) as (keyof typeof CEPH_LANDMARK_GROUPS)[]).map((group) => (
        <div key={group} className="space-y-1">
          <h4 className="font-bold text-slate-700">{CEPH_LANDMARK_GROUPS[group]}</h4>
          <div className="flex flex-wrap gap-1">
            {CEPH_LANDMARKS_CATALOG.filter((item) => item.group === group).map((item) => {
              const placed = Boolean(landmarks[item.key]);
              const isSuggested = suggestedKeys.has(item.key);
              return (
                <button
                  key={item.key}
                  type="button"
                  aria-pressed={tool === item.key}
                  title={`${item.ar} — ${item.hintAr}`}
                  onClick={() => onSelectLandmark(item.key)}
                  className={`rounded-md border px-2 py-1 font-mono transition-colors ${
                    tool === item.key
                      ? "border-amber-500 bg-amber-500 text-slate-950 font-bold"
                      : isSuggested
                        ? "border-amber-300 bg-amber-50 text-amber-900 font-semibold"
                        : placed
                          ? "border-emerald-300 bg-emerald-50 text-emerald-900 font-semibold"
                          : "border-slate-200 bg-white text-slate-700 hover:bg-slate-100"
                  }`}
                >
                  {item.key === "PogS" ? "Pog'" : item.key}
                  {placed ? (isSuggested ? " ?" : " ✓") : ""}
                </button>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}
