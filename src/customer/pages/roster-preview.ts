import type { RosterParticipant } from "./bulk-orders";

/** One preview and one stub identity per included participant, in roster order. */
export function projectRoster(participants: Pick<RosterParticipant, "rowId" | "name" | "seat" | "extra" | "quantity" | "included">[], setId: string) {
  return participants.filter((p) => p.included).map((p) => ({
    rowId: p.rowId,
    id: `${setId}-${p.rowId}`,
    name: p.name,
    seat: p.seat?.trim() || undefined,
    extra: p.extra,
    quantity: p.quantity,
  }));
}

/** Keep the selected row if it survives; otherwise use the nearest available position. */
export function previewIndex(rows: { rowId: string }[], selectedRowId: string | null, previousIndex: number): number {
  if (!rows.length) return -1;
  const selected = rows.findIndex((row) => row.rowId === selectedRowId);
  return selected >= 0 ? selected : Math.max(0, Math.min(previousIndex, rows.length - 1));
}
