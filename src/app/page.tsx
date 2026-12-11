'use client';

import { useState } from 'react';
import Link from 'next/link';
import { Direction, Difficulty } from '@/lib/types';
import {updateSettings, addCustomSentences} from '@/lib/storage';
import { useClientData } from '@/lib/use-client-data';
import ImportPanel from '@/components/import-panel';

type SettingKey = 'direction' | 'difficulty';
type SettingValue = Direction | Difficulty | boolean;

export default function HomePage() {
  // 用 useSyncExternalStore 读 localStorage：首帧与服务端渲染一致，
  // 挂载后自动切到真实数据，不会出现 hydration mismatch
  const { state, customCount, customSkipped } = useClientData();
  const [showImport, setShowImport] = useState(false);
  const [importMessage, setImportMessage] = useState<string | null>(null);
  const [importFailed, setImportFailed] = useState(false);
  const [storageWarning, setStorageWarning] = useState<string | null>(null);

  const changeSetting = (key: SettingKey, value: SettingValue) => {
    const { saved } = updateSettings({ [key]: value } as Parameters<typeof updateSettings>[0]);
    setStorageWarning(saved ? null : '设置已提交，但浏览器存储不可用，刷新后可能恢复旧设置。');
  };

  const { settings, progress, wrongRecords } = state;

  const handleImport = (items: { source: string; reference: string }[], direction: 'en-zh' | 'zh-en', difficulty: Difficulty): boolean => {
    const result = addCustomSentences(items.map(item => ({
      source: item.source,
      reference: item.reference,
      direction,
      difficulty,
    })));
    if (!result.saved) {
      setImportFailed(true);
      setImportMessage('导入失败：浏览器存储不可用或空间不足，本次内容没有保存。请检查浏览器设置后重试。');
      return false;
    }
    setImportFailed(false);
    setShowImport(false);
    const messages: string[] = [];
    if (result.added > 0) messages.push(`已导入 ${result.added} 道新题`);
    if (result.updated > 0) messages.push(`补充了 ${result.updated} 道题的参考译文`);
    if (result.skipped > 0) messages.push(`跳过 ${result.skipped} 道重复题`);
    if (result.limited > 0) messages.push(`达到 500 题上限，未导入 ${result.limited} 道`);
    if (result.rejected > 0) messages.push(`跳过 ${result.rejected} 道超长题（原文或译文超过 4000 字符）`);
    setImportMessage(messages.length > 0 ? `${messages.join('，')}。` : '没有新增题目：粘贴的内容都已导入过。');
    return true;
  };

  return (
    <div className="min-h-screen bg-gray-900">
      {/* Header */}
      <header className="border-b border-gray-800">
        <div className="max-w-4xl mx-auto px-4 py-6">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="text-3xl">📝</div>
              <div>
                <h1 className="text-2xl font-bold text-white">CET 翻译训练营</h1>
                <p className="text-sm text-gray-400">四六级翻译专项练习 · AI 智能批改</p>
              </div>
            </div>
            <div className="flex items-center gap-4">
              <span className="text-xs text-gray-500 hidden sm:inline">
                由 StepFun 提供 AI 支持
              </span>
              <Link
                href="/settings"
                className="text-sm text-gray-400 hover:text-white transition-colors"
              >
                ⚙️ 设置
              </Link>
            </div>
          </div>
        </div>
      </header>

      <main className="max-w-4xl mx-auto px-4 py-8 space-y-8">
        {storageWarning && (
          <div className="rounded-xl border border-yellow-500/20 bg-yellow-500/10 p-4 text-sm text-yellow-300" role="alert">
            {storageWarning}
          </div>
        )}

        {customSkipped > 0 && (
          <div className="rounded-xl border border-yellow-500/20 bg-yellow-500/10 p-4 text-sm text-yellow-300" role="alert">
            有 {customSkipped} 条旧自定义题超过当前限制，已保留在浏览器中，但暂不参与练习和题库查询。
          </div>
        )}

        {/* Quick Stats */}
        <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
          <QuickStat label="已完成" value={`${progress.totalPractices} 题`} />
          <QuickStat label="平均分" value={`${progress.averageScore} 分`} />
          <QuickStat label="连续优秀" value={`${progress.bestStreak} 题`} />
          <QuickStat label="错题数" value={`${wrongRecords.length} 题`} />
          <Link href="/bank" className="block">
            <QuickStat label="自定义题" value={`${customCount} 题`} clickable />
          </Link>
        </div>

        {/* Settings Panel */}
        <div className="bg-gray-800/50 rounded-xl p-6 border border-gray-700">
          <h2 className="text-lg font-semibold text-white mb-4">练习设置</h2>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {/* Direction */}
            <div>
              <label className="block text-sm text-gray-400 mb-2">翻译方向</label>
              <div className="flex gap-2">
                {([
                  { value: 'en-zh', label: '英译汉' },
                  { value: 'zh-en', label: '汉译英' },
                ] as { value: Direction; label: string }[]).map(opt => (
                  <button
                    key={opt.value}
                    onClick={() => changeSetting('direction', opt.value)}
                    className={`flex-1 py-2 px-3 rounded-lg text-sm font-medium
                      transition-all duration-200 ${
                        settings.direction === opt.value
                          ? 'bg-blue-600 text-white'
                          : 'bg-gray-700 text-gray-300 hover:bg-gray-600'
                      }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Difficulty */}
            <div>
              <label className="block text-sm text-gray-400 mb-2">难度等级</label>
              <div className="flex gap-2">
                {([
                  { value: 'cet4', label: '四级' },
                  { value: 'cet6', label: '六级' },
                  { value: 'mixed', label: '混合' },
                ] as { value: Difficulty; label: string }[]).map(opt => (
                  <button
                    key={opt.value}
                    onClick={() => changeSetting('difficulty', opt.value)}
                    className={`flex-1 py-2 px-3 rounded-lg text-sm font-medium
                      transition-all duration-200 ${
                        settings.difficulty === opt.value
                          ? 'bg-purple-600 text-white'
                          : 'bg-gray-700 text-gray-300 hover:bg-gray-600'
                      }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>

        {/* Action Buttons */}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
          <Link
            href={`/practice/${settings.direction}?difficulty=${settings.difficulty}`}
            className="group flex flex-col items-center justify-center
              bg-gradient-to-br from-blue-600 to-blue-700 hover:from-blue-500 hover:to-blue-600
              rounded-xl p-8 transition-all duration-300 hover:shadow-lg hover:shadow-blue-500/20"
          >
            <div className="text-4xl mb-3 group-hover:scale-110 transition-transform">🎯</div>
            <div className="text-lg font-semibold text-white">开始练习</div>
            <div className="text-sm text-blue-200 mt-1">
              {settings.direction === 'en-zh' ? '英译汉' : '汉译英'} · {settings.difficulty === 'cet4' ? '四级' : settings.difficulty === 'cet6' ? '六级' : '混合'}
            </div>
          </Link>

          <Link
            href="/wrong"
            className="group flex flex-col items-center justify-center
              bg-gradient-to-br from-red-600 to-red-700 hover:from-red-500 hover:to-red-600
              rounded-xl p-8 transition-all duration-300 hover:shadow-lg hover:shadow-red-500/20"
          >
            <div className="text-4xl mb-3 group-hover:scale-110 transition-transform">📕</div>
            <div className="text-lg font-semibold text-white">错题集</div>
            <div className="text-sm text-red-200 mt-1">
              {wrongRecords.length > 0 ? `${wrongRecords.length} 道题待复习` : '暂无错题'}
            </div>
          </Link>

          <Link
            href="/stats"
            className="group flex flex-col items-center justify-center
              bg-gradient-to-br from-purple-600 to-purple-700 hover:from-purple-500 hover:to-purple-600
              rounded-xl p-8 transition-all duration-300 hover:shadow-lg hover:shadow-purple-500/20"
          >
            <div className="text-4xl mb-3 group-hover:scale-110 transition-transform">📊</div>
            <div className="text-lg font-semibold text-white">学习统计</div>
            <div className="text-sm text-purple-200 mt-1">
              查看你的进步曲线
            </div>
          </Link>

          <Link
            href="/bank"
            className="group flex flex-col items-center justify-center
              bg-gradient-to-br from-teal-600 to-teal-700 hover:from-teal-500 hover:to-teal-600
              rounded-xl p-8 transition-all duration-300 hover:shadow-lg hover:shadow-teal-500/20"
          >
            <div className="text-4xl mb-3 group-hover:scale-110 transition-transform">📚</div>
            <div className="text-lg font-semibold text-white">题库</div>
            <div className="text-sm text-teal-200 mt-1">
              浏览全部题目与参考译文
            </div>
          </Link>
        </div>

        {/* Import Panel Toggle */}
        <div>
          <button
            onClick={() => setShowImport(!showImport)}
            className="text-sm text-gray-400 hover:text-white transition-colors flex items-center gap-2"
          >
            {showImport ? '▼' : '▶'} 导入真题题目
          </button>
          {showImport && (
            <div className="mt-4">
              <ImportPanel
                defaultDirection={settings.direction}
                defaultDifficulty={settings.difficulty}
                onImport={handleImport}
              />
            </div>
          )}
        </div>

        {importMessage && (
          <div
            className={`rounded-xl border p-4 text-sm ${
              importFailed
                ? 'border-red-500/20 bg-red-500/10 text-red-300'
                : 'border-green-500/20 bg-green-500/10 text-green-300'
            }`}
            role={importFailed ? 'alert' : 'status'}
          >
            {importMessage}
          </div>
        )}

        {/* How it works */}
        <div className="bg-gray-800/30 rounded-xl p-6 border border-gray-700">
          <h2 className="text-lg font-semibold text-white mb-4">使用说明</h2>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <Step icon="1️⃣" title="选择题目" desc="系统随机出题，也可选择英译汉或汉译英方向" />
            <Step icon="2️⃣" title="输入翻译" desc="输入你的翻译，Ctrl+Enter 快速提交" />
            <Step icon="3️⃣" title="查看评分" desc="AI 智能评分，详细反馈帮你提升翻译能力" />
          </div>
        </div>

        {/* Quick Import Tip */}
        {customCount === 0 && (
          <div className="bg-yellow-900/20 border border-yellow-700/30 rounded-xl p-4">
            <p className="text-sm text-yellow-300">
              💡 提示：你可以从真题 PDF 中复制英文原文，使用上方的「导入真题题目」功能添加到练习库中
            </p>
          </div>
        )}
      </main>
    </div>
  );
}

function QuickStat({
  label,
  value,
  clickable = false,
}: {
  label: string;
  value: string;
  clickable?: boolean;
}) {
  const classes = `bg-gray-800/50 rounded-lg p-3 text-center border border-gray-700 ${
    clickable ? 'hover:bg-gray-700/50 hover:border-gray-600 transition-colors' : ''
  }`;
  return (
    <div className={classes}>
      <div className="text-xs text-gray-500 mb-1">{label}</div>
      <div className="text-lg font-bold text-white">{value}</div>
    </div>
  );
}

function Step({ icon, title, desc }: { icon: string; title: string; desc: string }) {
  return (
    <div className="flex gap-3">
      <div className="text-2xl">{icon}</div>
      <div>
        <div className="font-medium text-white">{title}</div>
        <div className="text-sm text-gray-400">{desc}</div>
      </div>
    </div>
  );
}
