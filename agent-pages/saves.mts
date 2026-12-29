/** By page and field, the number of the last save that the server took. */
export type Saves = Record<string, number>;

const MOST_SAVES = 200;

/**
 * Whether a save was cut off or repeated: its page has sent one of the same number or a higher one for the field, and
 * the server took that. Its `base` cannot tell, because it lists what the page itself saved. An older page sends no number.
 */
export const isLate = (saves: Saves | undefined, field: string, { page, save }: Record<string, unknown>): boolean =>
  typeof save === 'number' && save <= (saves?.[`${page} ${field}`] ?? 0);

/** The numbers with the one of a save that the server takes. Only the last ones stay, because no save is late for long. */
export function withSave(saves: Saves | undefined, field: string, { page, save }: Record<string, unknown>): { saves?: Saves } {
  if (typeof page !== 'string' || page.length > 80 || typeof save !== 'number') return saves ? { saves } : {};
  const { [`${page} ${field}`]: _replaced, ...others } = saves ?? {};
  return { saves: Object.fromEntries([...Object.entries(others), [`${page} ${field}`, save]].slice(-MOST_SAVES)) };
}
