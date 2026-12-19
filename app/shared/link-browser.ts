export interface BrowserTab {
  id: number;
  url: string;
  title: string;
  loading: boolean;
  back: boolean;
  forward: boolean;
  error?: string;
  agent?: boolean;
  download?: string;
}

export interface BrowserState {
  tabs: BrowserTab[];
  active: number | null;
  expanded: boolean;
}

export type BrowserCommand =
  | { action: 'open'; url: string }
  | { action: 'sync' | 'expand' | 'collapse' }
  | { action: 'download' | 'dismissDownload' | 'select' | 'external' | 'close' | 'back' | 'forward' | 'reload' | 'stop'; id: number }
  | { action: 'bounds'; id: number; x: number; y: number; width: number; height: number };

export interface LinkBrowserApi {
  send(command: BrowserCommand): void;
  subscribe(listener: (state: BrowserState) => void, onFailure: () => void): () => void;
}
