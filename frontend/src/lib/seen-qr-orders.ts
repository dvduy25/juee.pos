const memory = new Map<string, string[]>();
const keyFor = (root: string) => `juee:seen-qr:${root}`;

export function seenQrOrders(root: string) {
  let ids = memory.get(root) ?? [];
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(keyFor(root)) ?? 'null');
    if (Array.isArray(stored)) ids = ids.concat(stored.filter((id): id is string => typeof id === 'string'));
  } catch {}
  return new Set(ids);
}

export function markQrOrdersSeen(root: string, orderIds: string[]) {
  if (!orderIds.length) return;
  const seen = seenQrOrders(root);
  for (const id of orderIds) {
    seen.delete(id);
    seen.add(id);
  }
  const latest = [...seen].slice(-512);
  memory.set(root, latest);
  try { window.localStorage.setItem(keyFor(root), JSON.stringify(latest)); } catch {}
}
