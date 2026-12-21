import { Formula } from './Formula';
import { memo, useMemo } from 'react';
import { Marked, type Token } from 'marked';
import { mathTokens } from '../../../../../../app/shared/chat-math-tokens';
import { splitMarkdownParts, splitStableBlocks } from '../../../core/markdown/parse';
import type { MarkdownPart } from '../../../core/markdown/parse';
import { InlineTokens, UserMarkdownInput } from './inline';
import { CodeBlock } from './CodeBlock';

const parser = new Marked({breaks:true, gfm:true}, mathTokens());

type Loose = Record<string, unknown>;
const loose = (token: Token): Loose => token as unknown as Loose;

function BlockToken({ token, keyPrefix }: { token: Token; keyPrefix: string }): React.ReactElement | null {
  const t = loose(token);
  const inner = (t.tokens ?? []) as Token[];
  switch (token.type) {
    case "displayMath": return <Formula token={t} />;
    case 'heading': {
      const level = Math.min(6, Math.max(1, Number(t.depth ?? 1)));
      const Tag = `h${level}` as 'h1';
      return <Tag className="md-heading"><InlineTokens tokens={inner} keyPrefix={keyPrefix} /></Tag>;
    }
    case 'paragraph':
      return <p className="md-paragraph"><InlineTokens tokens={inner} keyPrefix={keyPrefix} /></p>;
    case 'text':
      return <p className="md-paragraph"><InlineTokens tokens={(t.tokens ?? []) as Token[]} keyPrefix={keyPrefix} /></p>;
    case 'blockquote':
      return <blockquote className="md-quote">{inner.map((child, i) => <BlockToken key={i} token={child} keyPrefix={keyPrefix+"-q"+i}/>)}</blockquote>;
    case 'code':
      return <CodeBlock lang={String(t.lang ?? 'TEXT')} code={String(t.text ?? '')} />;
    case 'list': {
      const ordered = Boolean(t.ordered);
      const items = (t.items ?? []) as Token[];
      const ListTag = ordered ? 'ol' : 'ul';
      return (
        <ListTag className="md-list" start={ordered ? Number(t.start ?? 1) : undefined}>
          {items.map((item, index) => {
            const it = loose(item);
            const itemTokens = (it.tokens ?? []) as Token[];
            return <li key={`${keyPrefix}-li-${index}`}>{itemTokens.map((child, i) => <BlockToken key={i} token={child} keyPrefix={keyPrefix+"-li"+index+"-"+i}/>)}</li>;
          })}
        </ListTag>
      );
    }
    case 'hr':
      return <hr className="md-hr" />;
    case 'space':
      return null;
    case 'table': {
      const header = (t.header ?? []) as Token[];
      const rows = (t.rows ?? []) as Token[][];
      return (
        <div className="md-table-wrap">
          <table className="md-table">
            <thead><tr>{header.map((cell, i) => {
              const c = loose(cell);
              return <th key={i}><InlineTokens tokens={(c.tokens ?? []) as Token[]} keyPrefix={`${keyPrefix}-th-${i}`} /></th>;
            })}</tr></thead>
            <tbody>{rows.map((row, i) => (
              <tr key={i}>{row.map((cell, j) => {
                const c = loose(cell);
                return <td key={j}><InlineTokens tokens={(c.tokens ?? []) as Token[]} keyPrefix={`${keyPrefix}-td-${i}-${j}`} /></td>;
              })}</tr>
            ))}</tbody>
          </table>
        </div>
      );
    }
    case 'html':
      return null;
    default:
      return inner.length ? <div className="md-paragraph"><InlineTokens tokens={inner} keyPrefix={keyPrefix} /></div> : null;
  }
}

/** 单个已完成块：文本不变时 memo 住 marked 解析结果（流式重解析规避）。 */
const StableBlock = memo(function StableBlock({ text, prefix }: { text: string; prefix: string }): React.ReactElement {
  const tokens = useMemo(() => parser.lexer(text), [text]);
  return (
    <div className="md-block">
      {tokens.map((token, index) => <BlockToken key={`${prefix}-${index}`} token={token} keyPrefix={`${prefix}-${index}`} />)}
    </div>
  );
});

function MarkdownPartView({ part, streaming, prefix }: {
  part: MarkdownPart; streaming: boolean; prefix: string;
}): React.ReactElement {
  const blocks = useMemo(() => part.kind === 'code' ? [] :
    streaming && !/\$\$|\\\[/.test(part.text) ? splitStableBlocks(part.text) : [part.text], [part, streaming]);
  if (part.kind === 'code') return <CodeBlock lang={part.lang} code={part.code} />;
  return (
    <div className="md-part">
      {blocks.map((block, index) => (
        <StableBlock key={`${prefix}-b-${index}`} text={block} prefix={`${prefix}-b-${index}`} />
      ))}
    </div>
  );
}

/**
 * 正在生成与已完成的消息共用 Markdown / 公式语法；用户输入不加载外部图片。
 */
export const MarkdownView = memo(function MarkdownView({ text, streaming = false, userInput = false }: {
  text: string; streaming?: boolean; userInput?: boolean;
}): React.ReactElement {
  const parts = useMemo(() => splitMarkdownParts(text, streaming), [text, streaming]);
  return (
    <UserMarkdownInput.Provider value={userInput}><div className="markdown">
      {parts.map((part, index) => (
        <MarkdownPartView key={index} part={part} streaming={streaming} prefix={`p${index}`} />
      ))}
    </div></UserMarkdownInput.Provider>
  );
});
