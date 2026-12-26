const PAGE = { width:595.276, height:841.89 };
const MARGIN = 33;
const WIDTH = PAGE.width - MARGIN * 2;
const FOOTER_Y = 810;
const INK = '#202735';
const MUTED = '#526073';
const LINE = '#dce1e7';
const MARK = '#b22121';
const FONT_FAMILY = 'Photo Report JP';
const FALLBACK_FONT = 'system-ui, "Hiragino Sans", Meiryo, sans-serif';
export const PDF_ATTACHMENT_LIMIT = 4_000_000;
export class PdfSizeLimitError extends Error {
  constructor() {
    super('4MB以内に収められませんでした。掲載する写真の枚数を減らしてください。');
    this.name = 'PdfSizeLimitError';
  }
}
const segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('ja') : null;
let resources;

const graphemes = text => segmenter ? Array.from(segmenter.segment(text), part => part.segment) : Array.from(text);
const photoSides = pair => pair.kind === 'single' ? ['photo'] : ['before', 'after'];

function sourceSize(source) {
  const comma = source.indexOf(',');
  if (!source.startsWith('data:') || comma < 0) return 0;
  const length = source.length - comma - 1;
  if (!source.slice(0, comma).endsWith(';base64')) return length;
  const padding = source.endsWith('==') ? 2 : source.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor(length * 3 / 4) - padding);
}

export function photoByteLimit(pages, budget) {
  const sources = new Set(pages.flatMap(pair => photoSides(pair).map(side => pair[side])));
  const sizes = [...sources].map(sourceSize).sort((a, b) => a - b);
  // Keep small pictures as-is and distribute the remaining bytes across the larger ones.
  for (const [index, size] of sizes.entries()) {
    const share = Math.floor(budget / (sizes.length - index));
    if (size > share) return share;
    budget -= size;
  }
  return Infinity;
}

function jpegBlob(canvas, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('写真を変換できませんでした')), 'image/jpeg', quality);
  });
}

async function fitPhotoBytes(image, initialSize, maxBytes) {
  const canvas = document.createElement('canvas');
  const largestEdge = Math.max(image.naturalWidth, image.naturalHeight);
  let scale = Math.min(1, 3200 / largestEdge, Math.sqrt(maxBytes * 3 / Math.max(1, initialSize)));
  try {
    for (let attempt = 0; attempt < 6; attempt++) {
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      const ctx = canvas.getContext('2d', {alpha:false});
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
      const sharp = await jpegBlob(canvas, .94);
      if (sharp.size <= maxBytes) return sharp;
      const smaller = await jpegBlob(canvas, .76);
      if (smaller.size <= maxBytes) {
        const quality = .76 + .18 * (maxBytes - smaller.size) / (sharp.size - smaller.size);
        const candidate = await jpegBlob(canvas, quality);
        return candidate.size <= maxBytes ? candidate : smaller;
      }
      scale *= Math.min(.86, Math.sqrt(maxBytes / smaller.size) * .97);
    }
    throw new PdfSizeLimitError();
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

function loadScript(file, globalName) {
  if (window[globalName]) return Promise.resolve(window[globalName]);
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = new URL(file, import.meta.url);
    script.onload = () => {
      if (window[globalName]) resolve(window[globalName]);
      else {
        script.remove();
        reject(new Error('PDFライブラリを初期化できませんでした'));
      }
    };
    script.onerror = () => {
      script.remove();
      reject(new Error('PDFライブラリを読み込めませんでした'));
    };
    document.head.appendChild(script);
  });
}

