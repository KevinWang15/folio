type Size = { width: number; height: number }
type Bounds = { left: number; right: number; top: number; bottom: number }
export type MenuPlacement = 'bottom-start' | 'bottom-end' | 'right-start'

const padding = 8
const gap = 6

export function menuPosition(
  viewport: Size,
  menu: Size,
  anchor: { x: number; y: number } | { bounds: Bounds; placement: MenuPlacement },
) {
  const right = viewport.width - padding
  const bottom = viewport.height - padding
  const fit = (value: number, limit: number) => Math.max(padding, Math.min(value, limit))
  const maxHeight = Math.max(0, bottom - padding)
  let left, below, above
  if ('bounds' in anchor) {
    const { bounds, placement } = anchor
    // A side menu can use the full viewport height, even for the last row.
    if (placement === 'right-start' && bounds.right + gap + menu.width <= right) {
      return { left: bounds.right + gap, top: fit(bounds.top, bottom - menu.height), maxHeight }
    }
    left = placement === 'bottom-start' ? bounds.left : bounds.right - menu.width
    below = bounds.bottom + gap
    above = bounds.top - gap
  } else {
    left = anchor.x
    below = above = anchor.y
  }

  const roomBelow = bottom - below
  const roomAbove = above - padding
  const height = Math.min(maxHeight, Math.max(140, roomBelow, roomAbove))
  const visible = Math.min(menu.height, height)
  const top = visible > roomBelow && roomAbove > roomBelow ? above - visible : below
  return { left: fit(left, right - menu.width), top: fit(top, bottom - visible), maxHeight: height }
}
