import type { Category, Group, MenuItem } from "./menu";

/**
 * Dishes to offer with what's already in the basket: the restaurant's picks and what guests often order
 * together (worked out on the server), skipping anything already chosen, sold out or out of hours.
 */
export function suggest(pairings: Record<string, string[]> | undefined, chosen: string[], categories: Category[], limit = 3): MenuItem[] {
  if (!pairings || chosen.length === 0) return [];
  const byId = new Map(categories.flatMap((c) => c.items).map((i) => [i.id, i]));
  const seen = new Set(chosen);
  const out: MenuItem[] = [];
  for (const id of [...chosen].reverse()) {
    for (const p of pairings[id] ?? []) {
      const it = byId.get(p);
      if (!it || seen.has(p) || !it.isAvailable || !it.isActive) continue;
      seen.add(p);
      out.push(it);
      if (out.length >= limit) return out;
    }
  }
  return out;
}

/** Whether a dish needs choices (a size or add-ons) before it can be added. */
export const needsChoice = (it: MenuItem, groups: Group[]) => it.variants.length > 0 || it.groupIds.some((g) => (groups.find((x) => x.id === g)?.options.length ?? 0) > 0);
