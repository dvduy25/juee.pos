export function localAdminApi(value = 'http://127.0.0.1:5001') {
  const origin = URL.canParse(value) ? new URL(value) : null;
  if (!origin || origin.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(origin.hostname) || !origin.port || origin.origin !== value) {
    throw new Error('API_ORIGIN phải là địa chỉ HTTP của API quản trị trên localhost, kèm số cổng.');
  }
  origin.hostname = '127.0.0.1';
  return origin;
}
