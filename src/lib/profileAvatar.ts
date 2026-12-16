// STEP 51-2: 프로필 사진 검증·정리 (서버 라우트와 클라이언트가 함께 쓰는 순수 함수, 외부 의존 없음)
// 확장자·MIME·실제 파일 구조를 모두 확인하고, 위치 정보 등이 담길 수 있는 메타데이터(EXIF·XMP·텍스트 청크)를 제거한 바이트만 저장한다.

export const AVATAR_MAX_BYTES = 2 * 1024 * 1024;
export const AVATAR_MAX_DIMENSION = 4096;

export type AvatarType = "jpg" | "png" | "webp";

export const AVATAR_MIME: Record<AvatarType, string> = {
  jpg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
};

const EXTENSION_TYPES: Record<string, AvatarType> = { jpg: "jpg", jpeg: "jpg", png: "png", webp: "webp" };

export const AVATAR_ACCEPT = "image/jpeg,image/png,image/webp";

export function avatarTypeFromFilename(name: string): AvatarType | null {
  if (!name || name.length > 255 || /[\\/\0]/.test(name)) return null;
  const dot = name.lastIndexOf(".");
  if (dot < 1) return null;
  return EXTENSION_TYPES[name.slice(dot + 1).toLowerCase()] ?? null;
}

export function avatarTypeFromMime(mime: string): AvatarType | null {
  const found = (Object.keys(AVATAR_MIME) as AvatarType[]).find((type) => AVATAR_MIME[type] === mime);
  return found ?? null;
}

// 서버가 만드는 저장 경로 형식: <회원 uuid>/avatar-<32 hex>.<jpg|png|webp>
export function isAvatarPathOf(path: unknown, userId: string): path is string {
  return (
    typeof path === "string" &&
    path.startsWith(`${userId}/`) &&
    /^[0-9a-f-]{36}\/avatar-[0-9a-f]{32}\.(jpg|png|webp)$/.test(path)
  );
}

export type SanitizedAvatar = { type: AvatarType; bytes: Uint8Array; width: number; height: number };

function ok(width: number, height: number) {
  return width >= 1 && height >= 1 && width <= AVATAR_MAX_DIMENSION && height <= AVATAR_MAX_DIMENSION;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

const be32 = (b: Uint8Array, i: number) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
const le32 = (b: Uint8Array, i: number) => (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0;
const ascii = (b: Uint8Array, i: number, n: number) => String.fromCharCode(...b.subarray(i, i + n));

function sanitizeJpeg(b: Uint8Array): SanitizedAvatar | null {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8 || b[2] !== 0xff) return null;
  const parts: Uint8Array[] = [b.subarray(0, 2)];
  let width = 0;
  let height = 0;
  let i = 2;
  let reachedScan = false;
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1];
    if (marker === 0xff) {
      i += 1;
      continue;
    }
    if (marker === 0x00 || marker === 0x01 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd8)) return null;
    const length = (b[i + 2] << 8) | b[i + 3];
    const end = i + 2 + length;
    if (length < 2 || end > b.length) return null;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (length < 8) return null;
      height = (b[i + 5] << 8) | b[i + 6];
      width = (b[i + 7] << 8) | b[i + 8];
    }
    if (marker === 0xda) {
      const eoi = (() => {
        for (let k = b.length - 2; k > end; k -= 1) if (b[k] === 0xff && b[k + 1] === 0xd9) return k + 2;
        return -1;
      })();
      if (eoi < 0) return null;
      parts.push(b.subarray(i, eoi));
      reachedScan = true;
      break;
    }
    // APP1(EXIF·XMP)·APP3~15·주석은 제거하고 JFIF(APP0)·ICC(APP2)·표 정의는 유지
    const dropped = marker === 0xe1 || (marker >= 0xe3 && marker <= 0xef) || marker === 0xfe;
    if (!dropped) parts.push(b.subarray(i, end));
    i = end;
  }
  if (!reachedScan || !ok(width, height)) return null;
  return { type: "jpg", bytes: concat(parts), width, height };
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const PNG_KEEP = new Set(["IHDR", "PLTE", "IDAT", "IEND", "tRNS", "gAMA", "cHRM", "sRGB", "iCCP", "sBIT", "bKGD", "hIST", "pHYs"]);

