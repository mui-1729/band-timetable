export function dropSlot(centers, y, sourceIndex = null) {
  const next = centers.findIndex((center) => y < center);
  const slot = next < 0 ? centers.length : next;
  const index = slot - Number(sourceIndex !== null && sourceIndex < slot);
  if (index === sourceIndex) return null;
  const side = centers.length === 0 ? "empty" : next < 0 ? "after" : "before";
  return { index, anchorIndex: next < 0 ? centers.length - 1 : next, side };
}

export function edgeScroll(y, height) {
  const edge = Math.min(72, height / 4);
  if (!edge) return 0;
  const proximity = y < edge ? (y - edge) / edge : Math.max(0, (y - height + edge) / edge);
  return Math.round(18 * Math.max(-1, Math.min(1, proximity)));
}
