import type { RestackDirection } from "../shared/types.ts";

export interface RestackOrderResult {
  /** Target ids present in `currentOrder`, in their current z-order. Empty when none exist. */
  restackedIds: string[];
  /** The full z-order after the move. */
  orderedIds: string[];
  /** False when the move leaves the order as it was (already at the front, and so on). */
  changed: boolean;
}

/**
 * Computes the z-order after moving `targetIds` in `direction`. Linear in the
 * scene size. `front`/`back` keep the targets' relative order;
 * `forward`/`backward` swap each target one step past its non-target
 * neighbour, so adjacent targets move together.
 */
export function computeRestackOrder(
  currentOrder: readonly string[],
  targetIds: readonly string[],
  direction: RestackDirection,
): RestackOrderResult {
  const targetSet = new Set(targetIds);
  const restackedIds = currentOrder.filter((id) => targetSet.has(id));
  if (restackedIds.length === 0) {
    return { restackedIds, orderedIds: [...currentOrder], changed: false };
  }

  let next: string[];
  if (direction === "front" || direction === "back") {
    const rest = currentOrder.filter((id) => !targetSet.has(id));
    next = direction === "front" ? [...rest, ...restackedIds] : [...restackedIds, ...rest];
  } else if (direction === "forward") {
    next = [...currentOrder];
    for (let i = next.length - 2; i >= 0; i--) {
      if (targetSet.has(next[i]) && !targetSet.has(next[i + 1])) {
        [next[i], next[i + 1]] = [next[i + 1], next[i]];
      }
    }
  } else {
    next = [...currentOrder];
    for (let i = 1; i < next.length; i++) {
      if (targetSet.has(next[i]) && !targetSet.has(next[i - 1])) {
        [next[i - 1], next[i]] = [next[i], next[i - 1]];
      }
    }
  }

  const changed = next.some((id, i) => id !== currentOrder[i]);
  return { restackedIds, orderedIds: next, changed };
}
