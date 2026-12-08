const POINT_LIMIT = 4;
const INVALID_POINTS = '同じ4か所を同じ順番で選んでください。一直線に並ばない、離れた目印を選ぶと合わせやすくなります。';

function area(a, b, c) {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

function validPoints(points) {
  return Array.isArray(points) && points.length === POINT_LIMIT && points.every(point =>
    Array.isArray(point) && point.length === 2 && point.every(value => Number.isFinite(value) && value >= 0 && value <= 1));
}

export function fitPerspective(before, after) {
  if (!validPoints(before) || !validPoints(after)) throw new Error(INVALID_POINTS);
  for (const [i, j, k] of [[0,1,2], [0,1,3], [0,2,3], [1,2,3]]) {
    const from = area(before[i], before[j], before[k]);
    const to = area(after[i], after[j], after[k]);
    if (Math.abs(from) < .001 || Math.abs(to) < .001 || from * to < 0) throw new Error(INVALID_POINTS);
  }

  // Inverse warp: each coordinate on the BEFORE photo looks up a pixel on the AFTER photo.
  const rows = before.flatMap(([x, y], i) => {
    const [u, v] = after[i];
    return [[x,y,1,0,0,0,-u*x,-u*y,u], [0,0,0,x,y,1,-v*x,-v*y,v]];
  });
  for (let col = 0; col < 8; col++) {
    let pivot = col;
    for (let i = col + 1; i < 8; i++) {
      if (Math.abs(rows[i][col]) > Math.abs(rows[pivot][col])) pivot = i;
    }
    const divisor = rows[pivot][col];
    if (Math.abs(divisor) < 1e-9) throw new Error(INVALID_POINTS);
    [rows[pivot], rows[col]] = [rows[col], rows[pivot]];
    rows[col] = rows[col].map(value => value / divisor);
    for (let i = 0; i < 8; i++) {
      if (i === col) continue;
      const factor = rows[i][col];
      rows[i] = rows[i].map((value, j) => value - rows[col][j] * factor);
    }
  }
  const coefficients = rows.map(row => row[8]);
  const sign = Math.sign(1 + coefficients[6] * before[0][0] + coefficients[7] * before[0][1]);
  if (before.some(([x, y]) => sign * (1 + coefficients[6] * x + coefficients[7] * y) < 1e-6)) {
    throw new Error(INVALID_POINTS);
  }
  return {coefficients, sign};
}

function dimensions(image, longEdge) {
  const {naturalWidth, naturalHeight} = image;
  const factor = Math.min(1, longEdge / Math.max(naturalWidth, naturalHeight));
  return [Math.max(1, Math.round(naturalWidth * factor)), Math.max(1, Math.round(naturalHeight * factor))];
}

export function warpAfterPhoto(canvas, reference, photo, transform, longEdge = 1600) {
  const [sw, sh] = dimensions(photo, 3000);
  const [width, height] = dimensions(reference, longEdge);
  const source = document.createElement('canvas');
  try {
    source.width = sw;
    source.height = sh;
    const input = source.getContext('2d', {willReadFrequently:true});
    input.drawImage(photo, 0, 0, sw, sh);
    const pixels = input.getImageData(0, 0, sw, sh).data;
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    const output = ctx.createImageData(width, height);
    const [a, b, c, d, e, f, g, h] = transform.coefficients;
    const columns = Array.from({length:width}, (_, x) => (x + .5) / width);
    let covered = 0;

    for (let y = 0; y < height; y++) {
      const v = (y + .5) / height;
      for (let x = 0; x < width; x++) {
        const u = columns[x];
        const w = 1 + g*u + h*v;
        if (w * transform.sign < 1e-8) continue;
        const sx = (a*u + b*v + c) / w;
        const sy = (d*u + e*v + f) / w;
        if (sx < 0 || sx > 1 || sy < 0 || sy > 1) continue;
        const xx = Math.max(0, Math.min(sw - 1, sx*sw - .5));
        const yy = Math.max(0, Math.min(sh - 1, sy*sh - .5));
        const left = Math.floor(xx);
        const top = Math.floor(yy);
        const dx = xx - left;
        const dy = yy - top;
        const first = (top*sw + left)*4;
        const right = left < sw - 1 ? 4 : 0;
        const bottom = top < sh - 1 ? sw*4 : 0;
        const pixel = (y*width + x)*4;
        for (let channel = 0; channel < 4; channel++) {
          const i = first + channel;
          output.data[pixel + channel] =
            (pixels[i]*(1-dx) + pixels[i+right]*dx)*(1-dy) +
            (pixels[i+bottom]*(1-dx) + pixels[i+bottom+right]*dx)*dy;
        }
        covered++;
      }
    }
    if (covered < width*height*.015) throw new Error('写真が重なる範囲を確認できませんでした。同じ場所を4点選び直してください。');
    ctx.putImageData(output, 0, 0);
  } finally {
    source.width = 0;
    source.height = 0;
  }
}
