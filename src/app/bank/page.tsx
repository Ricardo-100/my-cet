import type { Metadata } from 'next';
import BankBrowser from './bank-browser';
import { getBankPage } from '@/lib/data';

export const metadata: Metadata = {
  title: '题库 - CET 翻译训练营',
  description: '搜索、筛选并练习四六级真题与手工翻译例句',
};

export default function BankPage() {
  const initialData = getBankPage({
    direction: 'all',
    difficulty: 'all',
    source: 'all',
    exam: 'all',
    query: '',
    page: 1,
    pageSize: 20,
    customSentences: [],
  });

  return <BankBrowser initialData={initialData} />;
}
