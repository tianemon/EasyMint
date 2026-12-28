export { default } from "./Workspace";
import "./desktop.css";

// Keep each extension's desktop layout in the lazy workspace chunk.
import.meta.glob("../../../../extensions/*/renderer/desktop.css", { eager: true });
