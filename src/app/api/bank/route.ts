import { NextResponse } from 'next/server';
import { getBankPage } from '@/lib/data';
import { parseBankQuery, RequestValidationError } from '@/lib/request-validation';
import { readLimitedJsonBody, RequestBodyTooLargeError } from '@/lib/request-body';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_BODY_BYTES = 8 * 1024 * 1024;

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await readLimitedJsonBody(request, MAX_BODY_BYTES);
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return NextResponse.json({ error: '请求体过大' }, { status: 413 });
    }
    return NextResponse.json({ error: '请求体不是合法 JSON' }, { status: 400 });
  }

  try {
    const result = getBankPage(parseBankQuery(body));
    return NextResponse.json(result, {
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (error) {
    if (error instanceof RequestValidationError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    console.error('[bank] 查询失败', error);
    return NextResponse.json({ error: '题库查询失败，请重试' }, { status: 500 });
  }
}
