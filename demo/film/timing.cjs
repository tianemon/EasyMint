// Assign time to the keystrokes, rather than stretching a finished input frame.
// New lines and punctuation buy reading time. Digits entered together land faster.
function type(value, start, end) {
  let total = 0;
  const samples = Array.from(value, (ch, i) => {
    const pause =
      ch === "\n"
        ? 2.65
        : /[，。！]/.test(ch)
          ? 1.68
          : ch === " "
            ? 0.52
            : /[0-9]/.test(ch)
              ? 0.85
              : 1;
    const stroke = 1 + 0.19 * Math.sin(i * 2.32) + 0.08 * Math.cos(i * 0.69);
    total += stroke * pause;
    return total;
  });
  return samples.map((w) => start + ((end - start) * w) / total);
}

module.exports = { type };
