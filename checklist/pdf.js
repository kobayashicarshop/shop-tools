import { encodePhoto, withPhotoImage } from './photos.js';
import { webLinks } from './links.js?v=29';

const WIDTH = 1240;
const HEIGHT = 1754;
const RENDER_SCALE = 2;
const MARGIN = 76;
const PAGE_BOTTOM = HEIGHT - MARGIN;
const PAGE_BODY_HEIGHT = PAGE_BOTTOM - MARGIN;
const ITEM_INDENT = 46;
const PHOTO_COLUMNS = 2;
const PHOTO_GAP = 14;
const PHOTO_WIDTH = (WIDTH - MARGIN * 2 - ITEM_INDENT - PHOTO_GAP * (PHOTO_COLUMNS - 1)) / PHOTO_COLUMNS;
const PHOTO_HEIGHT = 320;
const PDF_WIDTH = 595.276;
const PDF_HEIGHT = 841.89;
const PDF_X = PDF_WIDTH / WIDTH;
const PDF_Y = PDF_HEIGHT / HEIGHT;
const A4 = `${PDF_WIDTH} ${PDF_HEIGHT}`;
const FONT = '-apple-system, BlinkMacSystemFont, "Hiragino Sans", Meiryo, sans-serif';
const SECTION_COLOR = '#285f9e';
const LINK_COLOR = '#24579b';
export const ATTACHMENT_LIMIT = 4_000_000;
const graphemes = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('ja') : null;

function* wrapText(ctx, text, width) {
  let offset = 0;
  for (const paragraph of text.split('\n')) {
    const letters = graphemes ? graphemes.segment(paragraph) : Array.from(paragraph);
    let line = '';
    for (const part of letters) {
      const letter = graphemes ? part.segment : part;
      if (line && ctx.measureText(line + letter).width > width) {
        yield { text: line, offset };
        offset += line.length;
        line = '';
      }
      line += letter;
    }
    yield { text: line, offset };
    offset += line.length + 1;
  }
}

async function jpegImage(blob, fromCanvas = false) {
  const header = new DataView(await blob.slice(0, 65536).arrayBuffer());
  if (header.byteLength < 4 || header.getUint16(0) !== 0xffd8) return;
  for (let offset = 2; offset + 3 < header.byteLength;) {
    if (header.getUint8(offset++) !== 0xff) return;
    while (offset < header.byteLength && header.getUint8(offset) === 0xff) offset++;
    if (offset + 2 >= header.byteLength) return;
    const marker = header.getUint8(offset++);
    const length = header.getUint16(offset);
    if (length < 2 || offset + length > header.byteLength) return;
    if (marker === 0xda || marker === 0xd9) return;
    // A canvas export already has the correct orientation and color, even if the encoder adds metadata.
    if (!fromCanvas && (marker === 0xe1 || marker === 0xee)) return;
    if (marker === 0xc0 || marker === 0xc2) {
      if (length < 8 || header.getUint8(offset + 2) !== 8) return;
      const height = header.getUint16(offset + 3);
      const width = header.getUint16(offset + 5);
      const components = header.getUint8(offset + 7);
      if (width && height && length === 8 + 3 * components && (components === 1 || components === 3)) {
        return { blob, width, height, colorSpace: components === 1 ? 'DeviceGray' : 'DeviceRGB' };
      }
      return;
    }
    offset += length;
  }
}

async function embeddedPhoto(blob) {
  try {
    return await jpegImage(blob) ?? await jpegImage(await encodePhoto(blob), true);
  } catch {
    // Use the browser's photo renderer if JPEG embedding is unavailable.
    return undefined;
  }
}

function fitPhoto(x, y, pixelWidth, pixelHeight) {
  const scale = Math.min(PHOTO_WIDTH / pixelWidth, PHOTO_HEIGHT / pixelHeight);
  const width = pixelWidth * scale;
  const height = pixelHeight * scale;
  return { x: x + (PHOTO_WIDTH - width) / 2, y: y + (PHOTO_HEIGHT - height) / 2, width, height };
}

