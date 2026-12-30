/**
 * Zero-dependency image metadata stripper for JPEG, PNG, and WebP.
 *
 * Strips EXIF, XMP, IPTC, Photoshop APP13, JPEG COM comments, and PNG text/time
 * ancillary chunks so embedded camera/software filenames, disk paths, or GPS
 * coordinates never leak in remote preview responses.
 *
 * Fails safe: malformed or unrecognized buffers are returned unchanged.
 */

function stripJpegMetadata(buf: Buffer): Buffer {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return buf;

  const parts: Buffer[] = [buf.subarray(0, 2)]; // SOI
  let off = 2;
  let stripped = false;

  while (off < buf.length) {
    if (buf[off] !== 0xff) {
      // Unexpected byte before SOS — abort safely to avoid corrupting stream
      return buf;
    }
    const markerStart = off;
    while (off < buf.length && buf[off] === 0xff) off++;
    if (off >= buf.length) break;

    const marker = buf[off++];

    // Standalone markers without a length field
    if (marker === 0xd9) {
      // EOI
      parts.push(buf.subarray(markerStart, off));
      break;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      parts.push(buf.subarray(markerStart, off));
      continue;
    }

    // Start of Scan: copy remaining entropy-coded image data verbatim
    if (marker === 0xda) {
      parts.push(buf.subarray(markerStart));
      break;
    }

    if (off + 2 > buf.length) return buf;
    const segLen = buf.readUInt16BE(off);
    if (segLen < 2 || off + segLen > buf.length) return buf;

    const segEnd = off + segLen;

    // Drop APP1 (Exif/XMP), APP2..APP13 (ICC/IPTC/Photoshop/etc.), APP15, and COM (comments)
    const shouldDrop =
      (marker >= 0xe1 && marker <= 0xed) ||
      marker === 0xef ||
      marker === 0xfe;

    if (shouldDrop) {
      stripped = true;
    } else {
      parts.push(buf.subarray(markerStart, segEnd));
    }

    off = segEnd;
  }

  return stripped ? Buffer.concat(parts) : buf;
}

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_DROP_CHUNKS = new Set(['eXIf', 'tEXt', 'iTXt', 'zTXt', 'tIME', 'iCCP']);

function stripPngMetadata(buf: Buffer): Buffer {
  if (buf.length < 16 || !buf.subarray(0, 8).equals(PNG_SIG)) return buf;

  const parts: Buffer[] = [buf.subarray(0, 8)];
  let off = 8;
  let stripped = false;

  while (off + 12 <= buf.length) {
    const dataLen = buf.readUInt32BE(off);
    const chunkEnd = off + 12 + dataLen;
    if (chunkEnd > buf.length) return buf;

    const type = buf.toString('ascii', off + 4, off + 8);
    if (PNG_DROP_CHUNKS.has(type)) {
      stripped = true;
    } else {
      parts.push(buf.subarray(off, chunkEnd));
    }

    off = chunkEnd;
    if (type === 'IEND') break;
  }

  return stripped ? Buffer.concat(parts) : buf;
}

const WEBP_DROP_CHUNKS = new Set(['EXIF', 'XMP ', 'ICCP']);

function stripWebpMetadata(buf: Buffer): Buffer {
  if (
    buf.length < 12 ||
    buf.toString('ascii', 0, 4) !== 'RIFF' ||
    buf.toString('ascii', 8, 12) !== 'WEBP'
  ) {
    return buf;
  }

  const chunks: Buffer[] = [];
  let off = 12;
  let stripped = false;
  let hasExif = false;
  let hasXmp = false;
  let hasIcc = false;

  while (off + 8 <= buf.length) {
    const fourcc = buf.toString('ascii', off, off + 4);
    const chunkSize = buf.readUInt32LE(off + 4);
    const paddedSize = chunkSize + (chunkSize & 1);
    const chunkEnd = off + 8 + paddedSize;
    if (chunkEnd > buf.length) return buf;

    if (WEBP_DROP_CHUNKS.has(fourcc)) {
      stripped = true;
      if (fourcc === 'EXIF') hasExif = true;
      if (fourcc === 'XMP ') hasXmp = true;
      if (fourcc === 'ICCP') hasIcc = true;
    } else {
      chunks.push(Buffer.from(buf.subarray(off, chunkEnd)));
    }
    off = chunkEnd;
  }

  if (!stripped) return buf;

  // Clear corresponding feature bits in VP8X chunk if present
  if (chunks.length > 0 && chunks[0].toString('ascii', 0, 4) === 'VP8X' && chunks[0].length >= 12) {
    let flags = chunks[0][8];
    if (hasIcc) flags &= ~0x20;
    if (hasExif) flags &= ~0x08;
    if (hasXmp) flags &= ~0x04;
    chunks[0][8] = flags;
  }

  const body = Buffer.concat(chunks);
  const header = Buffer.alloc(12);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(4 + body.length, 4);
  header.write('WEBP', 8, 'ascii');
  return Buffer.concat([header, body]);
}

/**
 * Strip embedded EXIF/XMP/IPTC/comment metadata from JPEG, PNG, or WebP buffers.
 * Returns the original buffer unchanged for other MIME types or malformed input.
 */
export function stripImageMetadata(buf: Buffer, mime: string): Buffer {
  const baseMime = (mime || '').split(';')[0].trim().toLowerCase();
  if (baseMime === 'image/jpeg') return stripJpegMetadata(buf);
  if (baseMime === 'image/png') return stripPngMetadata(buf);
  if (baseMime === 'image/webp') return stripWebpMetadata(buf);
  return buf;
}
