import { NextResponse } from 'next/server';
import { getPracticeSession } from '@/lib/data';
import { parsePracticeRequest, RequestValidationError } from '@/lib/request-validation';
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
    const input = parsePracticeRequest(body);
    const result = getPracticeSession(
      input.direction,
      input.difficulty,
      input.customSentences,
      input.count,
      input.excludeIds,
      input.initialSentenceId
    );
    return NextResponse.json(result, {
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (error) {
    if (error instanceof RequestValidationError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '生成练习失败' },
      { status: 400 }
    );
  }
}
