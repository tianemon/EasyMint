type Icon =
  | "more"
  | "expand"
  | "code"
  | "download"
  | "copy"
  | "done"
  | "collection"
  | "chevron"
  | "close"
  | "collapse";

export function AssetIcon({ name }: { name: Icon }) {
  const shapes = {
    chevron: <path d="m5.5 7.5 4.5 4.5 4.5-4.5" />,
    close: <path d="m5.5 5.5 9 9m0-9-9 9" />,
    collapse: <path d="m7.5 4.5 5.5 5.5-5.5 5.5" />,
    more: (
      <g fill="currentColor" stroke="none">
        <circle cx="4" cy="10" r="1.5" />
        <circle cx="10" cy="10" r="1.5" />
        <circle cx="16" cy="10" r="1.5" />
      </g>
    ),
    expand: <path d="M12 3h5v5m0-5-6 6M8 17H3v-5m0 5 6-6" />,
    code: <path d="m6 6-4 4 4 4m8-8 4 4-4 4m-3-11-2 14" />,
    download: <path d="M10 2v10m-4-4 4 4 4-4M3 13v3a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-3" />,
    copy: (
      <>
        <rect x="7" y="7" width="10" height="11" rx="2" />
        <path d="M13 7V4a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h3" />
      </>
    ),
    done: <path d="m3 10 4.5 4.5L17 5" />,
    collection: (
      <>
        <path d="m2 6 8-4 8 4-8 4z" />
        <path d="m2 10 8 4 8-4M2 14l8 4 8-4" />
      </>
    ),
  };
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 20 20"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {shapes[name]}
    </svg>
  );
}
