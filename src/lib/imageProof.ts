const MAX_RAW_FILE_BYTES = 15 * 1024 * 1024; // 15 MB raw input limit
const MAX_DATA_URL_CHARS = 950_000; // safely below server 1,000,000 char cap

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not read that image file. Try a JPG or PNG photo.'));
    img.src = src;
  });
}

function renderResizedJpeg(img: HTMLImageElement, maxDimension: number, quality: number): string {
  const scale = Math.min(1, maxDimension / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
  const width = Math.max(1, Math.round(img.naturalWidth * scale));
  const height = Math.max(1, Math.round(img.naturalHeight * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Image processing is not available in this browser.');
  }
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(img, 0, 0, width, height);
  return canvas.toDataURL('image/jpeg', quality);
}

/**
 * Validates and compresses a user-selected image file into a compact JPEG data URL
 * suitable for storing inside SQLite (~60-150 KB typical).
 */
export async function compressProofImage(file: File): Promise<{ dataUrl: string; approxKb: number }> {
  if (!file.type || !file.type.startsWith('image/')) {
    throw new Error('Please choose an image file (JPG, PNG, or WebP).');
  }
  if (file.size > MAX_RAW_FILE_BYTES) {
    throw new Error('Image is too large (over 15 MB). Please pick a smaller photo.');
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await loadImage(objectUrl);
    let dataUrl = renderResizedJpeg(img, 1200, 0.76);
    if (dataUrl.length > MAX_DATA_URL_CHARS) {
      dataUrl = renderResizedJpeg(img, 900, 0.62);
    }
    if (dataUrl.length > MAX_DATA_URL_CHARS) {
      dataUrl = renderResizedJpeg(img, 720, 0.55);
    }
    if (dataUrl.length > MAX_DATA_URL_CHARS) {
      throw new Error('Could not compress this photo small enough. Please try another photo.');
    }
    const approxBytes = Math.round((dataUrl.length * 3) / 4);
    return { dataUrl, approxKb: Math.max(1, Math.round(approxBytes / 1024)) };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
