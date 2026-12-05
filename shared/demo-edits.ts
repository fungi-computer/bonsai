/** The demo seed and redesign proofs use one set of edits to the real koi source. */
export const seedEdits = {
  morel: [
    {
      kind: "replace",
      path: "src/pond.ts",
      before: '"#0b3d4f"',
      after: '"#164e63"',
    },
    {
      kind: "replace",
      path: "src/pond.ts",
      before: "ctx.fillRect(0, 0, pond.width, pond.height);",
      after:
        "ctx.fillRect(0, 0, pond.width, pond.height);\n  ctx.strokeStyle = '#ffffff18';\n  for (const pad of pond.pads) {\n    ctx.beginPath();\n    ctx.arc(pad.x, pad.y, 24 + (performance.now() / 80) % 32, 0, Math.PI * 2);\n    ctx.stroke();\n  }",
    },
    {
      kind: "append",
      path: "README.md",
      text: "\n## Morning water\nMorel added expanding ripples around the lily pads and a brighter water palette.\n",
    },
  ],
  chanterelle: [
    {
      kind: "replace",
      path: "src/fish.ts",
      before: "speed: 0.6 + Math.random() * 0.8",
      after: "speed: 0.4 + Math.random() * 0.6",
    },
    {
      kind: "replace",
      path: "src/main.ts",
      before: "const school = spawnFish(pond, 12);",
      after:
        "const school = spawnFish(pond, 12);\naddEventListener('resize', () => {\n  canvas.width = pond.width = innerWidth;\n  canvas.height = pond.height = innerHeight;\n});",
    },
    {
      kind: "replace",
      path: "README.md",
      before: "plain TypeScript with no framework.\n",
      after:
        "plain TypeScript with no framework.\n\n## A calmer school\nChanterelle slowed the koi and keeps the canvas fitted to the window.\n",
    },
  ],
  enoki: [
    {
      kind: "replace",
      path: "src/pond.ts",
      before: '"#0b3d4f"',
      after: '"#272640"',
    },
    {
      kind: "replace",
      path: "src/fish.ts",
      before: '"#f2994a"',
      after: '"#ffd166"',
    },
    {
      kind: "append",
      path: "README.md",
      text: "\n## Twilight experiment\nEnoki is exploring evening water and golden koi; the water palette needs a decision against Morel’s morning palette.\n",
    },
  ],
} as const;
