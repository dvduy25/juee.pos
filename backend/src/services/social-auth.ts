export function socialDestination(value: string, origin: string) {
  if (value.length <= 1500 && /^\/dashboard(?:[/?#]|$)/.test(value)) {
    const { origin: targetOrigin, pathname, search, hash } = new URL(value, origin);
    if (targetOrigin === origin && /^\/dashboard(?:\/|$)/.test(pathname)) return pathname + search + hash;
  }
  return '/dashboard';
}
