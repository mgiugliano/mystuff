export interface CompressedImagePayload {
  base64: string;
  dataUrl: string;
  mimeType: string;
  originalName: string;
}

export async function compressImageFile(
  file: File,
  maxEdge = 1600,
  quality = 0.82
): Promise<CompressedImagePayload> {
  const bitmapUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = (e) => reject(e);
      el.src = bitmapUrl;
    });

    let { width, height } = img;
    if (width > maxEdge || height > maxEdge) {
      if (width >= height) {
        height = Math.round((height * maxEdge) / width);
        width = maxEdge;
      } else {
        width = Math.round((width * maxEdge) / height);
        height = maxEdge;
      }
    }

    const canvas = document.createElement('canvas');
    try {
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Canvas 2D unavailable');
      ctx.drawImage(img, 0, 0, width, height);

      let mimeType = 'image/webp';
      let dataUrl = canvas.toDataURL(mimeType, quality);
      if (!dataUrl.startsWith('data:image/webp')) {
        mimeType = 'image/jpeg';
        dataUrl = canvas.toDataURL(mimeType, quality);
      }

      const base64 = dataUrl.replace(/^data:[^;]+;base64,/, '');
      const ext = mimeType === 'image/webp' ? '.webp' : '.jpg';
      const cleanBase = file.name.replace(/\.[^.]+$/, '') || 'photo';

      return {
        base64,
        dataUrl,
        mimeType,
        originalName: `${cleanBase}${ext}`,
      };
    } finally {
      // Crucial for Safari / WebKit: zeroing canvas dimensions immediately frees
      // the GPU/IOSurface backing store so bulk photo imports never hit WebKit's ~224MB canvas cap!
      canvas.width = 0;
      canvas.height = 0;
    }
  } finally {
    URL.revokeObjectURL(bitmapUrl);
  }
}

const IMAGE_EXT_REGEX = /\.(jpe?g|png|webp|gif|heic|heif|bmp|tiff?|avif)$/i;

export function isLikelyImageFile(file: File): boolean {
  if (file.type && file.type.startsWith('image/')) return true;
  return IMAGE_EXT_REGEX.test(file.name || '');
}

export async function fileToBase64Payload(file: File): Promise<{
  base64: string;
  mimeType: string;
  originalName: string;
}> {
  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return {
    base64: btoa(binary),
    mimeType: file.type || 'application/octet-stream',
    originalName: file.name,
  };
}
