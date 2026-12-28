// Pieces of interface that know nothing about connections, tabs or sessions: making elements, messages,
// the right-click menu, the box that asks for a name, and drag and drop. Any part of the page may use them.

export const $ = (s) => document.querySelector(s);
export const el = (tag, props = {}, ...kids) => {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids.filter((k) => k != null));
  return n;
};
const ICON = { ssh: 'banana', rdp: 'orange-slice', vnc: 'grapes', local: 'kiwi' };
export const icon = (p) => el('img', { src: `svg/${ICON[p] || 'lemon'}.svg`, alt: '' });

export function toast(msg, ms = 2600) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), ms);
}

// Cancel buttons are type=button so Enter submits the form's real action instead.
document.querySelectorAll('[data-cancel]').forEach((b) => (b.onclick = () => b.closest('dialog').close('cancel')));

// Any failed call to main (keyring, disk) shows up instead of failing silently.
export const errText = (e) => String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
addEventListener('unhandledrejection', (e) => toast(errText(e.reason)));

// The right-click menu, at the mouse. `items`: [label, what it does, a class if any], or '-' for a line between them.
export function menu(e, items) {
  e.preventDefault();
  const m = $('#menu');
  m.replaceChildren(...items.map((it) => it === '-' ? el('hr') : el('button', { textContent: it[0], className: it[2] || '', onclick: () => { m.hidden = true; it[1](); } })));
  m.hidden = false;
  m.style.left = Math.min(e.clientX, innerWidth - m.offsetWidth - 8) + 'px';
  m.style.top = Math.min(e.clientY, innerHeight - m.offsetHeight - 8) + 'px';
}
addEventListener('click', () => ($('#menu').hidden = true));
addEventListener('blur', () => ($('#menu').hidden = true));

export async function ask(title, value = '') {
  const d = $('#prompt-dlg');
  $('#prompt-title').textContent = title;
  $('#prompt-in').value = value;
  d.showModal();
  return new Promise((res) => {
    d.querySelector('form').onsubmit = () => res($('#prompt-in').value.trim()); // OK or Enter
    d.onclose = () => { if (!d.open) res(null); }; // Esc/Cancel; a late close arriving after a reopen is ignored
  });
}

// Drag and drop, once. `types` are the drag kinds this node accepts; `where(e, kind)` says what a drop
// here would do: nothing (falsy: not handled here, the event bubbles on), or { cls, drop(id) }.
export function dropZone(node, types, where) {
  const hit = (e) => { const k = types.find((t) => e.dataTransfer.types.includes(t)); const w = k && where(e, k); return w && { k, ...w }; };
  const clear = () => node.classList.remove('drop', 'drop-before');
  node.ondragover = (e) => {
    const h = hit(e);
    if (!h) return;
    e.preventDefault(); e.stopPropagation();
    clear();
    if (h.cls) node.classList.add(h.cls);
  };
  node.ondragleave = clear;
  node.ondrop = (e) => {
    clear();
    const h = hit(e);
    if (!h) return;
    e.stopPropagation(); // an outer zone (the tree: "top level") must not also act
    h.drop(e.dataTransfer.getData(h.k));
  };
}
