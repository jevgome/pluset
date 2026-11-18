// Minimal ZIP reader (stored and deflated entries), enough for Office files (.docx,
// .pptx). Uses the browser's DecompressionStream, so no dependency.

export interface ZipArchive {
  names: string[];
  bytes(name: string): Promise<Uint8Array<ArrayBuffer> | null>;
  text(name: string): Promise<string | null>;
}

export function readZip(buf: ArrayBuffer): ZipArchive | null {
  const bytes = new Uint8Array(buf);
  const v = new DataView(buf);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65_557); i--) {
    if (v.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return null;
  const count = v.getUint16(eocd + 10, true);
  let p = v.getUint32(eocd + 16, true);
  const dec = new TextDecoder();
  const entries = new Map<string, { method: number; size: number; local: number }>();
  for (let n = 0; n < count && p + 46 <= bytes.length; n++) {
    if (v.getUint32(p, true) !== 0x02014b50) return null;
    const nameLen = v.getUint16(p + 28, true);
    entries.set(dec.decode(bytes.subarray(p + 46, p + 46 + nameLen)), {
      method: v.getUint16(p + 10, true),
      size: v.getUint32(p + 20, true),
      local: v.getUint32(p + 42, true),
    });
    p += 46 + nameLen + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
  }
  const read = async (name: string): Promise<Uint8Array<ArrayBuffer> | null> => {
    const e = entries.get(name);
    if (!e) return null;
    const start = e.local + 30 + v.getUint16(e.local + 26, true) + v.getUint16(e.local + 28, true);
    const data = bytes.slice(start, start + e.size);
    if (e.method === 0) return data;
    if (e.method !== 8) return null;
    const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  };
  return {
    names: [...entries.keys()],
    bytes: read,
    text: async (name) => {
      const b = await read(name);
      return b ? dec.decode(b) : null;
    },
  };
}

/** Reads one file out of a ZIP archive as text, or null if it isn't there. */
export async function zipEntryText(buf: ArrayBuffer, name: string): Promise<string | null> {
  return (await readZip(buf)?.text(name)) ?? null;
}
