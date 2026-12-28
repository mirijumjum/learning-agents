// Files saved in the old encoding of Windows (Windows-1252, "ANSI"), as many old projects have. They are read and
// written back in it: nobody has to convert them. Every byte has a character, so what is not changed stays the same.

/** The characters of the bytes 0x80 to 0x9F; the others are those of Unicode. Five bytes have none, and keep their number. */
const SPECIAL = "€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ";
const BYTES = new Map([...SPECIAL].map((character, i) => [character, 0x80 + i]));

export interface Decoded {
  text: string;
  /** It is in the old encoding, not in UTF-8. */
  old: boolean;
}

/** Of the bytes that are not UTF-8, what a text cannot have: control characters, or hardly anything but special letters. */
const looksLikeText = (raw: Buffer) => {
  const special = raw.reduce((count, byte) => count + (byte >= 0x80 ? 1 : 0), 0);
  return special <= raw.length / 2 && !raw.some((byte) => byte < 32 && ![9, 10, 11, 12, 13, 26, 27].includes(byte));
};

/** The text of a file, or undefined if it is not text. */
export function decode(raw: Buffer): Decoded | undefined {
  const found = raw.includes(0) ? undefined : toText(raw);
  return found?.old && !looksLikeText(raw) ? undefined : found;
}

/** Bytes that are known to be text, in one encoding or the other. */
export function toText(raw: Buffer): Decoded {
  const text = raw.toString("utf8");
  if (Buffer.from(text, "utf8").equals(raw)) {
    return { text, old: false };
  }
  return { text: raw.toString("latin1").replace(/[\u0080-\u009f]/g, (c) => SPECIAL[c.charCodeAt(0) - 0x80]), old: true };
}

/** The bytes of a text. In the old encoding, it throws with the first character that does not exist there. */
export function encode(text: string, old: boolean): Buffer {
  if (!old) {
    return Buffer.from(text, "utf8");
  }
  const bytes = Buffer.alloc(text.length);
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    const byte = BYTES.get(text[i]) ?? (code < 0x80 || (code >= 0xa0 && code <= 0xff) ? code : undefined);
    if (byte === undefined) {
      throw new MissingCharacter(String.fromCodePoint(text.codePointAt(i)!));
    }
    bytes[i] = byte;
  }
  return bytes;
}

export class MissingCharacter extends Error {
  constructor(readonly character: string) {
    super(`"${character}" does not exist in Windows-1252`);
  }
}
