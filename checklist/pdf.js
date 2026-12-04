import { withPhotoImage } from './photos.js';
import { webLinks } from './links.js?v=29';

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
const PDF_WIDTH = 595.276;
const PDF_HEIGHT = 841.89;
const A4 = `${PDF_WIDTH} ${PDF_HEIGHT}`;
const FONT = '-apple-system, BlinkMacSystemFont, "Hiragino Sans", Meiryo, sans-serif';
const SECTION_COLOR = '#285f9e';
const LINK_COLOR = '#24579b';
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

// Use the device's own Japanese fonts, as in the photo report PDF.
function imagePdf(pages) {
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
  const pageIds = pages.map((_, index) => 3 + index * 3);
  let nextAnnotation = 3 + pageIds.length * 3;
  object(2, `<< /Type /Pages /Count ${pages.length} /Kids [${pageIds.map(id => id + ' 0 R').join(' ')}] >>`);
  pages.forEach(({ image, links }, index) => {
    const page = pageIds[index];
    const annotations = links.map(({ href, x, y, width, height }) => {
      const id = nextAnnotation++;
      const rect = [x * PDF_WIDTH / WIDTH, (HEIGHT - y - height) * PDF_HEIGHT / HEIGHT,
        (x + width) * PDF_WIDTH / WIDTH, (HEIGHT - y) * PDF_HEIGHT / HEIGHT].map(n => n.toFixed(3)).join(' ');
      const uri = href.replace(/[\\()]/g, '\\$&');
      object(id, `<< /Type /Annot /Subtype /Link /Rect [${rect}] /Border [0 0 0] /A << /S /URI /URI (${uri}) >> >>`);
      return id + ' 0 R';
    });
    const annots = annotations.length ? ` /Annots [${annotations.join(' ')}]` : '';
    object(page, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${A4}] /Resources << /XObject << /Img ${page + 2} 0 R >> >> /Contents ${page + 1} 0 R${annots} >>`);
    const stream = `q ${PDF_WIDTH} 0 0 ${PDF_HEIGHT} 0 0 cm /Img Do Q\n`;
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
  const pages = [];
  const hasRemarks = Boolean(remarks?.text.trim() || remarks?.photos?.length);
  const remarksSteps = hasRemarks ? 1 + (remarks.photos?.length ?? 0) : 0;
  const steps = groups.flatMap(group => group.items).reduce((total, item) => total + 1 + (item.photos?.length ?? 0), 1 + remarksSteps);
  let drawn = 0;
  let y;
  let pageLinks;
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
  }
  async function finishPage() {
    ctx.font = '22px ' + FONT;
    ctx.fillStyle = '#5e5e5e';
    ctx.textAlign = 'right';
    ctx.fillText(String(pages.length + 1), WIDTH - MARGIN, HEIGHT - 62);
    const image = await new Promise((resolve, reject) => {
      canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('PDFを作成できませんでした。')), 'image/jpeg', .88);
    });
    pages.push({ image, links: pageLinks });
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
    return imagePdf(pages);
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}
