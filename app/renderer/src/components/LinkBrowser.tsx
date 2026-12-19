import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { toast } from "./ui/Toast";
import { Bot, ArrowRight, CircleArrowUpRightExit, ChevronLeft, ChevronRight, Compass, Globe2, LoaderCircle, RotateCw, X } from 'lucide-react';
import type { BrowserState } from '@shared/link-browser';
import { uiText, useUiLocale } from '../lib/i18n';

export function LinkBrowser(): JSX.Element | null {
  useUiLocale();
  const api = window.electronAPI?.linkBrowser;
  const [state, setState] = useState<BrowserState>();
  const drawer = useRef<HTMLElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const selected = useRef<HTMLDivElement>(null);
  const current = state?.tabs.find(tab => tab.id === state.active);
  const id = current?.id;
  const expanded = state?.expanded;
  useEffect(() => api?.subscribe(setState, () => toast(uiText('ui.LinkBrowser.externalFailed'))), [api]);

  useLayoutEffect(() => {
    const slot = viewport.current;
    if (!expanded || !slot || !id || current?.error) return;
    const update = () => {
      const { x, y, width, height } = slot.getBoundingClientRect();
      api.send({ action: 'bounds', id, x, y, width, height });
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(slot);
    window.addEventListener('resize', update);
    return () => { observer.disconnect(); window.removeEventListener('resize', update); };
  }, [api, expanded, id, current?.error]);

  useLayoutEffect(() => {
    if (expanded) selected.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [expanded, id]);

  useEffect(() => {
    if (!expanded) return;
    const outside = (event: PointerEvent) => {
      if (!drawer.current?.contains(event.target as Node)) api.send({ action: 'collapse' });
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return;
      event.stopPropagation();
      api.send({ action: 'collapse' });
    };
    document.addEventListener('pointerdown', outside, true);
    window.addEventListener('keydown', escape, true);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('keydown', escape, true);
    };
  }, [api, expanded]);

  if (!state || !expanded) return null;
  const label = uiText('ui.LinkBrowser.name');
  return <aside ref={drawer} className="web-drawer em-chat-drawer em-glass no-drag rounded-l-[var(--radius-lg)] shadow-2xl" aria-label={label}>
    <div className="web-strip em-asset-panel-header">
      <div className="web-tabs" onWheel={event => {
        if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) event.currentTarget.scrollLeft += event.deltaY;
      }}>
        {!current && <strong>{label}</strong>}
        {state.tabs.map(tab => <div key={tab.id} ref={tab.id === current?.id ? selected : undefined} className="web-tab" data-active={tab.id === current?.id}>
          <button type="button"
            aria-pressed={tab.id === current?.id} data-em-tooltip={tab.url} dir="auto"
            onClick={() => api.send({ action: 'select', id: tab.id })}>
            {tab.title || new URL(tab.url).host}
          </button>
          <button type="button" aria-label={uiText('ui.LinkBrowser.external')} data-em-tooltip={uiText('ui.LinkBrowser.external')} onClick={() => api.send({ action: 'external', id: tab.id })}>
            <CircleArrowUpRightExit size={15} />
          </button>
          <button type="button" aria-label={uiText('ui.LinkBrowser.close')} data-em-tooltip={uiText('ui.LinkBrowser.close')} onClick={() => api.send({ action: 'close', id: tab.id })}>
            <X size={13} />
          </button>
        </div>)}
      </div>
      <button type="button" className="chat-corner-action" aria-label={uiText('ui.LinkBrowser.fold')} data-em-tooltip={uiText('ui.LinkBrowser.fold')} onClick={() => api.send({ action: 'collapse' })}>
        <ChevronRight size={16} aria-hidden="true" />
      </button>
    </div>
    {!current ? <div className="web-empty">
      <Compass size={34} strokeWidth={1.5} />
      <form className="web-address" onSubmit={event => {
        event.preventDefault();
        const field = event.currentTarget.querySelector('input')!;
        const text = field.value.trim();
        try {
          const url = new URL(/^[a-z]+:\/\//i.test(text) ? text : `https://${text}`);
          if (url.protocol === 'http:' || url.protocol === 'https:') {
            api.send({ action: 'open', url: url.href });
            return;
          }
        } catch { /* Show the same validation message for unsupported protocols. */ }
        field.setCustomValidity(uiText('ui.LinkBrowser.invalid'));
        field.reportValidity();
      }}>
        <input autoFocus required aria-label={uiText('ui.LinkBrowser.address')} placeholder={uiText('ui.LinkBrowser.enter')}
          onChange={event => event.target.setCustomValidity('')} />
        <button type="submit" aria-label={uiText('ui.LinkBrowser.open')} data-em-tooltip={uiText('ui.LinkBrowser.open')}><ArrowRight size={16} /></button>
      </form>
    </div> : <>
    <div className="web-toolbar">
      <button type="button" aria-label={uiText('ui.LinkBrowser.back')} data-em-tooltip={uiText('ui.LinkBrowser.back')} disabled={!current.back} onClick={() => api.send({ action: 'back', id: current.id })}><ChevronLeft size={16} aria-hidden="true" /></button>
      <button type="button" aria-label={uiText('ui.LinkBrowser.forward')} data-em-tooltip={uiText('ui.LinkBrowser.forward')} disabled={!current.forward} onClick={() => api.send({ action: 'forward', id: current.id })}><ChevronRight size={16} aria-hidden="true" /></button>
      <button type="button" data-em-tooltip={current.loading ? uiText('ui.LinkBrowser.stop') : uiText('ui.LinkBrowser.reload')}
        onClick={() => api.send({ action: current.loading ? 'stop' : 'reload', id: current.id })}>
        {current.loading ? <X size={15} /> : <RotateCw size={14} />}
      </button>
      <div className="web-address">
        {current.loading ? <LoaderCircle size={13} className="animate-spin" /> : <Globe2 size={13} />}
        {current.agent && <span data-em-tooltip={uiText('ui.LinkBrowser.agent')}><Bot size={15} /></span>}
        <input key={current.url} aria-label={uiText('ui.LinkBrowser.address')} readOnly value={current.url} onFocus={event => event.target.select()} />
      </div>
    </div>
    {current.download && <div className="web-download" role="status">
      <button type="button" data-em-tooltip={current.download} onClick={() => api.send({ action: 'download', id: current.id })}>
        <CircleArrowUpRightExit size={14} />{uiText('ui.LinkBrowser.download')}
      </button>
      <button type="button" aria-label={uiText('ui.LinkBrowser.dismiss')} data-em-tooltip={uiText('ui.LinkBrowser.dismiss')} onClick={() => api.send({ action: 'dismissDownload', id: current.id })}><X size={14} /></button>
    </div>}
    <div className="web-viewport" ref={viewport}>
      {current.error && <div role="alert">
        <Globe2 size={26} />
        <strong>{uiText('ui.LinkBrowser.failed')}</strong>
        <span>{current.error}</span>
        <button type="button" onClick={() => api.send({ action: 'reload', id: current.id })}>{uiText('ui.LinkBrowser.reload')}</button>
      </div>}
    </div>
    </>}
  </aside>;
}
