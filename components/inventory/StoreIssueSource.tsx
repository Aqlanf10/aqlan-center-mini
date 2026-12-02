"use client";

import { useEffect, useState } from "react";

/** Only a lot with positive physical stock in a second store requires a source
 * choice. Returning to a form never leaves a previous item's location selected. */
export function StoreIssueSource({
  itemId,
  value,
  onSelect,
}: {
  itemId: number;
  value: string;
  onSelect: (id: string) => void;
}) {
  const [stores, setStores] = useState<{ id: string; label: string }[]>([]);
  useEffect(() => {
    let live = true;
    fetch(`/api/inventory/${itemId}/stock`, { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) return [];
        const data = (await response.json()) as {
          locations: { id: string; label: string }[];
          balances: { location_id: string; qty: string }[];
        };
        return data.locations.filter((row) =>
          data.balances.some((b) => b.location_id === row.id && Number(b.qty) > 0),
        );
      })
      .then((rows) => {
        if (live) setStores(rows);
      })
      .catch(() => {
        if (live) setStores([]);
      });
    return () => {
      live = false;
    };
  }, [itemId]);
  if (stores.length < 2) return null;
  return (
    <label>
      مخزن الصرف{" "}
      <select required value={value} onChange={(e) => onSelect(e.target.value)}>
        <option value="">اختر المخزن الذي تصرف منه</option>
        {stores.map((row) => (
          <option key={row.id} value={row.id}>
            {row.label}
          </option>
        ))}
      </select>
    </label>
  );
}
