import { api, ApiError } from "@/lib/api";
import type { Row } from "@/lib/types";

export const CNIC_PATTERN = /^\d{5}-\d{7}-\d$/;
export const CNIC_HTML_PATTERN = "\\d{5}-\\d{7}-\\d";
export const CNIC_ERROR_MESSAGE = "Enter a 13-digit Pakistani CNIC (e.g. 35202-1234567-1).";

const ALLOWED_IMAGE_MIME = new Set(["image/jpeg", "image/png", "image/webp"]);
const VALID_DATA_URL_RE = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/;
const MAX_RAW_FILE_BYTES = 20 * 1024 * 1024;
const DEFAULT_MAX_WIDTH = 1200;
const DEFAULT_MAX_HEIGHT = 1200;
const DEFAULT_MAX_CHARS = 650_000;

/**
 * Strips non-digits, caps at 13 digits, and formats progressively as XXXXX-XXXXXXX-X.
 */
export function formatPakCnic(raw: string): string {
  const digits = String(raw ?? "").replace(/\D/g, "").slice(0, 13);
  if (digits.length <= 5) return digits;
  if (digits.length <= 12) return `${digits.slice(0, 5)}-${digits.slice(5)}`;
  return `${digits.slice(0, 5)}-${digits.slice(5, 12)}-${digits.slice(12)}`;
}

/**
 * Returns true for empty/whitespace (optional) or a full XXXXX-XXXXXXX-X Pakistani CNIC.
 */
export function isValidPakCnic(value: string): boolean {
  const trimmed = String(value ?? "").trim();
  if (!trimmed) return true;
  return CNIC_PATTERN.test(trimmed);
}

export function isMaskedCnic(value: string): boolean {
  return String(value ?? "").includes("*");
}

export interface CompressImageOptions {
  maxWidth?: number;
  maxHeight?: number;
  maxBytes?: number;
}

async function decodeImageSource(file: File): Promise<{
  width: number;
  height: number;
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void;
  cleanup: () => void;
}> {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file);
      return {
        width: bitmap.width,
        height: bitmap.height,
        draw: (ctx, w, h) => ctx.drawImage(bitmap, 0, 0, w, h),
        cleanup: () => bitmap.close(),
      };
    } catch {
      // Fall back to HTMLImageElement below.
    }
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Could not read this image file. Please try another JPEG, PNG, or WebP file."));
      el.src = objectUrl;
    });
    return {
      width: img.naturalWidth || img.width,
      height: img.naturalHeight || img.height,
      draw: (ctx, w, h) => ctx.drawImage(img, 0, 0, w, h),
      cleanup: () => URL.revokeObjectURL(objectUrl),
    };
  } catch (err) {
    URL.revokeObjectURL(objectUrl);
    throw err;
  }
}

/**
 * Validates MIME type, downscales onto a canvas, and compresses to a base64 data URL
 * (WebP preferred, JPEG fallback) within the maxChars limit (default 650,000 chars).
 */
export async function compressImageToDataUrl(
  file: File,
  options: CompressImageOptions = {},
): Promise<string> {
  if (!file || !ALLOWED_IMAGE_MIME.has(file.type)) {
    throw new Error("Unsupported file type. Please upload a JPEG, PNG, or WebP image.");
  }
  if (file.size > MAX_RAW_FILE_BYTES) {
    throw new Error("Image file is too large (max 20 MB). Please choose a smaller image.");
  }

  const maxWidth = options.maxWidth ?? DEFAULT_MAX_WIDTH;
  const maxHeight = options.maxHeight ?? DEFAULT_MAX_HEIGHT;
  const maxChars = options.maxBytes ?? DEFAULT_MAX_CHARS;

  const source = await decodeImageSource(file);
  try {
    if (!source.width || !source.height) {
      throw new Error("Invalid image dimensions.");
    }

    const baseRatio = Math.min(1, maxWidth / source.width, maxHeight / source.height);
    const scaleSteps = [1, 0.78, 0.6, 0.45];
    const qualities = [0.85, 0.75, 0.65, 0.55, 0.45, 0.35];

    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("Your browser could not initialize image compression.");
    }

    for (const scale of scaleSteps) {
      const targetW = Math.max(1, Math.round(source.width * baseRatio * scale));
      const targetH = Math.max(1, Math.round(source.height * baseRatio * scale));
      canvas.width = targetW;
      canvas.height = targetH;

      // Try WebP first, then JPEG (filling white background for JPEG transparency safety).
      for (const mime of ["image/webp", "image/jpeg"] as const) {
        ctx.clearRect(0, 0, targetW, targetH);
        if (mime === "image/jpeg") {
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(0, 0, targetW, targetH);
        }
        source.draw(ctx, targetW, targetH);

        for (const quality of qualities) {
          const dataUrl = canvas.toDataURL(mime, quality);
          if (!dataUrl.startsWith(`data:${mime};base64,`)) {
            // Browser does not support encoding this MIME (e.g. WebP); skip to next format.
            break;
          }
          if (dataUrl.length <= maxChars && VALID_DATA_URL_RE.test(dataUrl)) {
            return dataUrl;
          }
        }
      }
    }

    throw new Error("Image is still too large after compression. Please upload a smaller or lower-resolution photo.");
  } finally {
    source.cleanup();
  }
}

export interface CnicImagesPayload {
  version: number;
  cnic_front_image?: string;
  cnic_back_image?: string;
}

type ApiWithCnic = typeof api & {
  updateCustomerCnicImages?: (id: string, body: CnicImagesPayload) => Promise<Row>;
};

export async function saveCustomerCnicImages(id: string, body: CnicImagesPayload): Promise<Row> {
  const fn = (api as ApiWithCnic).updateCustomerCnicImages;
  if (typeof fn === "function") {
    return fn(id, body);
  }
  let response: Response;
  try {
    response = await fetch(`/functions/v1/app/api/customers/${id}/cnic-images`, {
      method: "PUT",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new ApiError("network_error", 0, undefined, true);
  }
  let parsed: any;
  try {
    parsed = await response.json();
  } catch {
    throw new ApiError("invalid_response", response.status, undefined, true);
  }
  if (!response.ok) {
    const code = typeof parsed?.error === "string" ? parsed.error : "request_failed";
    const field = typeof parsed?.field === "string" ? parsed.field : undefined;
    if (response.status === 401 && code === "login_required") {
      window.dispatchEvent(new CustomEvent("app:unauthorized"));
    }
    throw new ApiError(code, response.status, field, response.status >= 500 || response.status === 408);
  }
  return parsed as Row;
}
