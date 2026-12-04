/** Capture the files before the native paste event releases its DataTransfer. */
export function clipboardFiles(data: DataTransfer): File[] {
  const files: File[] = [];
  for (const item of Array.from(data.items ?? [])) {
    if (item.kind !== "file") continue;
    const file = item.getAsFile();
    if (!file) continue;
    files.push(!file.type && item.type
      ? new File([file], file.name, { type: item.type, lastModified: file.lastModified })
      : file);
  }
  return files.length ? files : Array.from(data.files ?? []);
}
