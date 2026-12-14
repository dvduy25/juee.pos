import { createHash, randomBytes } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { customerWebOrigins, signingSecret } from '../middleware/auth';
import { label } from '../validators/common';
import { socialDestination } from './social-auth';

const authorizeEndpoint = 'https://oauth.zaloapp.com/v4/permission';
const tokenEndpoint = 'https://oauth.zaloapp.com/v4/access_token';
const profileEndpoint = 'https://graph.zalo.me/v2.0/me?fields=id,name';
const lifetime = 600;
const random = () => randomBytes(32).toString('base64url');
const challenge = z.string().regex(/^[a-zA-Z0-9_-]{43}$/);
const identifier = z.string().regex(/^\d{1,32}$/);
const originSchema = z.string().max(512);
const flowSchema = z.object({
  appId: identifier, state: challenge, verifier: challenge, from: z.enum(['login', 'register']),
  origin: originSchema, next: z.string().max(1500), accessTransition: z.literal(true).optional(),
});
const signupSchema = z.object({
  subject: z.string().regex(/^\d{1,32}:\d{1,32}$/), name: label, origin: originSchema, next: z.string().max(1500),
});
type Flow = z.infer<typeof flowSchema>;
type Signup = z.infer<typeof signupSchema>;

export function zaloConfig(env = process.env, origin: unknown = env.ZALO_WEB_ORIGIN?.trim() || env.WEB_ORIGIN) {
  const appId = env.ZALO_APP_ID?.trim();
  const secretKey = env.ZALO_APP_SECRET?.trim();
  const web = env.ZALO_WEB_ORIGIN?.trim() || env.WEB_ORIGIN;
  if (!identifier.safeParse(appId).success || !appId || !secretKey || typeof origin !== 'string' ||
      origin !== web || !customerWebOrigins(env).includes(origin)) return undefined;
  return { appId, secretKey, origin, callback: new URL('/api/v1/auth/zalo/callback', origin).href };
}

type Config = NonNullable<ReturnType<typeof zaloConfig>>;

export function zaloCookie(stage: 'flow' | 'signup') {
  const secure = process.env.NODE_ENV === 'production';
  return {
    name: `${secure ? '__Host-' : ''}juee_zalo_${stage}`,
    options: { httpOnly: true, secure, sameSite: stage === 'flow' ? 'lax' as const : 'strict' as const,
      path: secure ? '/' : '/api/v1/auth/zalo' },
  };
}

function sign(data: Flow | Signup, stage: 'flow' | 'signup') {
  return { cookie: jwt.sign(data, signingSecret(), { algorithm: 'HS256', issuer: `juee-pos-zalo-${stage}`, expiresIn: lifetime }),
    maxAge: lifetime * 1000 };
}

function readCookie<T>(raw: string | undefined, stage: 'flow' | 'signup', schema: z.ZodType<T>) {
  if (!raw || raw.length > 3500) return undefined;
  try {
    return schema.parse(jwt.verify(raw, signingSecret(), { issuer: `juee-pos-zalo-${stage}`, algorithms: ['HS256'] }));
  } catch {
    return undefined;
  }
}

export function beginZalo(config: Config, from: Flow['from'], next: string, accessTransition: boolean) {
  const flow: Flow = { appId: config.appId, state: random(), verifier: random(), from, origin: config.origin,
    next: socialDestination(next, config.origin), accessTransition: accessTransition || undefined };
  const url = new URL(authorizeEndpoint);
  url.search = new URLSearchParams({
    app_id: config.appId, redirect_uri: config.callback, state: flow.state,
    code_challenge: createHash('sha256').update(flow.verifier).digest('base64url'),
  }).toString();
  return { ...sign(flow, 'flow'), url: url.href };
}

export const readZaloFlow = (raw?: string) => readCookie(raw, 'flow', flowSchema);
export const beginZaloSignup = (signup: Signup) => sign(signup, 'signup');
export const readZaloSignup = (raw?: string) => readCookie(raw, 'signup', signupSchema);

export async function exchangeZaloCode(config: Config, flow: Flow, code: string) {
  const response = await fetch(tokenEndpoint, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', secret_key: config.secretKey },
    body: new URLSearchParams({ app_id: config.appId, grant_type: 'authorization_code', code, code_verifier: flow.verifier }),
  });
  if (!response.ok) throw new Error('Zalo authorization could not be completed');
  const { access_token } = z.object({ access_token: z.string().min(1).max(4096), error: z.literal(0).optional() }).parse(await response.json());
  const profile = await fetch(profileEndpoint, {
    redirect: 'error', signal: AbortSignal.timeout(10000), headers: { access_token },
  });
  if (!profile.ok) throw new Error('Zalo profile is unavailable');
  const { id, name } = z.object({ id: identifier, name: z.string().trim().min(1).max(512),
    error: z.literal(0).optional() }).parse(await profile.json());
  return { subject: `${config.appId}:${id}`, name: name.slice(0, 120) };
}
