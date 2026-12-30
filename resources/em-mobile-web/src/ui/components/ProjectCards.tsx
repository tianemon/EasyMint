import { Check, RefreshCw } from 'lucide-react';
import { cardCalls, useProjectCard, type CardNode } from '../../core/project-cards';
import type { TurnView } from '../../core/turns';

export function ProjectCards({ turn }: { turn: TurnView }) {
  return (
    <>
      {cardCalls(turn).map((ref) => (
        <Card key={ref.uiId + ':' + ref.revision} {...ref} />
      ))}
    </>
  );
}

function Card(ref: Parameters<typeof useProjectCard>[0]) {
  const { card, locked, available, busy, error, notice, reload, edit, press } = useProjectCard(ref);
  function render(node: CardNode, path: number[]): React.ReactElement {
    const key = path.join('.'),
      field = node.id ?? '',
      value = card?.values[field],
      selected = Array.isArray(value) ? value : [];
    if (node.type === 'button')
      return (
        <button className="remote-submit" key={key} disabled={locked} onClick={() => press(node, path)}>
          {node.title}
        </button>
      );
    return (
      <div key={key} className="remote-node">
        {node.title && <strong>{node.title}</strong>}
        {node.text && <span>{node.text}</span>}
        {node.type === 'input' && (
          <textarea
            rows={2}
            aria-label={node.title || field}
            placeholder={node.placeholder}
            value={typeof value === 'string' ? value : ''}
            disabled={locked}
            onChange={(e) => edit(field, e.currentTarget.value)}
          />
        )}
        {node.items?.map((row) => {
          const info = [row.detail, row.value].filter((item) => item != null).join(' · ');
          const label = (
            <>
              <span>{row.label}</span>
              {info && <small>{info}</small>}
            </>
          );
          if (node.type !== 'checklist')
            return (
              <div className="remote-item" key={row.id}>
                {label}
              </div>
            );
          const checked = selected.includes(row.id);
          return (
            <button
              key={row.id}
              className="remote-item"
              role="checkbox"
              aria-checked={checked}
              disabled={locked}
              onClick={() => edit(field, checked ? selected.filter((id) => id !== row.id) : [...selected, row.id])}
            >
              <span className="remote-check">{checked && <Check size={15} />}</span>
              {label}
            </button>
          );
        })}
        {node.children?.map((child, i) => render(child, [...path, i]))}
      </div>
    );
  }
  return (
    <section className="remote-project-card" aria-busy={busy}>
      <header>
        项目卡片
        {available && (
          <button aria-label="刷新卡片" disabled={busy} onClick={reload}>
            <RefreshCw size={16} />
          </button>
        )}
      </header>
      {card ? render(card.root, []) : <span>{ref.fallback}</span>}
      {card?.receipt && <pre>{card.receipt}</pre>}
      {notice && <small role="status">{notice}</small>}
      {!available && <small>连接支持交互卡片的新版桌面端后可操作</small>}
      {(error || card?.stale) && <span role="alert">{error || '卡片已失效，请查看最新消息'}</span>}
    </section>
  );
}
