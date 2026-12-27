import type { RosterParticipant } from "./bulk-orders";

/** One preview and one stub identity per included participant, in roster order. */
export function projectRoster(participants: Pick<RosterParticipant, "rowId" | "name" | "seat" | "extra" | "quantity" | "included">[], setId: string) {
  return participants.flatMap((p, index) => p.included ? [{
    rowNumber: index + 1,
    rowId: p.rowId,
    id: `${setId}-${p.rowId}`,
    name: p.name.trim(),
    seat: p.seat?.trim() || undefined,
    extra: p.extra,
    quantity: p.quantity,
  }] : []);
}

/** Batch checks index the included stubs, while the editor numbers all rows. */
export function batchRowLabel(guests: ReturnType<typeof projectRoster>, finding: { rowIndex: number }): string {
  const guest = guests[finding.rowIndex];
  const row = `Row ${guest.rowNumber}`;
  return guest.name ? `${row} (${guest.name})` : row;
}

/** Keep the selected row if it survives; otherwise use the nearest available position. */
export function previewIndex(rows: { rowId: string }[], selectedRowId: string | null, previousIndex: number): number {
  if (!rows.length) return -1;
  const selected = rows.findIndex((row) => row.rowId === selectedRowId);
  return selected >= 0 ? selected : Math.max(0, Math.min(previousIndex, rows.length - 1));
}

/** Validate the normalized rows sent to /api/organizer/events. */
export function claimGuestError(guests: ReturnType<typeof projectRoster>): string | null {
  if (guests.length > 500) return "Include up to 500 guests for individual links.";
  for (const guest of guests) {
    const row = guest.rowNumber;
    if (!guest.name || guest.name.length > 120) return `Check row ${row}. Enter a guest name of 1 to 120 characters.`;
    if (guest.seat && guest.seat.length > 60) return `Check row ${row}. Use up to 60 characters for the seat.`;
  }
  return null;
}
