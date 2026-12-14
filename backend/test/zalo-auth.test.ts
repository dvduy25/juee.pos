import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { beginZalo, beginZaloSignup, exchangeZaloCode, readZaloFlow, readZaloSignup, zaloConfig } from '../src/services/zalo-auth';

test('Zalo Social login verifies browser state and uses the app-scoped identity from Zalo', async t => {
  const previous = process.env.JWT_SECRET;
  process.env.JWT_SECRET = randomBytes(32).toString('hex');
  t.after(() => {
    if (previous === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previous;
  });
  const primary = 'https://juee-pos-web.netlify.app';
  const secondary = 'https://juee-pos-web.onrender.com';
  const env = { WEB_ORIGIN: primary, ZALO_WEB_ORIGIN: secondary, ZALO_APP_ID: '1234', ZALO_APP_SECRET: 'test-secret' };
  assert.equal(zaloConfig(env, primary), undefined);
  assert.equal(zaloConfig({ ...env, ZALO_WEB_ORIGIN: 'https://untrusted.example' }), undefined);
  const config = zaloConfig(env)!;
  assert.equal(config.callback, secondary + '/api/v1/auth/zalo/callback');
  const request = beginZalo(config, 'register', '/dashboard/../login', true);
  const flow = readZaloFlow(request.cookie)!;
  const redirect = new URL(request.url);
  assert.equal(redirect.origin, 'https://oauth.zaloapp.com');
  assert.equal(redirect.searchParams.get('redirect_uri'), config.callback);
  assert.equal(redirect.searchParams.get('state'), flow.state);
  assert.equal(redirect.searchParams.get('code_challenge'), createHash('sha256').update(flow.verifier).digest('base64url'));
  assert.equal(flow.next, '/dashboard');
  assert.equal(readZaloFlow(request.cookie + 'altered'), undefined);
  assert.equal(readZaloSignup(request.cookie), undefined);

  let profile: unknown = { id: '9223372036854775807', name: 'Chủ cửa hàng', phone: '0901234567', error: 0 };
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    assert.equal(options.redirect, 'error');
    if (url === 'https://oauth.zaloapp.com/v4/access_token') {
      assert.equal(new Headers(options.headers).get('secret_key'), env.ZALO_APP_SECRET);
      assert.ok(options.body instanceof URLSearchParams);
      assert.equal(options.body.get('code_verifier'), flow.verifier);
      assert.equal(options.body.get('app_id'), env.ZALO_APP_ID);
      return Response.json({ access_token: 'test-zalo-token' });
    }
    assert.equal(url, 'https://graph.zalo.me/v2.0/me?fields=id,name');
    assert.equal(new Headers(options.headers).get('access_token'), 'test-zalo-token');
    return Response.json(profile);
  });
  const account = await exchangeZaloCode(config, flow, 'test-code');
  assert.deepEqual(account, { subject: '1234:9223372036854775807', name: 'Chủ cửa hàng' });
  const signup = { ...account, origin: flow.origin, next: flow.next };
  assert.deepEqual(readZaloSignup(beginZaloSignup(signup).cookie), signup);
  profile = { id: 123, name: 'Unexpected numeric ID' };
  await assert.rejects(exchangeZaloCode(config, flow, 'test-code'));
  profile = { id: '123', name: 'Invalid profile', error: -216 };
  await assert.rejects(exchangeZaloCode(config, flow, 'test-code'));
});