function loadResources() {
  if (!resources) {
    resources = Promise.all([
      loadScript('./vendor/pdf-lib-1.17.1.min.js', 'PDFLib'),
      loadScript('./vendor/fontkit-1.1.1.min.js', 'fontkit'),
      fetch(new URL('./vendor/mplus-1p-regular.woff', import.meta.url)).then(response => {
        if (!response.ok) throw new Error('PDF用の日本語フォントを読み込めませんでした');
        return response.arrayBuffer();
      })
    ]).then(async ([lib, fontkit, bytes]) => {
      const face = new FontFace(FONT_FAMILY, bytes);
      await face.load();
      document.fonts.add(face);
      return {lib, fontkit, bytes};
    }).catch(error => {
      resources = null;
      throw error;
    });
  }
  return resources;
}

function createTextMetrics(font) {
  const characterSet = new Set(font.getCharacterSet());
  const ctx = document.createElement('canvas').getContext('2d');
  const metrics = new Map();
  function makeRuns(value, size) {
    const runs = [];
    for (const letter of graphemes(value)) {
      const supported = Array.from(letter).every(char => characterSet.has(char.codePointAt(0)));
      const last = runs.at(-1);
      if (last?.supported === supported) last.text += letter;
      else runs.push({text:letter, supported});
    }
    ctx.font = `${size}px ${FALLBACK_FONT}`;
    for (const run of runs) {
      run.width = run.supported ? font.widthOfTextAtSize(run.text, size) : ctx.measureText(run.text).width;
    }
    return runs;
  }
  function width(value, size) {
    const key = `${size} ${value}`;
    if (!metrics.has(key)) {
      const result = makeRuns(value, size).reduce((sum, run) => sum + run.width, 0);
      if (metrics.size >= 3000) metrics.clear();
      metrics.set(key, result);
    }
    return metrics.get(key);
  }
  return {makeRuns, width};
}

function textLines(value, size, width, limit, metrics) {
  const text = String(value || '').replace(/\r\n?/g, '\n').replaceAll('\t', '　').trim();
  if (!text) return [];
  function wrap(value) {
    const lines = [];
    for (const paragraph of value.split('\n')) {
      let line = '';
      for (const letter of graphemes(paragraph)) {
        if (line && metrics.width(line + letter, size) > width) {
          lines.push(line);
          line = '';
        }
        line += letter;
      }
      lines.push(line);
    }
    return lines;
  }
  let lines = wrap(text);
  if (lines.length > limit && text.includes('\n')) lines = wrap(text.replace(/\s*\n\s*/g, ' '));
  if (lines.length <= limit) return lines;
  const last = graphemes(lines[limit - 1]);
  while (metrics.width(last.join('') + '…', size) > width && last.length) last.pop();
  return [...lines.slice(0, limit - 1), last.join('') + '…'];
}

