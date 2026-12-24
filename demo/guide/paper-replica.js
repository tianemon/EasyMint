// The public tour discards local drafts on reload, like the other sample stores.
export function localPages() {
  const parts = new Map();
  let state;
  return {
    async load() {
      return state;
    },
    async save(next) {
      state = next;
      return true;
    },
    async readPart(id, offset) {
      return parts.get(id + "/" + offset);
    },
    async writePart(id, offset, bytes) {
      parts.set(id + "/" + offset, bytes);
    },
  };
}
