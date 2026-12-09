import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

export function GET() {
  const key = process.env.INDEXNOW_KEY?.trim();
  if (!key || !/^[A-Za-z0-9_-]{8,128}$/.test(key)) {
    return new NextResponse('Not configured\n', { status: 404, headers: { 'cache-control': 'no-store', 'content-type': 'text/plain; charset=utf-8' } });
  }
  return new NextResponse(`${key}\n`, { headers: { 'cache-control': 'no-store', 'content-type': 'text/plain; charset=utf-8' } });
}