// The preview and the PDF consume the same positions, text lines and photo crops.
function composePage(report, pair, photos, index, count, metrics) {
  const scene = {rects:[], text:[], photos:[]};
  const single = pair.kind === 'single';
  const line = (x, y, width, fill = LINE) => scene.rects.push({x, y, width, height:.7, fill});
  const text = (value, x, y, size, fill = INK) => scene.text.push({value, x, y, size, fill});
  const linesAt = (lines, x, y, size, spacing, fill) => {
    for (const value of lines) {
      text(value, x, y, size, fill);
      y += spacing;
    }
    return y;
  };

  const pageNumber = `${index + 1} / ${count}`;
  text(pageNumber, PAGE.width - MARGIN - metrics.width(pageNumber, 10), 48, 10, MUTED);
  const header = textLines(report.title || '作業前後のご報告', 21, WIDTH - 51, 3, metrics);
  let y = linesAt(header, MARGIN, 49, 21, 26) + 2;
  line(MARGIN, y, WIDTH);
  y += 18;

  const fields = [
    report.customer && `お客様：${report.customer}`,
    report.date && `施工日：${report.date.replaceAll('-', '/')}`,
    report.company && `会社名：${report.company}`,
    report.staff && `名前：${report.staff}`
  ].filter(Boolean);
  const col = (WIDTH - 16) / 2;
  for (let i = 0; i < fields.length; i += 2) {
    const left = textLines(fields[i], 10.5, col, 5, metrics);
    const right = textLines(fields[i + 1], 10.5, col, 5, metrics);
    const leftEnd = linesAt(left, MARGIN, y, 10.5, 14, MUTED);
    const rightEnd = linesAt(right, MARGIN + col + 16, y, 10.5, 14, MUTED);
    y = Math.max(leftEnd, rightEnd);
  }

  const itemName = pair.title || `${single ? '単体写真' : '比較写真'} ${index + 1}`;
  y = linesAt(textLines(itemName, 16, WIDTH, 3, metrics), MARGIN, y + 12, 16, 20) + 3;
  const notes = [
    {label:single ? '写真コメント' : 'コメント', value:pair.comment, maxLines:8},
    {label:'全体メモ', value:index === 0 ? report.note : '', maxLines:5}
  ].map(({label, value, maxLines}) => ({
    label, lines:textLines(value, 10.5, WIDTH - 24, maxLines, metrics)
  })).filter(note => note.lines.length);
  const noteHeight = notes.reduce((total, note) => total + 41 + note.lines.length * 14, 0);
  const sideBySide = !single && (pair.pdfLayout === 'lr' || (pair.pdfLayout === 'auto' &&
    photos.every(({image}) => image.naturalHeight > image.naturalWidth)));
  const gap = 14;
  const rows = single || sideBySide ? 1 : 2;
  const cellWidth = sideBySide ? col : WIDTH;
  const labelHeight = !single && pair.labels ? 19 : 0;
  const availableHeight = (FOOTER_Y - 12 - y - noteHeight - gap * (rows - 1)) / rows - labelHeight;
  const photoHeight = Math.min(availableHeight, Math.max(...photos.map(({image}) => cellWidth * image.naturalHeight / image.naturalWidth)));

  for (const [position, photo] of photos.entries()) {
    const x = MARGIN + (sideBySide ? position * (col + 16) : 0);
    const top = y + (sideBySide ? 0 : position * (photoHeight + labelHeight + gap));
    if (labelHeight) text(position === 0 ? '作業前' : '作業後', x, top + 12, 11, MUTED);
    const frame = {x, y:top + labelHeight, width:cellWidth, height:photoHeight};
    scene.rects.push({...frame, fill:'#f1f3f5'});
    scene.photos.push({...photo, frame, imageRect:photoRect(photo.image, frame, photo.adjustment)});
  }

  y += rows * (photoHeight + labelHeight) + (rows - 1) * gap;
  for (const note of notes) {
    y += 12;
    const height = 29 + note.lines.length * 14;
    scene.rects.push({x:MARGIN, y, width:WIDTH, height, fill:'#f4f6f8'});
    text(note.label, MARGIN + 12, y + 16, 11, INK);
    linesAt(note.lines, MARGIN + 12, y + 31, 10.5, 14, INK);
    y += height;
  }
  if (!single) {
    line(MARGIN, FOOTER_Y, WIDTH);
    text('作業前後の写真記録', MARGIN, FOOTER_Y + 14, 9, MUTED);
  }
  return scene;
}

function photoRect(image, frame, adjustment) {
  const {zoom = 1, x = 0, y = 0} = adjustment || {};
  const scale = Math.min(frame.width / image.naturalWidth, frame.height / image.naturalHeight) * zoom;
  const width = image.naturalWidth * scale;
  const height = image.naturalHeight * scale;
  return {
    x:frame.x + (frame.width - width) / 2 + frame.width * x / 100,
    y:frame.y + (frame.height - height) / 2 + frame.height * y / 100,
    width, height
  };
}

function drawMarker(photo, circle, segment) {
  const {marker, imageRect:rect} = photo;
  if (!marker) return;
  const point = {x:rect.x + rect.width * marker.x, y:rect.y + rect.height * marker.y};
  if (marker.kind === 'circle') {
    circle(point, 10);
    return;
  }
  const dx = marker.x < .5 ? 1 : -1;
  const dy = marker.y < .5 ? 1 : -1;
  segment({x:point.x + dx * 24, y:point.y + dy * 24}, point);
  segment(point, {x:point.x + dx * 10, y:point.y});
  segment(point, {x:point.x, y:point.y + dy * 10});
}