// Use the device's own Japanese fonts, as in the photo report PDF.
function imagePdf(pages, replacements = new Map()) {
  const parts = [];
  const offsets = [0];
  let length = 0;
  function append(part) {
    parts.push(part);
    length += typeof part === 'string' ? part.length : part.size;
  }
  function object(id, content, image) {
    offsets[id] = length;
    append(`${id} 0 obj\n${content}`);
    if (image) {
      append('\nstream\n');
      append(image);
      append('\nendstream');
    }
    append('\nendobj\n');
  }
  function writeImage(id, { blob, width, height, colorSpace = 'DeviceRGB' }) {
    object(id, `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /${colorSpace} /BitsPerComponent 8 /Filter /DCTDecode /Length ${blob.size} >>`, blob);
  }

  append('%PDF-1.4\n');
  object(1, '<< /Type /Catalog /Pages 2 0 R >>');
  const pageIds = pages.map((_, index) => 3 + index * 3);
  let nextObject = 3 + pageIds.length * 3;
  const photoObjects = new Map();
  object(2, `<< /Type /Pages /Count ${pages.length} /Kids [${pageIds.map(id => id + ' 0 R').join(' ')}] >>`);
  pages.forEach(({ image, links, photos }, index) => {
    const page = pageIds[index];
    const annotations = links.map(({ href, x, y, width, height }) => {
      const id = nextObject++;
      const rect = [x * PDF_X, (HEIGHT - y - height) * PDF_Y,
        (x + width) * PDF_X, (HEIGHT - y) * PDF_Y].map(n => n.toFixed(3)).join(' ');
      const uri = href.replace(/[\\()]/g, '\\$&');
      object(id, `<< /Type /Annot /Subtype /Link /Rect [${rect}] /Border [0 0 0] /A << /S /URI /URI (${uri}) >> >>`);
      return id + ' 0 R';
    });
    const annots = annotations.length ? ` /Annots [${annotations.join(' ')}]` : '';
    const resources = new Set();
    let stream = `q ${PDF_WIDTH} 0 0 ${PDF_HEIGHT} 0 0 cm /Img Do Q\n`;
    for (const { source, x, y, width, height } of photos) {
      if (!photoObjects.has(source)) {
        photoObjects.set(source, nextObject);
        writeImage(nextObject++, replacements.get(source) ?? source);
      }
      const id = photoObjects.get(source);
      resources.add(`/Photo${id} ${id} 0 R`);
      const matrix = [width * PDF_X, 0, 0, height * PDF_Y, x * PDF_X, (HEIGHT - y - height) * PDF_Y]
        .map(n => n.toFixed(4)).join(' ');
      stream += `q ${matrix} cm /Photo${id} Do Q\n`;
    }
    object(page, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${A4}] /Resources << /XObject << /Img ${page + 2} 0 R ${[...resources].join(' ')} >> >> /Contents ${page + 1} 0 R${annots} >>`);
    object(page + 1, `<< /Length ${stream.length} >>\nstream\n${stream}endstream`);
    writeImage(page + 2, replacements.get(image) ?? image);
  });
  const xref = length;
  append(`xref\n0 ${offsets.length}\n0000000000 65535 f \n`);
  for (const offset of offsets.slice(1)) append(String(offset).padStart(10, '0') + ' 00000 n \n');
  append(`trailer\n<< /Root 1 0 R /Size ${offsets.length} >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(parts, { type: 'application/pdf' });
}

async function canvasJpeg(canvas, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('PDFを作成できませんでした。')), 'image/jpeg', quality);
  });
}

async function shrinkImage(source, canvas, edge, quality) {
  try {
    return await withPhotoImage(source.blob, async image => {
      const scale = Math.min(1, edge / Math.max(image.naturalWidth, image.naturalHeight));
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      const ctx = canvas.getContext('2d', { alpha: false });
      if (!ctx) return;
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
      return await jpegImage(await canvasJpeg(canvas, quality), true);
    });
  } catch {
    // Other images can still free enough space if this one cannot be recompressed.
    return undefined;
  }
}

