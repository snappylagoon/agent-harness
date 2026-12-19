/** What a wheel turn adds to `scrollLeft`: a vertical turn moves the row sideways, but only while the row overflows and can still move that way; a sideways turn is native. `null` = leave it alone. */
export function sidewaysDelta(wheel: { readonly deltaX: number; readonly deltaY: number }, box: { readonly scrollLeft: number; readonly clientWidth: number; readonly scrollWidth: number }): number | null {
  const range = box.scrollWidth - box.clientWidth;
  if (range <= 1 || Math.abs(wheel.deltaY) <= Math.abs(wheel.deltaX) || wheel.deltaY === 0) {
    return null;
  }
  const canMove = wheel.deltaY > 0 ? box.scrollLeft < range - 1 : box.scrollLeft > 1;
  return canMove ? wheel.deltaY : null;
}
