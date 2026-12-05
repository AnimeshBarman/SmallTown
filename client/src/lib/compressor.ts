function isHeicOrHeif(file: File) {
  return /image\/hei[cf]/i.test(file.type) || /\.(heic|heif)$/i.test(file.name);
}

async function getBrowserReadableImage(file: File): Promise<Blob> {
  if (!isHeicOrHeif(file)) return file;

  try {
    const { default: convertHeic } = await import("heic2any");
    const converted = await convertHeic({
      blob: file,
      toType: "image/jpeg",
      quality: 0.9,
    });
    const image = Array.isArray(converted) ? converted[0] : converted;
    if (!image) throw new Error("HEIC conversion returned no image.");
    return image;
  } catch (error: unknown) {
    throw new Error(
      `Could not read "${file.name}" as an iPhone photo. Please try exporting it as JPEG.`,
      { cause: error }
    );
  }
}

export const processAndCompressImage = async (file: File): Promise<File> => {
  const MAX_INPUT_SIZE = 9 * 1024 * 1024; // 9MB limit on raw upload
  const TARGET_MAX_WIDTH = 1200;
  const isHeif = isHeicOrHeif(file);

  // Guardrail 1: Hard reject oversized raw files to protect client RAM
  if (file.size > MAX_INPUT_SIZE) {
    throw new Error(`File "${file.name}" exceeds 9MB limit. Please choose a smaller photo.`);
  }

  // Guardrail 2: Ensure file is an image type
  if (!file.type.startsWith("image/") && !isHeif) {
    throw new Error(`File "${file.name}" is not a valid image file.`);
  }

  const browserReadableImage = await getBrowserReadableImage(file);
  const imageUrl = URL.createObjectURL(browserReadableImage);

  return new Promise((resolve, reject) => {
    const img = new Image();

    img.onload = () => {
      URL.revokeObjectURL(imageUrl);
      const canvas = document.createElement("canvas");
      let width = img.width;
      let height = img.height;

      if (width > TARGET_MAX_WIDTH) {
        height = Math.round((height * TARGET_MAX_WIDTH) / width);
        width = TARGET_MAX_WIDTH;
      }

      canvas.width = width;
      canvas.height = height;

      const ctx = canvas.getContext("2d");
      if (!ctx) return reject(new Error("Failed to get 2D canvas context"));

      ctx.drawImage(img, 0, 0, width, height);

      canvas.toBlob(
        (blob) => {
          if (!blob) return reject(new Error("Canvas compression failed"));

          const compressedFile = new File(
            [blob],
            `${file.name.replace(/\.[^/.]+$/, "")}.webp`,
            { type: "image/webp", lastModified: Date.now() }
          );

          if (compressedFile.size > 2 * 1024 * 1024) {
            return reject(new Error("Compressed image still exceeds 2MB backend limit. Try a smaller image."));
          }

          resolve(compressedFile);
        },
        "image/webp",
        0.8
      );
    };

    img.onerror = () => {
      URL.revokeObjectURL(imageUrl);
      reject(new Error("Failed to load image file."));
    };

    img.src = imageUrl;
  });
};