async function compactPdf(pages, pdf, maxBytes) {
  const bySize = (a, b) => b.blob.size - a.blob.size;
  const photos = [...new Set(pages.flatMap(page => page.photos.map(photo => photo.source)))].sort(bySize);
  const backgrounds = pages.map(page => page.image).sort(bySize);
  // Keep full photo resolution first, then reduce dimensions only if the file is still too large.
  const levels = [
    { photos: [1800, .86] },
    { photos: [1800, .76] },
    { photos: [1500, .78], pages: [3508, .80] },
    { photos: [1200, .72], pages: [2800, .78] },
    { photos: [960, .67], pages: [2300, .75] },
    { photos: [720, .61], pages: [1754, .70] }
  ];
  const canvas = document.createElement('canvas');
  const replacements = new Map();
  let estimatedSize = pdf.size;
  const targetSize = Math.floor(maxBytes * .998);
  async function reduce(sources, [edge, quality]) {
    for (const source of sources) {
      if (estimatedSize <= targetSize) break;
      const current = replacements.get(source) ?? source;
      if (current.blob.size < 8192) continue;
      // Always re-encode the original so later passes do not accumulate JPEG artifacts.
      const smaller = await shrinkImage(source, canvas, edge, quality);
      if (smaller && smaller.blob.size < current.blob.size) {
        replacements.set(source, smaller);
        estimatedSize -= current.blob.size - smaller.blob.size;
      }
    }
  }
  try {
    for (const level of levels) {
      if (level.pages) await reduce(backgrounds, level.pages);
      await reduce(photos, level.photos);
      if (estimatedSize > maxBytes) continue;
      const result = imagePdf(pages, replacements);
      if (result.size <= maxBytes) return result;
      estimatedSize = result.size;
    }
    throw new Error('写真やページ数が多く、添付用PDFを4MB以下に収められませんでした。');
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

export async function createPdf({ title, description, metadata, groups, remarks }, files, onProgress, { maxBytes, onCompress } = {}) {
  const canvas = document.createElement('canvas');
  canvas.width = WIDTH * RENDER_SCALE;
  canvas.height = HEIGHT * RENDER_SCALE;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('PDFを作成できませんでした。');
  ctx.scale(RENDER_SCALE, RENDER_SCALE);
  const pages = [];
  const sources = new Map();
  const hasRemarks = Boolean(remarks?.text.trim() || remarks?.photos?.length);
  const remarksSteps = hasRemarks ? 1 + (remarks.photos?.length ?? 0) : 0;
  const steps = groups.flatMap(group => group.items).reduce((total, item) => total + 1 + (item.photos?.length ?? 0), 1 + remarksSteps);
  let drawn = 0;
  let y;
  let pageLinks;
  let pagePhotos;
  function advance(count) {
    drawn += count;
    onProgress?.(Math.floor(drawn * 100 / steps));
  }
  function startPage() {
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, WIDTH, HEIGHT);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    y = MARGIN;
    pageLinks = [];
    pagePhotos = [];
  }
  async function finishPage() {
    ctx.font = '22px ' + FONT;
    ctx.fillStyle = '#5e5e5e';
    ctx.textAlign = 'right';
    ctx.fillText(String(pages.length + 1), WIDTH - MARGIN, HEIGHT - 62);
    const blob = await canvasJpeg(canvas, .92);
    const image = { blob, width: canvas.width, height: canvas.height };
    pages.push({ image, links: pageLinks, photos: pagePhotos });
  }
  function textBlock(text, { size = 30, bold = false, indent = 0, gap = 10, checked, color = '#222', linkify = false } = {}) {
    text = text.replace(/\r\n?/g, '\n');
    const font = (bold ? '700 ' : '') + size + 'px ' + FONT;
    const lineHeight = Math.ceil(size * 1.45);
    ctx.font = font;
    const lines = [...wrapText(ctx, text, WIDTH - MARGIN * 2 - indent)];
    const links = linkify ? [...webLinks(text)] : [];
    return { lines, links, font, lineHeight, height: lines.length * lineHeight + gap, indent, gap, checked, color };
  }
  function drawLink(text, href, x, lineHeight) {
    const metrics = ctx.measureText(text);
    ctx.fillStyle = LINK_COLOR;
    ctx.fillText(text, x, y);
    const underlineY = y + Math.min(lineHeight - 2, Math.ceil(metrics.actualBoundingBoxDescent) + 2);
    ctx.strokeStyle = LINK_COLOR;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(x, underlineY);
    ctx.lineTo(x + metrics.width, underlineY);
    ctx.stroke();
    pageLinks.push({ href, x, y, width: metrics.width, height: lineHeight });
  }
  async function drawText(block) {
    const { lines, links, font, lineHeight, indent, gap, checked, color } = block;
    const left = MARGIN + indent;
    ctx.font = font;
    let first = true;
    let linkIndex = 0;
    for (const { text, offset } of lines) {
      if (y + lineHeight > PAGE_BOTTOM) {
        await finishPage();
        startPage();
        ctx.font = font;
      }
      if (first && typeof checked === 'boolean') {
        const boxX = MARGIN + 2;
        const boxY = y + 4;
        ctx.strokeStyle = checked ? '#236744' : '#303030';
        ctx.lineWidth = 3.5;
        ctx.strokeRect(boxX, boxY, 30, 30);
        if (checked) {
          ctx.beginPath();
          ctx.moveTo(boxX + 6, boxY + 15);
          ctx.lineTo(boxX + 12, boxY + 22);
          ctx.lineTo(boxX + 24, boxY + 8);
          ctx.stroke();
        }
      }
      while (links[linkIndex]?.end <= offset) linkIndex++;
      let cursor = 0;
      for (let index = linkIndex; links[index]?.start < offset + text.length; index++) {
        const { start, end, href } = links[index];
        const from = Math.max(0, start - offset);
        const to = Math.min(text.length, end - offset);
        if (from > cursor) {
          ctx.fillStyle = color;
          ctx.fillText(text.slice(cursor, from), left + ctx.measureText(text.slice(0, cursor)).width, y);
        }
        drawLink(text.slice(from, to), href, left + ctx.measureText(text.slice(0, from)).width, lineHeight);
        cursor = to;
      }
      if (cursor < text.length) {
        ctx.fillStyle = color;
        ctx.fillText(text.slice(cursor), left + ctx.measureText(text.slice(0, cursor)).width, y);
      }
      y += lineHeight;
      first = false;
    }
    y += gap;
  }
  async function ensureRoom(height, topGap = 0) {
    if (height > PAGE_BODY_HEIGHT || y + height + (y > MARGIN ? topGap : 0) <= PAGE_BOTTOM) return false;
    await finishPage();
    startPage();
    return true;
  }
  async function drawPhoto(id, x) {
    const blob = files.get(id);
    if (!sources.has(id)) sources.set(id, await embeddedPhoto(blob));
    const source = sources.get(id);
    ctx.fillStyle = '#f5f5f5';
    ctx.fillRect(x, y, PHOTO_WIDTH, PHOTO_HEIGHT);
    if (source) {
      pagePhotos.push({ source, ...fitPhoto(x, y, source.width, source.height) });
      return;
    }
    await withPhotoImage(blob, image => {
      const photo = fitPhoto(x, y, image.naturalWidth, image.naturalHeight);
      ctx.drawImage(image, photo.x, photo.y, photo.width, photo.height);
    });
  }
  async function drawPhotos(text, photos) {
    const letters = Array.from(text.replace(/\s+/g, ' '));
    const itemName = letters.length > 30 ? letters.slice(0, 30).join('') + '…' : letters.join('');
    for (let index = 0; index < photos.length; index += PHOTO_COLUMNS) {
      if (await ensureRoom(PHOTO_HEIGHT)) {
        const caption = itemName + (index ? '（写真の続き）' : '（写真）');
        await drawText(textBlock(caption, { size: 25, bold: true, indent: ITEM_INDENT, gap: 8 }));
      }
      const row = photos.slice(index, index + PHOTO_COLUMNS);
      for (const [column, id] of row.entries()) {
        const x = MARGIN + ITEM_INDENT + column * (PHOTO_WIDTH + PHOTO_GAP);
        try {
          await drawPhoto(id, x);
        } catch (error) {
          throw new Error(itemName + 'の写真' + (index + column + 1) + '枚目を読み込めませんでした。', { cause: error });
        }
      }
      advance(row.length);
      y += PHOTO_HEIGHT + (index + PHOTO_COLUMNS < photos.length ? PHOTO_GAP : 12);
    }
  }
  async function drawItem(item, sectionTitle) {
    const section = sectionTitle ? textBlock(sectionTitle, { size: 34, bold: true, gap: 12, color: SECTION_COLOR }) : null;
    const photos = item.photos ?? [];
    const note = item.note ? textBlock('備考：' + item.note, { size: 25, indent: ITEM_INDENT, gap: 12, linkify: true }) : null;
    // Long notes follow the gallery so they do not separate the item from its first photos.
    const noteFirst = note && (!photos.length || note.height <= PHOTO_HEIGHT / 2);
    const label = textBlock(item.text, { indent: ITEM_INDENT, checked: item.done, gap: noteFirst ? 3 : 12 });
    const sectionHeight = section?.height ?? 0;
    const noteHeight = noteFirst ? (photos.length ? note.height : note.lineHeight) : 0;
    const leadHeight = sectionHeight + label.height + noteHeight + (photos.length ? PHOTO_HEIGHT : 0);
    const sectionGap = section ? 12 : 0;
    await ensureRoom(leadHeight <= PAGE_BODY_HEIGHT ? leadHeight : sectionHeight + label.lineHeight, sectionGap);
    if (section) {
      if (y > MARGIN) y += sectionGap;
      await drawText(section);
    }
    await drawText(label);
    if (noteFirst) await drawText(note);
    if (photos.length) await drawPhotos(item.text, photos);
    if (note && !noteFirst) await drawText(note);
  }

  async function drawRemarks({ text, photos = [] }) {
    const heading = textBlock('備考', { size: 34, bold: true, gap: 12, color: SECTION_COLOR });
    const note = text.trim() ? textBlock(text, { size: 25, indent: ITEM_INDENT, gap: 12, linkify: true }) : null;
    let lead = heading.height + (note?.lineHeight ?? 0);
    if (photos.length && (!note || note.height <= PHOTO_HEIGHT / 2)) {
      lead = heading.height + (note?.height ?? 0) + PHOTO_HEIGHT;
    }
    await ensureRoom(lead, 12);
    if (y > MARGIN) y += 12;
    await drawText(heading);
    if (note) await drawText(note);
    if (photos.length) await drawPhotos('備考', photos);
    advance(1);
  }

  try {
    advance(0);
    startPage();
    await drawText(textBlock('作業報告書', { size: 25, bold: true }));
    await drawText(textBlock(title, { size: 46, bold: true, gap: 18 }));
    for (const line of metadata) await drawText(textBlock(line, { size: 25, gap: 4 }));
    if (description) await drawText(textBlock(description, { size: 27 }));
    for (const group of groups) {
      for (const [index, item] of group.items.entries()) {
        await drawItem(item, index === 0 ? group.title : '');
        advance(1);
      }
    }
    if (hasRemarks) await drawRemarks(remarks);
    await finishPage();
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
  const pdf = imagePdf(pages);
  if (!maxBytes || pdf.size <= maxBytes) return pdf;
  onCompress?.();
  return compactPdf(pages, pdf, maxBytes);
}
