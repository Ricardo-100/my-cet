import type { Metadata } from 'next';
import PracticeClient from './practice-client';

const TITLES: Record<string, string> = {
  'en-zh': '英译汉',
  'zh-en': '汉译英',
};

export function generateStaticParams() {
  return [{ direction: 'en-zh' }, { direction: 'zh-en' }];
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ direction: string }>;
}): Promise<Metadata> {
  const { direction } = await params;
  return {
    title: `${TITLES[direction] ?? '翻译'}练习 - CET翻译训练营`,
  };
}

export default async function PracticePage({
  params,
  searchParams,
}: {
  params: Promise<{ direction: string }>;
  searchParams: Promise<{ difficulty?: string; sentence?: string; session?: string }>;
}) {
  // Next.js 16 起 params / searchParams 只能异步读取。
  const [{ direction }, query] = await Promise.all([params, searchParams]);
  const initialDirection = direction === 'zh-en' ? 'zh-en' : 'en-zh';
  const initialDifficulty = query.difficulty === 'cet4' || query.difficulty === 'cet6' || query.difficulty === 'mixed'
    ? query.difficulty
    : undefined;
  return (
    <PracticeClient
      initialDirection={initialDirection}
      initialDifficulty={initialDifficulty}
      initialSentenceId={query.sentence}
      initialSessionId={query.session}
    />
  );
}
