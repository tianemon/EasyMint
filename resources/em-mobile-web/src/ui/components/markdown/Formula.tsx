import { lazy, Suspense } from "react";

// Keep KaTeX out of the terminal startup bundle. Until it is loaded, show the
// original expression rather than an empty bubble. No fonts or CDN requests.
const Typeset = lazy(async () => {
  const { mathHtml } = await import("../../../../../../app/renderer/src/lib/chat-math");
  return {default: ({token}: {token: Record<string, unknown>}) => (
    <span className={token.display ? "web-display-math" : undefined}
      dangerouslySetInnerHTML={{__html: mathHtml({tex: String(token.tex), raw: String(token.raw), display: !!token.display}, "mathml")}} />
  )};
});

export function Formula({token}: {token: Record<string, unknown>}) {
  return <Suspense fallback={String(token.raw)}><Typeset token={token}/></Suspense>;
}
