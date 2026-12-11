/**
 * 可在设置里切换的模型白名单。
 *
 * 只保留实测更快的模型：同样一批四六级句子在缩短输出后，
 * step-5-preview 稳定在 3 秒内，step-3.7-flash 仍需数秒到十几秒。
 * 旧版本保存在浏览器里的 step-3.7-flash 会自动回落到兜底模型。
 */

export interface ModelOption {
  id: string;
  label: string;
  hint: string;
}

export const AVAILABLE_MODELS: readonly ModelOption[] = [
  {
    id: 'step-5-preview',
    label: 'step-5-preview',
    hint: '极速批改，实测通常 2–3 秒内返回',
  },
];

/** 没有任何选择时的兜底值 */
export const FALLBACK_MODEL = 'step-5-preview';

export function isAvailableModel(value: unknown): value is string {
  return (
    typeof value === 'string' && AVAILABLE_MODELS.some(option => option.id === value)
  );
}

/**
 * 服务端默认：.env.local 的 STEPFUN_MODEL；不在白名单就退回兜底值。
 * 浏览器里没有这个变量，同样会走兜底——调用方想知道服务端默认请读 /api/config。
 */
export function envDefaultModel(): string {
  const fromEnv = typeof process !== 'undefined' ? process.env.STEPFUN_MODEL : undefined;
  return isAvailableModel(fromEnv) ? fromEnv : FALLBACK_MODEL;
}

/** 请求里带来的选择：合法就用，否则回落到服务端默认 */
export function resolveModel(requested: unknown): string {
  return isAvailableModel(requested) ? requested : envDefaultModel();
}
