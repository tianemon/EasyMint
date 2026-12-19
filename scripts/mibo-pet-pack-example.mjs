// Authoring only: node scripts/mibo-pet-pack-example.mjs > hello.json
// The desktop accepts the generated data, never this program.
const greet = (side, intensity) => ({
  id: "hello_" + side,
  steps: [
    {action: "glance", target: side, durationMs: 380},
    {action: "wave", side, intensity, durationMs: 780, repeat: 2, parallel: [
      {action: "blink", side}, {action: "smile", intensity: 0.7}
    ]},
    {action: "bow", durationMs: 720, intensity: 0.5}
  ]
});
const clips = ["left", "right"].map((side,i) => greet(side, 0.6 + 0.3 * i));
process.stdout.write(JSON.stringify({version: 1, id: "hello", release: 1, clips}, null, 2) + "\n");
