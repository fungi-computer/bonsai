import type { Story, StoryDefault } from "@ladle/react";
import { ReadmeFrame } from "../../../packages/caps/workbench/readme-frame.js";
import { Repository } from "./repository-frame.js";
export default { title: "Bonsai" } satisfies StoryDefault;
export const ReadmeRepository: Story = () => (
  <ReadmeFrame>
    <Repository tab="activity" />
  </ReadmeFrame>
);
ReadmeRepository.meta = {
  mockDate: "2026-12-05T09:20:00Z",
  width: 1280,
  readme: {
    height: 800,
    ready: "[aria-label=Network]",
    files: [
      "apps/bonsai/docs/media/overview.png",
      "packages/oyster/docs/media/bonsai-koi-pond.png",
    ],
  },
};
export const ReadmePhone: Story = () => (
  <ReadmeFrame>
    <Repository tab="activity" />
  </ReadmeFrame>
);
ReadmePhone.meta = {
  mockDate: "2026-12-05T09:20:00Z",
  width: 390,
  readme: {
    height: 844,
    ready: "[aria-label=Network]",
    files: ["apps/bonsai/docs/media/overview-phone.png"],
  },
};
