import { withPhotoImage } from './photos.js';

const WIDTH = 1240;
const HEIGHT = 1754;
const MARGIN = 76;
const A4 = '595.276 841.89';
const FONT = '-apple-system, BlinkMacSystemFont, "Hiragino Sans", Meiryo, sans-serif';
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

export async function createPdf({ title, description, metadata, summary, groups }, files) {
  const canvas = document.createElement('canvas');
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('PDFを作成できませんでした。');
  const images = [];
  let y;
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
  async function textBlock(text, { size = 30, bold = false, indent = 0, gap = 10, checked, keepWithNext = 0 } = {}) {
    const font = (bold ? '700 ' : '') + size + 'px ' + FONT;
    const lineHeight = Math.ceil(size * 1.45);
    ctx.font = font;
    let lines = wrapText(ctx, text, WIDTH - MARGIN * 2 - indent);
    if (keepWithNext) {
      lines = [...lines];
      const height = lines.length * lineHeight + gap + keepWithNext;
      if (height <= HEIGHT - MARGIN * 2 && await ensureRoom(height)) ctx.font = font;
    }
    let first = true;
    for (const line of lines) {
      if (y + lineHeight > HEIGHT - MARGIN) {
        await finishPage();
        startPage();
        ctx.font = font;
      }
      ctx.fillStyle = '#222';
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
  async function ensureRoom(height) {
    if (y + height <= HEIGHT - MARGIN) return false;
    await finishPage();
    startPage();
    return true;
  }
  async function photoRows(item) {
    const photos = item.photos ?? [];
    if (!photos.length) return;
    const left = MARGIN + 46;
    const gap = 16;
    const columns = photos.length === 1 ? 1 : 2;
    const width = (WIDTH - MARGIN - left - gap * (columns - 1)) / columns;
    const height = columns === 1 ? 500 : 350;
    const letters = Array.from(item.text);
    const itemName = letters.length > 30 ? letters.slice(0, 30).join('') + '…' : item.text;
    for (let index = 0; index < photos.length; index += columns) {
      if (await ensureRoom(height + 30)) {
        await textBlock(itemName + '（写真）', { size: 25, bold: true, indent: 46 });
      }
      await Promise.all(photos.slice(index, index + columns).map((id, column) => withPhotoImage(files.get(id), image => {
        const x = left + column * (width + gap);
        const scale = Math.min(width / image.naturalWidth, height / image.naturalHeight);
        const w = image.naturalWidth * scale;
        const h = image.naturalHeight * scale;
        ctx.fillStyle = '#f5f5f5';
        ctx.fillRect(x, y, width, height);
        ctx.drawImage(image, x + (width - w) / 2, y + (height - h) / 2, w, h);
      })));
      y += height + gap;
    }
    y += 9;
  }
  try {
    startPage();
    await textBlock('作業報告書', { size: 25, bold: true });
    await textBlock(title, { size: 46, bold: true, gap: 18 });
    for (const line of metadata) await textBlock(line, { size: 25, gap: 4 });
    if (description) await textBlock(description, { size: 27 });
    await textBlock(summary, { bold: true, gap: 24 });
    for (const group of groups) {
      if (group.title) {
        y += 12;
        await textBlock(group.title, { size: 34, bold: true, gap: 12, keepWithNext: 54 });
      }
      for (const item of group.items) {
        await ensureRoom(54);
        await textBlock(item.text, { indent: 46, checked: item.done, gap: item.note ? 3 : 12 });
        if (item.note) await textBlock('備考：' + item.note, { size: 25, indent: 46, gap: 15 });
        await photoRows(item);
      }
    }
    await finishPage();
    return imagePdf(images);
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}
