import { NextResponse, type NextRequest } from 'next/server';

export function middleware(request: NextRequest) {
  const host = request.headers.get('host') ?? '';
  const origin = request.headers.get('origin');
  const port = /^(?:127\.0\.0\.1|localhost):([1-9]\d{0,4})$/.exec(host)?.[1];
  if (!port || (origin && origin !== `http://127.0.0.1:${port}` && origin !== `http://localhost:${port}`)) {
    return new NextResponse(null, { status: 404 });
  }
  return NextResponse.next();
}