function sanitizePng(b: Uint8Array): SanitizedAvatar | null {
  if (b.length < 33 || !PNG_SIGNATURE.every((v, k) => b[k] === v)) return null;
  const parts: Uint8Array[] = [b.subarray(0, 8)];
  let i = 8;
  let first = true;
  let width = 0;
  let height = 0;
  let hasIdat = false;
  let ended = false;
  while (i + 12 <= b.length) {
    const length = be32(b, i);
    const type = ascii(b, i + 4, 4);
    const end = i + 12 + length;
    if (length > 0x7fffffff || end > b.length) return null;
    if (first) {
      if (type !== "IHDR" || length !== 13) return null;
      width = be32(b, i + 8);
      height = be32(b, i + 12);
      first = false;
    }
    if (type === "IDAT") hasIdat = true;
    if (PNG_KEEP.has(type)) parts.push(b.subarray(i, end));
    i = end;
    if (type === "IEND") {
      ended = true;
      break;
    }
  }
  if (!ended || !hasIdat || !ok(width, height)) return null;
  return { type: "png", bytes: concat(parts), width, height };
}

const WEBP_KEEP = new Set(["VP8X", "VP8 ", "VP8L", "ALPH", "ICCP", "ANIM", "ANMF"]);

function webpDimensions(type: string, d: Uint8Array): [number, number] | null {
  if (type === "VP8X" && d.length >= 10) {
    return [(d[4] | (d[5] << 8) | (d[6] << 16)) + 1, (d[7] | (d[8] << 8) | (d[9] << 16)) + 1];
  }
  if (type === "VP8 " && d.length >= 10 && d[3] === 0x9d && d[4] === 0x01 && d[5] === 0x2a) {
    return [(d[6] | (d[7] << 8)) & 0x3fff, (d[8] | (d[9] << 8)) & 0x3fff];
  }
  if (type === "VP8L" && d.length >= 5 && d[0] === 0x2f) {
    const bits = (d[1] | (d[2] << 8) | (d[3] << 16) | (d[4] << 24)) >>> 0;
    return [(bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1];
  }
  return null;
}

function sanitizeWebp(b: Uint8Array): SanitizedAvatar | null {
  if (b.length < 20 || ascii(b, 0, 4) !== "RIFF" || ascii(b, 8, 4) !== "WEBP") return null;
  const total = 8 + le32(b, 4);
  if (total < 20 || total > b.length) return null;
  const chunks: Uint8Array[] = [];
  let canvas: [number, number] | null = null;
  let image: [number, number] | null = null;
  let hasImage = false;
  let i = 12;
  while (i + 8 <= total) {
    const type = ascii(b, i, 4);
    const size = le32(b, i + 4);
    const padded = size + (size % 2);
    const end = i + 8 + padded;
    if (end > total) return null;
    const data = b.subarray(i + 8, i + 8 + size);
    if (WEBP_KEEP.has(type)) {
      const dims = webpDimensions(type, data);
      if (type === "VP8X") canvas = dims;
      else if (dims && !image) image = dims;
      if (type === "VP8 " || type === "VP8L" || type === "ANMF") hasImage = true;
      if (type === "VP8X") {
        const fixed = b.slice(i, end);
        fixed[8] &= ~0x0c; // EXIF(0x08)·XMP(0x04) 플래그 해제
        chunks.push(fixed);
      } else {
        chunks.push(b.subarray(i, end));
      }
    }
    i = end;
  }
  const dims = canvas ?? image;
  if (!hasImage || !dims || !ok(dims[0], dims[1])) return null;
  const body = concat(chunks);
  const header = new Uint8Array(12);
  header.set([0x52, 0x49, 0x46, 0x46], 0);
  const riffSize = body.length + 4;
  header.set([riffSize & 0xff, (riffSize >>> 8) & 0xff, (riffSize >>> 16) & 0xff, (riffSize >>> 24) & 0xff], 4);
  header.set([0x57, 0x45, 0x42, 0x50], 8);
  return { type: "webp", bytes: concat([header, body]), width: dims[0], height: dims[1] };
}

// 실제 형식 구조가 올바르고 크기 제한을 지키면 메타데이터를 제거한 이미지를 돌려주고, 아니면 null.
// 댓글 사진처럼 다른 용도는 maxBytes 로 용량 한도만 바꿔 같은 정리 로직을 쓴다.
export function sanitizeAvatarImage(input: Uint8Array, maxBytes: number = AVATAR_MAX_BYTES): SanitizedAvatar | null {
  if (input.length < 1 || input.length > maxBytes) return null;
  try {
    return sanitizeJpeg(input) ?? sanitizePng(input) ?? sanitizeWebp(input);
  } catch {
    return null;
  }
}
