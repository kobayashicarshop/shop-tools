export function bindEditorDrag(entries, findDrop, move) {
  const preview = document.createElement('div');
  preview.className = 'editor-drag-preview';
  preview.inert = true;
  const line = document.createElement('div');
  line.className = 'editor-drop-line';
  for (const overlay of [preview, line]) overlay.setAttribute('aria-hidden', 'true');
  let drag;
  let frame;

  function cancel() {
    if (!drag) return;
    const { pointerId, placeholder } = drag;
    drag = undefined;
    cancelAnimationFrame(frame);
    window.removeEventListener('keydown', escape);
    window.removeEventListener('blur', cancel);
    delete placeholder.dataset.dragging;
    entries.classList.remove('is-reordering');
    preview.remove();
    preview.replaceChildren();
    line.remove();
    if (entries.hasPointerCapture(pointerId)) entries.releasePointerCapture(pointerId);
  }

  function escape(event) {
    if (event.key === 'Escape') cancel();
  }

  function draw() {
    if (!entries.isConnected) {
      cancel();
      return;
    }
    const { x, y, source, grabX, grabY } = drag;
    const { left, right } = entries.getBoundingClientRect();
    const edge = Math.min(100, window.innerHeight / 4);
    if (x >= left && x <= right) {
      const up = Math.max(0, edge - y);
      const down = Math.max(0, y - (window.innerHeight - edge));
      if (up || down) window.scrollBy(0, Math.round((down - up) / 6));
    }

    const target = findDrop(source, document.elementFromPoint(x, y), y);
    line.hidden = !target;
    if (target) {
      const box = target.anchor.getBoundingClientRect();
      line.style.width = box.width + 'px';
      line.style.transform = `translate(${box.left}px, ${target.before ? box.top : box.bottom}px)`;
    }
    const previewLeft = Math.max(4, Math.min(x - grabX, document.documentElement.clientWidth - preview.offsetWidth - 4));
    preview.style.transform = `translate(${previewLeft}px, ${y - grabY}px)`;
    frame = requestAnimationFrame(draw);
  }

  entries.addEventListener('pointerdown', event => {
    if (drag || !event.isPrimary || event.button !== 0) return;
    const handle = event.target.closest('.editor-drag-handle');
    if (!handle) return;
    const source = handle.closest('.editor-entry');
    const section = source.classList.contains('editor-section');
    const placeholder = section ? source.parentElement : source;
    const { clientX: x, clientY: y } = event;
    const { left, top, width } = source.getBoundingClientRect();
    drag = {
      source, placeholder, pointerId: event.pointerId, x, y, started: false,
      grabX: x - left, grabY: y - top, width
    };
    entries.classList.add('is-reordering');
    window.addEventListener('keydown', escape);
    window.addEventListener('blur', cancel);
    entries.setPointerCapture(event.pointerId);
    event.preventDefault();
  });

  entries.addEventListener('selectstart', event => {
    if (drag) event.preventDefault();
  });

  entries.addEventListener('pointermove', event => {
    if (drag?.pointerId !== event.pointerId) return;
    const { clientX: x, clientY: y } = event;
    if (!drag.started) {
      if (Math.hypot(x - drag.x, y - drag.y) < 6) return;
      drag.started = true;
      const card = drag.source.cloneNode(true);
      card.removeAttribute('data-reorder-id');
      preview.replaceChildren(card);
      preview.style.width = drag.width + 'px';
      drag.placeholder.dataset.dragging = '';
      line.hidden = true;
      document.body.append(preview, line);
      frame = requestAnimationFrame(draw);
    }
    Object.assign(drag, { x, y });
  });

  entries.addEventListener('pointerup', event => {
    if (drag?.pointerId !== event.pointerId) return;
    const { source, started } = drag;
    const { clientX: x, clientY: y } = event;
    const target = started && findDrop(source, document.elementFromPoint(x, y), y);
    cancel();
    if (target) move(source, target.beforeId);
  });

  for (const type of ['pointercancel', 'lostpointercapture']) {
    entries.addEventListener(type, event => {
      if (drag?.pointerId === event.pointerId) cancel();
    });
  }
  return cancel;
}
