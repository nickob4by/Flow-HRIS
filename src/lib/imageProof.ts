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

export interface PunchWatermarkOptions {
  employeeName: string;
  branchName: string;
  actionLabel: string;
  timestampPht: string;
  mirror?: boolean;
}

/**
 * Captures the current live video frame, burns a tamper-evident footer watermark
 * (action, employee, branch, PHT timestamp), and compresses to a compact JPEG data URL.
 */
export function captureWatermarkedVideoFrame(
  video: HTMLVideoElement,
  opts: PunchWatermarkOptions
): { dataUrl: string; approxKb: number } {
  const srcW = video.videoWidth;
  const srcH = video.videoHeight;
  if (!srcW || !srcH) {
    throw new Error('Camera is not ready yet. Please wait a moment and try again.');
  }

  const renderAt = (maxDim: number, quality: number): string => {
    const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
    const width = Math.max(1, Math.round(srcW * scale));
    const height = Math.max(1, Math.round(srcH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Image capture is not available in this browser.');
    }

    ctx.save();
    if (opts.mirror) {
      ctx.translate(width, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(video, 0, 0, width, height);
    ctx.restore();

    // Burn clean dark footer gradient with metadata watermark
    const barH = Math.max(58, Math.round(height * 0.14));
    const grad = ctx.createLinearGradient(0, height - barH - 18, 0, height);
    grad.addColorStop(0, 'rgba(0, 0, 0, 0)');
    grad.addColorStop(0.35, 'rgba(0, 0, 0, 0.72)');
    grad.addColorStop(1, 'rgba(0, 0, 0, 0.90)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, height - barH - 18, width, barH + 18);

    const padX = Math.max(14, Math.round(width * 0.028));
    const mainFont = Math.max(13, Math.round(width * 0.026));
    const subFont = Math.max(11, Math.round(width * 0.02));

    ctx.textBaseline = 'bottom';
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `700 ${mainFont}px system-ui, -apple-system, Segoe UI, sans-serif`;
    const topLineY = height - Math.round(barH * 0.44);
    const leftTop = `${opts.actionLabel.toUpperCase()}  ·  ${opts.employeeName}`;
    ctx.fillText(leftTop, padX, topLineY, width - padX * 2);

    ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
    ctx.font = `500 ${subFont}px ui-monospace, SFMono-Regular, Menlo, monospace`;
    const bottomLineY = height - Math.round(barH * 0.14);
    const branchPart = opts.branchName ? `${opts.branchName}  ·  ` : '';
    ctx.fillText(`${branchPart}${opts.timestampPht}`, padX, bottomLineY, width - padX * 2);

    return canvas.toDataURL('image/jpeg', quality);
  };

  let dataUrl = renderAt(960, 0.78);
  if (dataUrl.length > MAX_DATA_URL_CHARS) {
    dataUrl = renderAt(760, 0.65);
  }
  if (dataUrl.length > MAX_DATA_URL_CHARS) {
    dataUrl = renderAt(640, 0.55);
  }
  const approxBytes = Math.round((dataUrl.length * 3) / 4);
  return { dataUrl, approxKb: Math.max(1, Math.round(approxBytes / 1024)) };
}
