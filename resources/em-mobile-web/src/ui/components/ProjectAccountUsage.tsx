import { useEffect, useState } from 'react';
import { formatUsageRow, usageLabel, type AccountUsage } from '../../core/project-extras';

const failure: Record<Extract<AccountUsage, {ok: false}>['reason'], string> = {
  unsupported: '当前供应商不支持查询额度',
  auth: '请在电脑上检查供应商登录或密钥',
  rateLimit: '查询太频繁，请稍后重试',
  unavailable: '暂时查不到额度',
  invalid: '供应商未返回可用额度',
  changed: '供应商已切换，请重新打开额度',
};

export function ProjectAccountUsage({ providerName, read }: { providerName: string; read: () => Promise<AccountUsage> }) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<AccountUsage>();
  useEffect(() => {
    let active = true;
    setResult(undefined);
    void read().then(usage => { if (active) setResult(usage); }, () => {
      if (active) setResult({ ok: false, reason: 'unavailable' });
    });
    return () => { active = false; };
  }, [attempt, read]);
  return <div className="composer-menu">
    <div className="composer-menu-title">{providerName} · 余额与额度</div>
    {!result ? <div className="composer-option" role="status">正在查询</div>
      : result.ok ? <div className="composer-usage-rows">
        {result.rows.map((row, index) => <div key={index} className="composer-option">
          <span>{usageLabel(row)}{row.resetAt && <small className="composer-usage-reset">
            重置 {new Date(row.resetAt).toLocaleString([], { month:'numeric', day:'numeric', hour:'2-digit', minute:'2-digit' })}
          </small>}</span>
          <span>{formatUsageRow(row)}</span>
        </div>)}
      </div> : <div className="composer-option" role="status">
        {failure[result.reason]}
        {['unavailable', 'invalid', 'rateLimit', 'changed'].includes(result.reason) &&
          <button type="button" onClick={() => setAttempt(current => current + 1)}>重试</button>}
      </div>}
  </div>;
}
