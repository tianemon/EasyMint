import { useEffect, useRef, useState, type MouseEvent, type PointerEvent } from "react";
import { Trash2, type LucideIcon } from "lucide-react";
import { Btn, Dialog, usePaper } from "./common";
import { Dropdown } from "./Life";

type Action = {
  label: string;
  icon?: LucideIcon;
  confirm?: string;
  hint?: string;
  run: () => void | Promise<unknown>;
};

// One menu per list. Hold and contextmenu can both fire for the same touch.
export function useRowMenu() {
  const { words, showError } = usePaper();
  const [menu, setMenu] = useState<{ point: {x:number; y:number}; actions:Action[] }>();
  const [confirm, setConfirm] = useState<Action>();
  const hold = useRef<number | undefined>(undefined);
  const start = useRef({x:0,y:0});
  const suppress = useRef<HTMLElement | null>(null);
  function cancel() {
    window.clearTimeout(hold.current);
    hold.current = undefined;
  }
  useEffect(() => cancel, []);
  function bind(action: Action | Action[] | false) {
    if (!action) return {};
    const open = (row: HTMLElement, x: number, y: number) => {
      cancel();
      if (!row.isConnected) return;
      suppress.current = row;
      setMenu({ point: {x,y}, actions: Array.isArray(action) ? action : [action] });
    };
    return {
      "data-row-menu": "",
      onContextMenu(e: MouseEvent<HTMLElement>) {
        e.preventDefault();
        e.stopPropagation();
        const box = e.currentTarget.getBoundingClientRect();
        open(e.currentTarget, e.clientX || box.left + 12, e.clientY || box.top + 12);
      },
      onPointerDown(e: PointerEvent<HTMLElement>) {
        cancel();
        suppress.current = null;
        if (e.pointerType === "mouse" || !e.isPrimary || e.button !== 0) return;
        const { currentTarget: row, clientX, clientY } = e;
        start.current = {x:clientX,y:clientY};
        hold.current = window.setTimeout(() => open(row, clientX, clientY), 480);
      },
      onPointerMove(e: PointerEvent<HTMLElement>) {
        if (hold.current !== undefined && Math.hypot(e.clientX-start.current.x,e.clientY-start.current.y) > 9) cancel();
      },
      onPointerCancel: cancel,
      onPointerUp: cancel,
      onPointerLeave: cancel,
      onClickCapture(e: MouseEvent<HTMLElement>) {
        if (e.detail && suppress.current === e.currentTarget) {
          e.preventDefault();
          e.stopPropagation();
          suppress.current = null;
        }
      },
    };
  }
  function execute(action: Action) {
    setConfirm(undefined);
    void Promise.resolve().then(action.run).catch(showError);
  }
  function openAt(trigger: HTMLElement, actions: Action[]) {
    const box = trigger.getBoundingClientRect();
    setMenu({ point: { x: box.left, y: box.bottom }, actions });
  }
  return { bind, openAt, popup: <>
    {menu && <Dropdown point={menu.point} close={() => setMenu(undefined)}>
      {menu.actions.map(action => <Btn key={action.label} label={action.label} icon={action.icon ?? Trash2}
        onClick={() => action.confirm ? setConfirm(action) : execute(action)}>
        {action.label}
      </Btn>)}
    </Dropdown>}
    {confirm && <Dialog title={confirm.label} close={() => setConfirm(undefined)}>
      <div className="pp-stack">
        <p>{confirm.confirm}</p>
        {confirm.hint && <small>{confirm.hint}</small>}
        <div className="pp-row">
          <Btn label={words.cancel} onClick={() => setConfirm(undefined)} />
          <Btn primary label={confirm.label} onClick={() => execute(confirm)} />
        </div>
      </div>
    </Dialog>}
  </> };
}
