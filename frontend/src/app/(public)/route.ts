import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { redirect } from 'next/navigation';

export const dynamic = 'force-static';

export async function GET() {
  if (process.env.NEXT_PUBLIC_JUEE_LOCAL_DESKTOP === 'true') redirect('/dashboard');
  const html = await readFile(join(process.cwd(), 'public', 'juee-site', 'index.html'), 'utf8');
  return new Response(html, {
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=0, must-revalidate' },
  });
}
