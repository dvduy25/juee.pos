export const runtime = 'nodejs';

export async function POST(request: Request) {
  const headers = new Headers();
  for (const name of ['authorization', 'origin', 'content-type', 'content-length', 'x-juee-backup-base']) {
    const value = request.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  const options: RequestInit & { duplex: 'half' } = {
    method: 'POST', headers, body: request.body, duplex: 'half', redirect: 'error',
    signal: AbortSignal.any([request.signal, AbortSignal.timeout(600_000)]),
  };
  try {
    const api = new URL('/api/v1/desktop-cloud/snapshot', process.env.API_ORIGIN ?? 'http://127.0.0.1:5000');
    const result = await fetch(api, options);
    return new Response(result.body, { status: result.status, headers: {
      'Content-Type': result.headers.get('content-type') ?? 'application/json',
      'Cache-Control': 'private, no-store',
    } });
  } catch {
    return Response.json({ message: 'Máy chủ cloud chưa nhận được bản sao. Hãy thử lại.' }, { status: 503 });
  }
}
