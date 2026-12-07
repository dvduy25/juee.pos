const account = document.querySelector('.site-account-name');

if (account && new URL(account.href).origin === location.origin) {
  const nameLabel = account.querySelector('bdi');
  const userLinks = document.querySelectorAll('[data-site-user]');
  const guestLinks = document.querySelectorAll('[data-site-guest]');
  let pending;

  async function refreshAccount() {
    if (pending) return;
    pending = fetch('/api/v1/auth/site-account', { credentials: 'same-origin', cache: 'no-store' });
    try {
      const response = await pending;
      if (!response.ok) return;
      const { name } = await response.json();
      const label = typeof name === 'string' ? name.trim() : '';
      nameLabel.textContent = label;
      account.title = label;
      userLinks.forEach(link => { link.hidden = !label; });
      guestLinks.forEach(link => { link.hidden = !!label; });
    } catch { /* Keep the public links available if the authentication service is offline. */ }
    finally { pending = undefined; }
  }

  void refreshAccount();
  window.addEventListener('pageshow', event => { if (event.persisted) void refreshAccount(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void refreshAccount(); });
}
