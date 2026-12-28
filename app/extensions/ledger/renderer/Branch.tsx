export function Branch() {
  return (
    <svg viewBox="0 0 154 133" width="100%" style={{ display: "block" }} aria-hidden="true">
      <g fill="none" stroke="#706845" strokeWidth="2.5" strokeLinecap="round">
        <path d="M8 119Q40 52 138 32M32 86Q65 56 63 16M75 55Q96 55 114 95" />
      </g>
      {(
        [
          [19, 103, 201, 1],
          [41, 74, 229, 0.85],
          [52, 60, 292, 1],
          [77, 54, 318, 0.94],
          [106, 42, 352, 0.82],
          [92, 63, 27, 0.94],
          [59, 64, 85, 0.83],
          [28, 91, 10, 1.27],
        ] as const
      ).map(([x, y, a, s], i) => (
        <g key={i} transform={"translate(" + x + " " + y + ") rotate(" + a + ") scale(" + s + ")"}>
          <path d="M0 0Q19-28 50-6Q24 19 0 0" fill={["#507553", "#8c9c58", "#688856", "#90a86d"][i % 4]} />
          <path stroke="#ffe2a0" opacity=".76" d="M1 0Q23-5 42-5" />
        </g>
      ))}
      <g>
        <circle cx="98" cy="95" r="29" fill="#eb862f" />
        <circle cx="123" cy="87" r="22" fill="#f4ad43" />
        <path fill="#517645" d="M109 70q-6-23-31-19 11 23 31 19m10-4q9-16 29-8-11 12-29 8" />
        <path stroke="#ffda81" d="M84 79l-3 4m4 2-3 5m37-14 5-2" strokeWidth="3.8" strokeLinecap="round" />
      </g>
      {(
        [
          [51, 27],
          [40, 105],
          [131, 43],
        ] as const
      ).map(([x, y], i) => (
        <g key={i} transform={"translate(" + x + " " + y + ")"}>
          {Array.from({ length: 7 }, (_, j) => (
            <ellipse key={j} transform={"rotate(" + (j * 360) / 7 + ")"} cy="-7" rx="3.9" ry="7" fill="#fff9e2" />
          ))}
          <circle r="4.2" fill="#d9962a" />
        </g>
      ))}
    </svg>
  );
}
