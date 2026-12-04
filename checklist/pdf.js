import { withPhotoImage } from './photos.js';

const WIDTH = 1240;
const HEIGHT = 1754;
const MARGIN = 76;
const PAGE_BOTTOM = HEIGHT - MARGIN;
const PAGE_BODY_HEIGHT = PAGE_BOTTOM - MARGIN;
const ITEM_INDENT = 46;
const PHOTO_COLUMNS = 2;
const PHOTO_GAP = 14;
const PHOTO_WIDTH = (WIDTH - MARGIN * 2 - ITEM_INDENT - PHOTO_GAP * (PHOTO_COLUMNS - 1)) / PHOTO_COLUMNS;
const PHOTO_HEIGHT = 320;
const A4 = '595.276 841.89';
const FONT = '-apple-system, BlinkMacSystemFont, "Hiragino Sans", Meiryo, sans-serif';
const SECTION_COLOR = '#285f9e';
const graphemes = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('ja') : null;

function* wrapText(ctx, text, width) {
  for (const paragraph of text.split(/\r\n|\r|\n/)) {
    const letters = graphemes ? graphemes.segment(paragraph) : Array.from(paragraph);
    let line = '';
    for (const part of letters) {
      const letter = graphemes ? part.segment : part;
      if (line && ctx.measureText(line + letter).width > width) {
        yield line;
        line = '';
      }
      line += letter;
    }
    yield line;
  }
}

// Use the device's own Japanese fonts, as in the photo report PDF.
function imagePdf(images) {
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

  append('%PDF-1.4\n');
  object(1, '<< /Type /Catalog /Pages 2 0 R >>');
  const pageIds = images.map((_, index) => 3 + index * 3);
  object(2, `<< /Type /Pages /Count ${images.length} /Kids [${pageIds.map(id => id + ' 0 R').join(' ')}] >>`);
  images.forEach((image, index) => {
    const page = pageIds[index];
    object(page, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${A4}] /Resources << /XObject << /Img ${page + 2} 0 R >> >> /Contents ${page + 1} 0 R >>`);
    const stream = 'q 595.276 0 0 841.89 0 0 cm /Img Do Q\n';
    object(page + 1, `<< /Length ${stream.length} >>\nstream\n${stream}endstream`);
    object(page + 2, `<< /Type /XObject /Subtype /Image /Width ${WIDTH} /Height ${HEIGHT} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${image.size} >>`, image);
  });
  const xref = length;
  append(`xref\n0 ${offsets.length}\n0000000000 65535 f \n`);
  for (const offset of offsets.slice(1)) append(String(offset).padStart(10, '0') + ' 00000 n \n');
  append(`trailer\n<< /Root 1 0 R /Size ${offsets.length} >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(parts, { type: 'application/pdf' });
}

export async function createPdf({ title, description, metadata, groups, remarks }, files, onProgress) {
  const canvas = document.createElement('canvas');
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('PDFを作成できませんでした。');
  const images = [];
  const hasRemarks = Boolean(remarks?.text.trim() || remarks?.photos?.length);
  const remarksSteps = hasRemarks ? 1 + (remarks.photos?.length ?? 0) : 0;
  const steps = groups.flatMap(group => group.items).reduce((total, item) => total + 1 + (item.photos?.length ?? 0), 1 + remarksSteps);
  let drawn = 0;
  let y;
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
  }
  async function finishPage() {
    ctx.font = '22px ' + FONT;
    ctx.fillStyle = '#5e5e5e';
    ctx.textAlign = 'right';
    ctx.fillText(String(images.length + 1), WIDTH - MARGIN, HEIGHT - 62);
    const image = await new Promise((resolve, reject) => {
      canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('PDFを作成できませんでした。')), 'image/jpeg', .88);
    });
    images.push(image);
  }
  function textBlock(text, { size = 30, bold = false, indent = 0, gap = 10, checked, color = '#222' } = {}) {
    const font = (bold ? '700 ' : '') + size + 'px ' + FONT;
    const lineHeight = Math.ceil(size * 1.45);
    ctx.font = font;
    const lines = [...wrapText(ctx, text, WIDTH - MARGIN * 2 - indent)];
    return { lines, font, lineHeight, height: lines.length * lineHeight + gap, indent, gap, checked, color };
  }
  async function drawText(block) {
    const { lines, font, lineHeight, indent, gap, checked, color } = block;
    ctx.font = font;
    let first = true;
    for (const line of lines) {
      if (y + lineHeight > PAGE_BOTTOM) {
        await finishPage();
        startPage();
        ctx.font = font;
      }
      ctx.fillStyle = color;
      if (first && typeof checked === 'boolean') {
        ctx.strokeStyle = '#303030';
        ctx.lineWidth = 3;
        ctx.strokeRect(MARGIN + 2, y + 6, 25, 25);
        if (checked) {
          ctx.beginPath();
          ctx.moveTo(MARGIN + 7, y + 18);
          ctx.lineTo(MARGIN + 12, y + 24);
          ctx.lineTo(MARGIN + 22, y + 12);
          ctx.stroke();
        }
      }
      ctx.fillText(line, MARGIN + indent, y);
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
  async function drawPhotos(text, photos) {
    const letters = Array.from(text.replace(/\s+/g, ' '));
    const itemName = letters.length > 30 ? letters.slice(0, 30).join('') + '…' : letters.join('');
    for (let index = 0; index < photos.length; index += PHOTO_COLUMNS) {
      if (await ensureRoom(PHOTO_HEIGHT)) {
        const caption = itemName + (index ? '（写真の続き）' : '（写真）');
        await drawText(textBlock(caption, { size: 25, bold: true, indent: ITEM_INDENT, gap: 8 }));
      }
      const row = photos.slice(index, index + PHOTO_COLUMNS);
      await Promise.all(row.map((id, column) => withPhotoImage(files.get(id), image => {
        const x = MARGIN + ITEM_INDENT + column * (PHOTO_WIDTH + PHOTO_GAP);
        const scale = Math.min(PHOTO_WIDTH / image.naturalWidth, PHOTO_HEIGHT / image.naturalHeight);
        const w = image.naturalWidth * scale;
        const h = image.naturalHeight * scale;
        ctx.fillStyle = '#f5f5f5';
        ctx.fillRect(x, y, PHOTO_WIDTH, PHOTO_HEIGHT);
        ctx.drawImage(image, x + (PHOTO_WIDTH - w) / 2, y + (PHOTO_HEIGHT - h) / 2, w, h);
      })));
      advance(row.length);
      y += PHOTO_HEIGHT + (index + PHOTO_COLUMNS < photos.length ? PHOTO_GAP : 12);
    }
  }
  async function drawItem(item, sectionTitle) {
    const section = sectionTitle ? textBlock(sectionTitle, { size: 34, bold: true, gap: 12, color: SECTION_COLOR }) : null;
    const photos = item.photos ?? [];
    const note = item.note ? textBlock('備考：' + item.note, { size: 25, indent: ITEM_INDENT, gap: 12 }) : null;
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
    const note = text.trim() ? textBlock(text, { size: 25, indent: ITEM_INDENT, gap: 12 }) : null;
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
    return imagePdf(images);
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}
