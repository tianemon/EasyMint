import type { RemoteClientLike } from '../transport/client-types';

const units = ['money', 'usedPercent', 'remainingPercent', 'remainingCount', 'unlimited'] as const;
const failures = ['unsupported', 'auth', 'rateLimit', 'unavailable', 'invalid', 'changed'] as const;
type UsageRow = {
  label: string;
  unit: typeof units[number];
  value?: string;
  currency?: string;
  resetAt?: string;
  windowSeconds?: number;
};
export type AccountUsage = { ok: true; rows: UsageRow[]; updatedAt: number } | { ok: false; reason: typeof failures[number] };

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function matching<T extends string>(options: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && options.some(item => item === value);
}
function usageRow(value: unknown): UsageRow | undefined {
  const { label, unit, value: amount, currency, resetAt, windowSeconds } = record(value);
  if (typeof label !== 'string' || !label.length || label.length > 32 || !matching(units, unit)) return;
  if (amount === undefined ? unit !== 'unlimited' : (
    typeof amount !== 'string' || amount.length > 32 || !/^-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/iu.test(amount) ||
    !Number.isFinite(Number(amount))
  )) return;
  if (currency !== undefined && (typeof currency !== 'string' || !/^[A-Z]{3}$/u.test(currency))) return;
  if (resetAt !== undefined && (typeof resetAt !== 'string' || !Number.isFinite(Date.parse(resetAt)))) return;
  if (windowSeconds !== undefined && (typeof windowSeconds !== 'number' || !Number.isFinite(windowSeconds) || windowSeconds <= 0)) return;
  return { label, unit, value: amount as string | undefined, currency, resetAt, windowSeconds };
}
export function parseAccountUsage(input: unknown): AccountUsage {
  const { ok, rows, updatedAt, reason } = record(input);
  if (ok === false && matching(failures, reason)) return { ok, reason };
  if (ok === true && Array.isArray(rows) && rows.length >= 1 && rows.length <= 24 &&
      typeof updatedAt === 'number' && Number.isFinite(updatedAt) && updatedAt >= 0) {
    const valid = rows.map(usageRow);
    if (valid.every((row): row is UsageRow => row !== undefined)) return { ok, rows: valid, updatedAt };
  }
  return { ok: false, reason: 'invalid' };
}
const labels: Record<string, string> = {
  balance: '账户余额', cash: '现金余额', voucher: '赠送余额', credit: '授信余额', owed: '欠费金额',
  recharge: '充值余额', baseBalance: '基础余额', fiveHour: '5 小时额度', weekly: '每周额度', monthly: '每月额度',
  monthlyTools: '每月工具额度', quota: '套餐额度', keyRemaining: '密钥剩余额度', usage: '累计用量',
  dailyUsage: '今日用量', weeklyUsage: '本周用量', monthlyUsage: '本月用量', premium: '高级请求',
  chat: '对话配额', completions: '补全配额',
};
export function usageLabel(row: UsageRow): string {
  if (row.label === 'quota' && row.windowSeconds) {
    const hours = row.windowSeconds / 3600;
    if (Number.isSafeInteger(hours) && hours > 0) return hours % 24 === 0 ? `${hours / 24} 天额度` : `${hours} 小时额度`;
  }
  return Object.hasOwn(labels, row.label) ? labels[row.label]! : '额度';
}
export function formatUsageRow(row: UsageRow): string {
  switch (row.unit) {
    case 'unlimited': return '未设上限';
    case 'usedPercent': return `已用 ${row.value}%`;
    case 'remainingPercent': return `剩余 ${row.value}%`;
    case 'remainingCount': return `剩余 ${row.value}`;
    case 'money': return row.currency ? `${row.value} ${row.currency}` : row.value!;
  }
}

export async function optimizeProjectPrompt(client: RemoteClientLike, scope: {
  projectId: string; sessionId?: string;
}, data: {
  requestId: string; prompt: string; model?: string; thinkingLevel: string;
}, signal: AbortSignal): Promise<string | undefined> {
  if (signal.aborted) return;
  const cancel = () => { void client.command('prompt.optimize.cancel', { ...scope, data: { requestId: data.requestId } }).catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    const result = await client.command<{ text?: unknown }>('prompt.optimize', { ...scope, data });
    if (!signal.aborted && typeof result.text === 'string' && result.text.trim()) return result.text;
  } finally { signal.removeEventListener('abort', cancel); }
}
