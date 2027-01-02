/**
 * Where a dragged queue track lands. The screen below the header splits at its midpoint: the left half is
 * deck A and the right half is deck B, so the target is as large as the screen allows and a release needs
 * no aim. The strip over the header cancels, because the header is the one control that is always visible
 * and a release there should not load a deck. A point outside the viewport cancels as well.
 */
export type DropTarget = 'A' | 'B' | null

export function resolveTarget(x: number, y: number, width: number, height: number, cancelBand: number): DropTarget {
  if (x < 0 || y < 0 || x > width || y > height) return null
  if (y < cancelBand) return null
  return x < width / 2 ? 'A' : 'B'
}

/** The header's own height, read from the page, so the cancel strip is exactly as tall as what it covers. */
export function headerHeight(): number {
  const header = document.querySelector('.topbar')
  const height = header?.getBoundingClientRect().height
  return height && height > 0 ? height : 64
}
