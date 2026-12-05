export function* webLinks(text) {
  for (const match of text.matchAll(/\bhttps?:\/\/[^\s<>"'「」『』【】〈〉《》（）［］｛｝、。！？]+/giu)) {
    let address = match[0].replace(/[.,;:]+$/u, '');
    let extraClosing = (address.match(/\)/g)?.length ?? 0) - (address.match(/\(/g)?.length ?? 0);
    while (extraClosing > 0 && address.endsWith(')')) {
      address = address.slice(0, -1);
      extraClosing--;
    }
    let url;
    try { url = new URL(address); } catch { continue; }
    const start = match.index;
    yield { text: address, href: url.href, start, end: start + address.length };
  }
}
