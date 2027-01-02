/** Immutable Git objects in the shared read copies, whatever their size. */
import * as z from "zod";
import { READ_COPY_BYTES } from "./diff.js";
import type { BonsaiState } from "./state.js";

/**
 * JSON text has no control characters, so saving a slice of it as a JSON string
 * takes at most three bytes per UTF-16 unit. Sixteen bytes cover the quotes and
 * a surrogate pair cut at either end, which JSON escapes and restores.
 */
const PIECE_UNITS = Math.floor((READ_COPY_BYTES - 16) / 3);
/** Over 43 million units: more than one host answer can carry. */
const MAX_PIECES = 256;

const piece = z.string().min(1).max(PIECE_UNITS);
const manifest = z.strictObject({
  pieces: z.number().int().min(2).max(MAX_PIECES),
  units: z.number().int().positive(),
});

/**
 * Save an object in one row when it fits, and otherwise as several rows plus a
 * manifest. Every key must name immutable content: that is what lets rows
 * written by different deliveries stand beside each other.
 */
export function openImmutableCopy<T>(
  copies: BonsaiState["copies"],
  name: string,
  schema: z.ZodType<T>,
) {
  const whole = copies.open(name, schema);
  const manifests = copies.open(`${name}-manifest`, manifest);
  const pieces = copies.open(`${name}-piece`, piece);
  const pieceKey = (key: string, at: number) => JSON.stringify([key, at]);
  return {
    /** The saved object, or null when any row of it is missing. */
    read(key: string): T | null {
      const saved = whole.read(key);
      if (saved.kind === "ready") return saved.value;
      const listed = manifests.read(key);
      if (listed.kind !== "ready") return null;
      let text = "";
      for (let at = 0; at < listed.value.pieces; at += 1) {
        const part = pieces.read(pieceKey(key, at));
        if (part.kind !== "ready") return null;
        text += part.value;
      }
      if (text.length !== listed.value.units) return null;
      return schema.parse(JSON.parse(text));
    },
    /** An object past the piece bound is not saved; its reader still has it. */
    write(key: string, hash: string, value: T): void {
      const text = JSON.stringify(value);
      if (new TextEncoder().encode(text).byteLength <= READ_COPY_BYTES) {
        whole.write(key, hash, value);
        return;
      }
      const count = Math.ceil(text.length / PIECE_UNITS);
      if (count > MAX_PIECES) return;
      for (let at = 0; at < count; at += 1)
        pieces.write(
          pieceKey(key, at),
          hash,
          text.slice(at * PIECE_UNITS, (at + 1) * PIECE_UNITS),
        );
      manifests.write(key, hash, { pieces: count, units: text.length });
    },
  };
}
