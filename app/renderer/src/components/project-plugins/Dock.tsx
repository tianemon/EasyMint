import { useEffect, useRef, useState } from "react";
import { Blocks, MessageSquare, Pin, X } from "lucide-react";
import type { ProjectCommand, ProjectSlot, ProjectDirectoryView } from "@shared/project-plugins";
import { packageBridge, packageRef, parseGuest } from "@shared/mibo-package";
import { Modal } from "../ui/Modal";
import { PluginIcon } from "../mibo-plugins/Host";
import { useUiLocale } from "../../lib/i18n";
import { useThemeStore } from "../../stores/theme-store";
import { Card } from "./Card";
import { commands, label, openCommand, request, subscribeOpen, useDirectory, usePinnedSubmit } from "./use-project-plugins";
import "./project.css";

type PinItem = ProjectDirectoryView["pins"][number];
export function useProjectCommands(project: string, slot: ProjectSlot) {
  const { data } = useDirectory(project);
  return commands(data, slot).map((c) => ({
    id: c.entry.installId + c.placement.command,
    label: c.placement.title,
    icon: <PluginIcon name={c.placement.icon} size={15} />,
    run: (context: ProjectCommand["context"]) => openCommand(project, { ...c, context }),
  }));
}
export function ComposerCommands({ project, text }: { project: string; text: () => string }) {
  const entries = useProjectCommands(project, "em.composer.actions");
  const locale = useUiLocale();
  if (!entries.length) return null;
  return (
    <>
      {entries.map((c) => (
        <button
          className="inp-icon-btn"
          type="button"
          key={c.id}
          lang={locale}
          aria-label={c.label}
          data-em-tooltip={c.label}
          onClick={() => c.run({ text: text() })}
        >
          {c.icon}
        </button>
      ))}
    </>
  );
}
export function ProjectDock({ project, openSession }: { project: string; openSession?: (id: string) => void }) {
  const { data } = useDirectory(project);
  const entries = commands(data, "em.project");
  const [open, set] = useState<ProjectCommand | PinItem | "menu">();
  useUiLocale();
  useEffect(() => {
    set(undefined);
    return subscribeOpen((p, c) => {
      if (p === project) set(c);
    });
  }, [project]);
  const close = () => set(undefined);
  const launch = open && open !== "menu" && "entry" in open ? open : undefined;
  const pin = open && open !== "menu" && "sessionId" in open
    ? data?.pins.find(p => p.id === open.id && p.sessionId === open.sessionId) ?? open
    : undefined;
  const submit = usePinnedSubmit(project, pin?.sessionId);
  const current =
    launch &&
    data?.entries.find(
      (e) => e.installId === launch.entry.installId && e.enabled && e.digest === launch.entry.digest,
    );
  return (
    <>
      {(entries.length > 0 || !!data?.pins.length) && (
        <button
          type="button"
          className="sb-foot-btn"
          aria-label={label("pages")}
          data-em-tooltip={label("pages")}
          onClick={() => set("menu")}
        >
          <Blocks size={17} />
        </button>
      )}
      {open && (
        <Modal onClose={close} tier="modal" overlayClassName="ep-cover">
          <section
            className={"ep ep-panel" + (open === "menu" ? " ep-small" : "")}
            role="dialog"
            aria-label={label("pages")}
          >
            <header>
              <strong>{launch?.placement.title ?? pin?.title ?? label("pages")}</strong>
              <button aria-label={label("close")} onClick={close}>
                <X size={17} />
              </button>
            </header>
            {open === "menu" && (
              <div className="ep-stack">
                {entries.map((e) => (
                  <button className="ep-link" key={e.entry.installId + e.placement.command} onClick={() => set(e)}>
                    <PluginIcon name={e.placement.icon} />
                    {e.placement.title}
                  </button>
                ))}
                {data?.pins.map((p) => (
                  <button className="ep-link" key={p.id} onClick={() => set(p)}>
                    <Pin size={16} />
                    {p.title}
                  </button>
                ))}
              </div>
            )}
            {pin && !submit && openSession && (
              <button className="ep-link" type="button" onClick={() => { close(); openSession(pin.sessionId); }}>
                <MessageSquare size={16} />{label("openSource")}
              </button>
            )}
            {pin && (
              <Card
                key={pin.sessionId + pin.id + pin.revision}
                onSubmit={submit && (async text => {
                  const sent = await submit(text);
                  if (sent) set(current => current === open ? undefined : current);
                  return sent;
                })}
                project={project}
                sessionId={pin.sessionId}
                uiId={pin.id}
                revision={pin.revision}
                fallback={pin.title}
                pinned
              />
            )}
            {launch &&
              (current ? (
                <Page
                  key={launch.entry.installId + launch.placement.command}
                  project={project}
                  command={launch}
                  close={close}
                />
              ) : (
                <p role="status">{label("stale")}</p>
              ))}
          </section>
        </Modal>
      )}
    </>
  );
}

function Page({ project, command, close }: { project: string; command: ProjectCommand; close: () => void }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const locale = useUiLocale(),
    dark = useThemeStore((s) => s.effective === "dark");
  const [source, show] = useState(""),
    [error, fail] = useState(""),
    [output, report] = useState("");
  const ready = useRef(false),
    last = useRef(0),
    id = useRef(crypto.randomUUID());
  const closeRef = useRef(close);
  closeRef.current = close;
  const context = command.context ?? {};
  const payload = { ref: packageRef(command.entry), command: command.placement.command };
  const post = (data: object) =>
    frame.current?.contentWindow?.postMessage({ channel: packageBridge, ...data }, "*");
  const init = () => post({ type: "init", context, dark, locale, online: true });
  useEffect(() => {
    let active = true,
      url = "";
    const release = () => {
      if (url) void request(project, { action: "release", url }).catch(() => {});
    };
    if (!command.placement.view) {
      void request(project, { ...payload, action: "invoke", requestId: id.current, input: context }).then(
        (r) => {
          if (active) report(JSON.stringify(r ?? null, null, 2));
        },
        (e) => {
          if (active) fail(String(e));
        },
      );
    } else
      void request<{ url: string }>(project, { action: "page", ...payload })
        .then((page) => {
          url = page.url;
          if (active) show(url);
          else release();
        })
        .catch((e) => {
          if (active) fail(String(e));
        });
    return () => {
      active = false;
      release();
    };
  }, [project, command]);
  useEffect(() => {
    let live = true;
    if (ready.current) init();
    const receive = async (e: MessageEvent) => {
      if (!e.source || e.source !== frame.current?.contentWindow || e.origin !== "null") return;
      const msg = parseGuest(e.data);
      if (msg?.type === "ready") {
        ready.current = true;
        init();
        return;
      }
      if (msg?.type === "close") {
        closeRef.current();
        return;
      }
      if (!ready.current || msg?.type !== "call" || msg.id <= last.current) return;
      last.current = msg.id;
      try {
        const value = await request(project, {
          ...payload,
          action: "invoke",
          requestId: crypto.randomUUID(),
          input: msg.input,
          operation: msg.operation,
        });
        if (live) post({ type: "result", id: msg.id, value });
      } catch (error) {
        if (live) post({ type: "result", id: msg.id, error: String(error) });
      }
    };
    window.addEventListener("message", receive);
    return () => {
      live = false;
      window.removeEventListener("message", receive);
    };
  }, [project, command, dark, locale]);
  if (error) return <p className="ep-error">{error}</p>;
  if (output) return <pre>{output}</pre>;
  return source ? (
    <iframe
      ref={frame}
      title={command.placement.title}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      src={source}
    />
  ) : (
    <p>{label("loading")}</p>
  );
}
