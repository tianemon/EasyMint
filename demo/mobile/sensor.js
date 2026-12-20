// No device camera. Supply a test scan to the original scanner's event handler.
import { useEffect, useRef } from "react";
import { sampleCode } from "./fixture";
export function useCameraPermissions() {
  return [{ granted: true }, () => {}];
}
export function CameraView({ onBarcodeScanned }) {
  const callback = useRef(onBarcodeScanned);
  useEffect(() => {
    const handle = setTimeout(
      () => callback.current({ data: sampleCode() }),
      850,
    );
    return () => clearTimeout(handle);
  }, []);
  return null;
}
