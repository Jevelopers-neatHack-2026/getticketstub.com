/** Owns the currently pending clipboard read for batch intake. */
export function createBatchPasteOwnership() {
  let currentRequest = 0;

  return {
    begin(): number {
      currentRequest += 1;
      return currentRequest;
    },
    invalidate(): void {
      currentRequest += 1;
    },
    isActive(requestId: number): boolean {
      return requestId === currentRequest;
    },
  };
}
