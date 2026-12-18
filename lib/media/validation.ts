export const MAX_IMAGE_BYTES = 1_000_000;
export const MAX_IMAGES = 3;

export function imageType(bytes: Uint8Array): string | null {
  if (bytes.length < 12) return null;
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "image/jpeg";
  if ([137,80,78,71,13,10,26,10].every((v, i) => bytes[i] === v)) return "image/png";
  const head = String.fromCharCode(...bytes.slice(0, 6));
  if (head === "GIF87a" || head === "GIF89a") return "image/gif";
  return null;
}

export async function readLimited(stream: ReadableStream<Uint8Array> | null, limit: number) {
  if (!stream) throw Object.assign(new Error("Missing image."), { status: 400 });
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw Object.assign(new Error("Image is too large."), { status: 413 });
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  return Buffer.concat(chunks);
}
