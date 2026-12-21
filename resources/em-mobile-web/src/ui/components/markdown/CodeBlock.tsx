import { ChatCopy } from '../ChatCopy';

export function CodeBlock({ lang, code }: { lang: string; code: string }): React.ReactElement {
  return (
    <div className="code-block">
      <div className="code-block-head">
        <span className="code-lang">{lang}</span>
        <ChatCopy className="code-copy" label="复制代码" text={code} />
      </div>
      <pre className="code-body"><code>{code}</code></pre>
    </div>
  );
}
