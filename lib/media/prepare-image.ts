import { MAX_IMAGE_BYTES } from "@/lib/media/validation";

// Resize large phone photos before upload, keeping network and database costs bounded.
export async function prepareImage(file: File): Promise<Blob> {
  if (!["image/jpeg", "image/png", "image/gif"].includes(file.type)) throw new Error("Choose a JPEG, PNG, or GIF image.");
  if (file.size <= MAX_IMAGE_BYTES) return file;
  if (file.type === "image/gif") throw new Error("Choose a GIF up to 1 MB.");
  if (file.size > 20_000_000) throw new Error("Choose a photo up to 20 MB.");
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    if (image.naturalWidth * image.naturalHeight > 50_000_000) throw new Error("Choose a smaller photo.");
    const scale = Math.min(1, 1600 / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Could not prepare this photo.");
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.85, 0.7, 0.5]) {
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
      if (blob && blob.size <= MAX_IMAGE_BYTES) return blob;
    }
    throw new Error("Photo is still too large. Choose a smaller image.");
  } finally { URL.revokeObjectURL(url); }
}