function paintPreview(scene, metrics) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(PAGE.width * 2);
  canvas.height = Math.round(PAGE.height * 2);
  const ctx = canvas.getContext('2d', {alpha:false});
  ctx.scale(canvas.width / PAGE.width, canvas.height / PAGE.height);
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, PAGE.width, PAGE.height);
  for (const {x, y, width, height, fill} of scene.rects) {
    ctx.fillStyle = fill;
    ctx.fillRect(x, y, width, height);
  }
  for (const photo of scene.photos) {
    const {frame, imageRect:rect, image} = photo;
    ctx.save();
    ctx.beginPath();
    ctx.rect(frame.x, frame.y, frame.width, frame.height);
    ctx.clip();
    ctx.drawImage(photo.previewImage ?? image, rect.x, rect.y, rect.width, rect.height);
    ctx.lineCap = 'round';
    for (const [color, lineWidth] of [['#fff', 4.2], [MARK, 2.2]]) {
      ctx.strokeStyle = color;
      ctx.lineWidth = lineWidth;
      drawMarker(photo, (point, radius) => {
        ctx.beginPath();
        ctx.arc(point.x, point.y, radius, 0, 2 * Math.PI);
        ctx.stroke();
      }, (from, to) => {
        ctx.beginPath();
        ctx.moveTo(from.x, from.y);
        ctx.lineTo(to.x, to.y);
        ctx.stroke();
      });
    }
    ctx.restore();
  }
  for (const {value, x, y, size, fill} of scene.text) {
    ctx.fillStyle = fill;
    let left = x;
    for (const run of metrics.makeRuns(value, size)) {
      ctx.font = `${size}px ${run.supported ? '"' + FONT_FAMILY + '"' : FALLBACK_FONT}`;
      ctx.fillText(run.text, left, y);
      left += run.width;
    }
  }
  return canvas;
}

function rasterText(run, size, fill) {
  // Preserve characters outside the embedded font using the device's fallback font.
  const canvas = document.createElement('canvas');
  const padding = 2;
  const above = size * 1.45;
  const below = size * .5;
  const scale = 3;
  canvas.width = Math.ceil((run.width + padding * 2) * scale);
  canvas.height = Math.ceil((above + below) * scale);
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);
  ctx.fillStyle = fill;
  ctx.font = `${size}px ${FALLBACK_FONT}`;
  ctx.fillText(run.text, padding, above);
  return {data:canvas.toDataURL('image/png'), width:canvas.width / scale, height:canvas.height / scale, above, padding};
}

