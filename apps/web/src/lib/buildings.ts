/** Every server gets a building of its own, to tell them apart at a glance. */

export const BUILDINGS = [
  'shop',
  'cottage',
  'silo',
  'tower',
  'barn',
  'windmill',
  'lighthouse',
  'observatory',
] as const

export type Building = (typeof BUILDINGS)[number]

/** The first of those that are used the least. */
export function pickBuilding(taken: (Building | undefined)[]): Building {
  const uses = (building: Building) => taken.filter((other) => other === building).length
  return BUILDINGS.reduce((best, next) => (uses(next) < uses(best) ? next : best))
}
