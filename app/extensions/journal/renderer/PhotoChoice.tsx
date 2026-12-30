import { useEffect, useRef, useState } from "react";
import { ImagePlus, Undo2 } from "lucide-react";
import { Btn, usePaper } from "../../../renderer/src/components/paper/common";

export const photoTypes = "image/png,image/jpeg,image/webp,image/gif,image/avif";
export async function inspectPhoto(file: File, url: string) {
  if (!photoTypes.split(",").includes(file.type.toLowerCase())) throw Error("image");
  const image = new Image();
  image.src = url;
  await image.decode();
  return image;
}

// Local preview only. A cancelled layout or layer edit never uploads the photo.
export function usePhotoChoice() {
  const { words: w } = usePaper();
  const input = useRef<HTMLInputElement>(null);
  const [selection, setSelection] = useState<{ file: File; url: string }>();
  const [busy, setBusy] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const ticket = useRef(0);
  useEffect(
    () => () => {
      ++ticket.current;
    },
    [],
  );
  useEffect(
    () => () => {
      if (selection) URL.revokeObjectURL(selection.url);
    },
    [selection],
  );
  async function choose(file: File) {
    const seq = ++ticket.current;
    const url = URL.createObjectURL(file);
    setBusy(true);
    setInvalid(false);
    try {
      await inspectPhoto(file, url);
      if (ticket.current === seq) setSelection({ file, url });
      else URL.revokeObjectURL(url);
    } catch {
      URL.revokeObjectURL(url);
      if (ticket.current === seq) setInvalid(true);
    } finally {
      if (ticket.current === seq) setBusy(false);
    }
  }
  function reset() {
    ++ticket.current;
    setSelection(undefined);
    setInvalid(false);
    setBusy(false);
  }
  const control = (
    <div className="pp-row journal-photo-choice">
      <input
        hidden
        type="file"
        ref={input}
        accept={photoTypes}
        onChange={(e) => {
          const file = e.currentTarget.files?.[0];
          e.currentTarget.value = "";
          if (file) void choose(file);
        }}
      />
      <Btn icon={ImagePlus} label={w.life.usePhoto} disabled={busy} onClick={() => input.current?.click()}>
        {busy ? w.loadingAsset : w.life.usePhoto}
      </Btn>
      {selection && <Btn icon={Undo2} label={w.life.resetArt} onClick={reset} />}
      {invalid && <small role="alert">{w.life.invalidPhoto}</small>}
    </div>
  );
  return { selection, control, busy, reset };
}