export async function createReportPdf(report, loadImage, maxPhotoBytes = Infinity) {
  const {lib, fontkit, bytes} = await loadResources();
  const pdf = await lib.PDFDocument.create({updateMetadata:false});
  pdf.registerFontkit(fontkit);
  pdf.setTitle(report.title || '作業前後のご報告');
  // The bundled font aligns glyph offsets so that short TrueType subsets render correctly.
  const font = await pdf.embedFont(bytes, {subset:true});
  const metrics = createTextMetrics(font);
  const photosBySource = new Map();
  const fallbackByText = new Map();
  let photoBytes = 0;
  let compressed = false;
  const color = hex => lib.rgb(...hex.slice(1).match(/../g).map(part => parseInt(part, 16) / 255));

  async function embedPhoto({image, source}) {
    if (photosBySource.has(source)) return photosBySource.get(source);
    const initialSize = sourceSize(source);
    let embedded;
    let blob;
    if (initialSize <= maxPhotoBytes) {
      try {
        if (source.startsWith('data:image/jpeg;')) embedded = await pdf.embedJpg(source);
        else if (source.startsWith('data:image/png;')) embedded = await pdf.embedPng(source);
      } catch {
        // Some legacy drafts contain images the browser can open but the PDF importer cannot read.
      }
    }
    if (!embedded || embedded.width !== image.naturalWidth || embedded.height !== image.naturalHeight) {
      blob = await fitPhotoBytes(image, initialSize, maxPhotoBytes);
      embedded = await pdf.embedJpg(await blob.arrayBuffer());
      compressed ||= Number.isFinite(maxPhotoBytes);
    }
    const entry = {embedded, blob};
    photosBySource.set(source, entry);
    photoBytes += blob?.size ?? initialSize;
    return entry;
  }

  async function drawPage(scene) {
    const page = pdf.addPage([PAGE.width, PAGE.height]);
    for (const {x, y, width, height, fill} of scene.rects) {
      page.drawRectangle({x, y:PAGE.height - y - height, width, height, color:color(fill)});
    }
    for (const photo of scene.photos) {
      const {frame, imageRect:rect} = photo;
      const {embedded:image} = await embedPhoto(photo);
      page.pushOperators(lib.pushGraphicsState(),
        lib.rectangle(frame.x, PAGE.height - frame.y - frame.height, frame.width, frame.height), lib.clip(), lib.endPath());
      page.drawImage(image, {x:rect.x, y:PAGE.height - rect.y - rect.height, width:rect.width, height:rect.height});
      for (const [stroke, thickness] of [['#ffffff', 4.2], [MARK, 2.2]]) {
        drawMarker(photo, (point, radius) => {
          page.drawCircle({x:point.x, y:PAGE.height - point.y, size:radius, borderColor:color(stroke), borderWidth:thickness, color:undefined});
        }, (from, to) => {
          page.drawLine({start:{x:from.x, y:PAGE.height - from.y}, end:{x:to.x, y:PAGE.height - to.y},
            color:color(stroke), thickness, lineCap:lib.LineCapStyle.Round});
        });
      }
      page.pushOperators(lib.popGraphicsState());
    }
    for (const {value, x, y, size, fill} of scene.text) {
      let left = x;
      for (const run of metrics.makeRuns(value, size)) {
        if (run.supported) {
          page.drawText(run.text, {x:left, y:PAGE.height - y, size, font, color:color(fill)});
        } else {
          const key = `${size} ${fill} ${run.text}`;
          if (!fallbackByText.has(key)) {
            const glyph = rasterText(run, size, fill);
            fallbackByText.set(key, {...glyph, data:await pdf.embedPng(glyph.data)});
          }
          const glyph = fallbackByText.get(key);
          page.drawImage(glyph.data, {
            x:left - glyph.padding, y:PAGE.height - y + glyph.above - glyph.height, width:glyph.width, height:glyph.height
          });
        }
        left += run.width;
      }
    }
  }

  return {
    async addPage(pair, index, count, withPreview) {
      const photos = await Promise.all(photoSides(pair).map(async side => ({
        source:pair[side],
        image:await loadImage(pair[side]),
        adjustment:pair[side + 'Adj'],
        marker:pair.markers?.[side]
      })));
      const scene = composePage(report, pair, photos, index, count, metrics);
      await drawPage(scene);
      if (!withPreview) return null;
      const urls = [];
      try {
        for (const photo of scene.photos) {
          const {blob} = photosBySource.get(photo.source);
          if (blob) {
            const url = URL.createObjectURL(blob);
            urls.push(url);
            photo.previewImage = await loadImage(url);
          }
        }
        return paintPreview(scene, metrics);
      } finally {
        for (const url of urls) URL.revokeObjectURL(url);
      }
    },
    get photoBytes() { return photoBytes; },
    get compressed() { return compressed; },
    async save() {
      return new Blob([await pdf.save({useObjectStreams:false})], {type:'application/pdf'});
    }
  };
}
