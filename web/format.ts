/** Small presentation helpers shared by Bonsai's views. */

import { isMemberId } from "../shared/actors.js";

const AGENT_COLOR = /^c[0-7]$/u;

/** An agent's palette slot as a CSS colour; unknown agents read as neutral ink. */
export function agentColor(slot: string | undefined): string {
  return slot !== undefined && AGENT_COLOR.test(slot)
    ? `var(--bonsai-agent-${slot})`
    : "var(--stipe-fg-muted)";
}

export function shortHash(hash: string): string {
  return hash.slice(0, 7);
}

/**
 * The one way Bonsai shows who did something. The host gives Bonsai a member
 * id and no name, so the current member reads "You" and any other member
 * reads "A member". Agents and other readable names are shown as they are.
 * Never render a raw `tenant_` or `member_` id.
 */
export function actorLabel(name: string, you = false): string {
  if (you) return "You";
  return isMemberId(name) ? "A member" : name;
}

export function firstLine(message: string): string {
  return message.split("\n")[0] ?? "";
}

export function formatBytes(size: number): string {
  if (size < 1024) return `${String(size)} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}
