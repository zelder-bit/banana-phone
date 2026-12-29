import { Terminal } from '../node_modules/@xterm/xterm/lib/xterm.mjs';
import { FitAddon } from '../node_modules/@xterm/addon-fit/lib/addon-fit.mjs';
import { clean } from './clipboard.js';
import { FRUITS, ICONS, inFolder, parentOf, matches, account, gatewayWho } from './shared.mjs';
import { isDesk, remoteDesktops } from './remote.js';
import { updates } from './update.js';
import { leaves, preset, kindOf, append, insert, map } from './layout.mjs';

const $ = (s) => document.querySelector(s);
const el = (tag, props = {}, ...kids) => {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids.filter((k) => k != null));
  return n;
};
const ICON = { ssh: 'banana', rdp: 'orange-slice', vnc: 'grapes', local: 'kiwi' };
const icon = (p) => el('img', { src: `svg/${ICON[p] || 'lemon'}.svg`, alt: '' });
const MAX_PANES = 8;

let view = { folders: [], folderIcons: {}, connections: [] };
let selected = null;

// Falling fruit behind the top bar: each fruit gets its own position, size, speed and sway.
function rain(fall, n = 10) {
  for (let i = 0; i < n; i++) {
    const img = el('img', { src: `svg/${FRUITS[Math.floor(Math.random() * FRUITS.length)]}.svg`, alt: '' });
    const vars = {
      '--left': `${(i * (100 / n) + 2 + Math.random() * 6).toFixed(1)}%`, // spread evenly, then jitter
      '--size': `${(16 + Math.random() * 6).toFixed(1)}px`,
      '--dur': `${(6 + Math.random() * 6).toFixed(2)}s`,
      '--delay': `${(-Math.random() * 12).toFixed(2)}s`, // negative: start mid-fall, not all at the top
      '--sway': `${((Math.random() < 0.5 ? -1 : 1) * (6 + Math.random() * 10)).toFixed(1)}px`,
    };
    for (const [k, v] of Object.entries(vars)) img.style.setProperty(k, v);
    fall.append(img);
  }
}
rain($('.top .fall'));

function toast(msg, ms = 2600) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), ms);
}

// ---------------------------------------------------------------- theme

const themeKey = 'bp-theme';
try { const t = localStorage.getItem(themeKey); if (t) document.documentElement.dataset.theme = t; } catch {}
$('#theme').onclick = () => {
  const dark = matchMedia('(prefers-color-scheme: dark)').matches;
  const cur = document.documentElement.dataset.theme || (dark ? 'dark' : 'light');
  const next = cur === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem(themeKey, next); } catch {}
  retheme();
};
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', retheme);

function termTheme() {
  const v = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  return {
    background: v('--term-bg'), foreground: v('--ink'), cursor: v('--orange'), cursorAccent: v('--term-bg'),
    selectionBackground: v('--peel') + '66',
    // ANSI colours from the fruit palette, so prompts stay readable on both themes.
    black: v('--muted'), brightBlack: v('--muted'),
    red: v('--berry'), brightRed: v('--berry'),
    green: v('--leaf'), brightGreen: v('--leaf'),
    yellow: v('--orange-deep'), brightYellow: v('--orange'),
    blue: '#3D7FC4', brightBlue: '#4A90D9', magenta: '#B4518F', brightMagenta: '#C963A3', cyan: '#2E9C9C', brightCyan: '#36B0B0',
    white: v('--ink'), brightWhite: v('--ink'),
  };
}
function retheme() {
  for (const t of tabs) for (const p of t.panes) if (p.term) p.term.options.theme = termTheme();
}

// ---------------------------------------------------------------- sidebar tree

// Collapse the whole sidebar (button or Ctrl+B); remembered between launches.
function setSide(collapsed) {
  document.body.classList.toggle('side-collapsed', collapsed);
  $('#toggle-side').setAttribute('aria-expanded', String(!collapsed));
  try { localStorage.setItem('bp-side', collapsed ? '1' : ''); } catch {}
}
$('#toggle-side').onclick = () => setSide(!document.body.classList.contains('side-collapsed'));
try { setSide(localStorage.getItem('bp-side') === '1'); } catch {}

// Drag the grip on its right edge to widen the sidebar (arrows also work, double-click resets); remembered too.
const SIDE_W = 270;
let sideW = SIDE_W; // the width you chose; the window can only narrow what is shown, never what is saved
function setSideW(px, save = true) {
  const w = Math.round(Math.max(180, Math.min(700, innerWidth * 0.6, px)));
  document.documentElement.style.setProperty('--side-w', w + 'px');
  Object.assign($('#side-grip'), { ariaValueNow: String(w), ariaValueMax: String(Math.round(Math.min(700, innerWidth * 0.6))) });
  if (save) { sideW = w; try { localStorage.setItem('bp-side-w', String(w)); } catch {} }
}
addEventListener('resize', () => setSideW(sideW, false)); // a smaller window narrows it, a bigger one gives it back
const grip = $('#side-grip');
grip.onpointerdown = (e) => {
  if (e.button !== 0) return; // left button only
  const start = e.clientX, w0 = $('#side').offsetWidth;
  grip.setPointerCapture(e.pointerId);
  grip.classList.add('dragging');
  document.body.classList.add('side-resizing'); // no slide animation while following the mouse
  grip.onpointermove = (m) => setSideW(w0 + m.clientX - start);
  grip.onlostpointercapture = () => { grip.onpointermove = null; grip.classList.remove('dragging'); document.body.classList.remove('side-resizing'); }; // after a release or a cancelled drag
};
grip.ondblclick = () => setSideW(SIDE_W);
grip.onkeydown = (e) => {
  const step = { ArrowLeft: -16, ArrowRight: 16 }[e.key];
  if (step) { e.preventDefault(); setSideW($('#side').offsetWidth + step); }
};
try { const w = Number(localStorage.getItem('bp-side-w')); if (w) setSideW(sideW = w, false); } catch {}

async function refresh(v) {
  view = v || (await window.bp.get());
  $('#keyring-warn').hidden = view.keyring !== 'basic_text';
  renderTree();
  render(); // tab group chips follow folder moves and icon changes
  $('#folder-list').replaceChildren(...view.folders.map((f) => el('option', { value: f })));
}

const openFolders = new Set(JSON.parse((() => { try { return localStorage.getItem('bp-open') || '[]'; } catch { return '[]'; } })()));
const saveOpen = () => { try { localStorage.setItem('bp-open', JSON.stringify([...openFolders])); } catch {} };

// Saved order = array order, so these do not sort.
const connsIn = (f) => view.connections.filter((c) => (c.folder || '') === f);
const kidsOf = (parent) => view.folders.filter((f) => parentOf(f) === parent);

function renderTree() {
  const build = (parent) => {
    const nodes = kidsOf(parent).map((f) => {
      const total = view.connections.filter((c) => inFolder(c.folder, f)).length;
      const sum = el('summary', {}, el('img', { className: 'folder-icon', src: `svg/${view.folderIcons[f] || 'crate'}.svg`, alt: '' }), el('span', { textContent: f.split('/').pop() }), el('span', { className: 'count', textContent: total }));
      sum.oncontextmenu = (e) => folderMenu(e, f);
      sum.draggable = true;
      sum.ondragstart = (e) => { e.stopPropagation(); e.dataTransfer.setData('bp/folder', f); };
      dropZone(sum, ['bp/conn', 'bp/folder'], (e, k) => k === 'bp/folder' && e.offsetY < sum.offsetHeight / 4
        ? { cls: 'drop-before', drop: (id) => moveTo(k, id, parentOf(f), f) } // top edge: in front of this folder
        : { cls: 'drop', drop: (id) => moveTo(k, id, f) });
      const d = el('details', { open: openFolders.has(f) }, sum, ...build(f), ...connsIn(f).map(connRow));
      d.ontoggle = () => { d.open ? openFolders.add(f) : openFolders.delete(f); saveOpen(); };
      return d;
    });
    return nodes;
  };
  $('#tree').replaceChildren(...build(''), ...connsIn('').map(connRow));
}

// Drop on the empty part of the list: back to the top level.
dropZone($('#tree'), ['bp/conn', 'bp/folder'], (e, k) => e.target === e.currentTarget && { drop: (id) => moveTo(k, id, '') });

function connRow(c) {
  const row = el('div', { className: 'conn' + (selected === c.id ? ' sel' : ''), draggable: true, tabIndex: 0, title: `${c.username ? c.username + '@' : ''}${c.host || 'local'}` },
    icon(c.protocol), el('span', { className: 'label', textContent: c.name }), el('span', { className: 'host', textContent: c.host || '' }));
  row.onclick = () => { selected = c.id; document.querySelectorAll('.conn.sel').forEach((n) => n.classList.remove('sel')); row.classList.add('sel'); };
  row.ondblclick = (e) => connect(c.id, e.shiftKey);
  row.onkeydown = (e) => { if (e.key === 'Enter') connect(c.id, e.shiftKey); };
  row.oncontextmenu = (e) => connMenu(e, c);
  row.ondragstart = (e) => e.dataTransfer.setData('bp/conn', c.id);
  dropZone(row, ['bp/conn'], (e, k) => ({ cls: 'drop-before', drop: (id) => moveTo(k, id, c.folder || '', c.id) }));
  return row;
}

// Drag and drop, once. `types` are the drag kinds this node accepts; `where(e, kind)` says what a drop
// here would do: nothing (falsy: not handled here, the event bubbles on), or { cls, drop(id) }.
function dropZone(node, types, where) {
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

// Move a connection (kind 'conn', id) or folder (kind 'folder', id = path) into folder `to` ('' = top level),
// in front of `before` (a connection id or folder path). `kind` may also be a drag type: 'bp/conn'.
async function moveTo(kind, id, to, before) {
  kind = kind.replace(/^bp\//, '');
  const v = await window.bp.move(kind, id, to, before);
  if (kind === 'folder') { // carry the open/closed state of the folder and its subfolders to their new paths
    for (const f of [...openFolders]) if (inFolder(f, id)) { openFolders.delete(f); openFolders.add(v.result + f.slice(id.length)); }
    saveOpen();
    for (const g of [...shutGroups]) if (g !== MIXED && inFolder(g, id)) { shutGroups.delete(g); shutGroups.add(v.result + g.slice(id.length)); } // and of its tab groups
  }
  refresh(v);
}

// Keyboard path: Move up / Move down among siblings `sibs` (ids or paths, in order). `before` is what the item
// lands in front of: up = the one above; down = two below, since the one just below is what it passes (undefined = last).
function moveRows(kind, id, to, sibs) {
  const i = sibs.indexOf(id), rows = [];
  if (i > 0) rows.push(['Move up', () => moveTo(kind, id, to, sibs[i - 1])]);
  if (i < sibs.length - 1) rows.push(['Move down', () => moveTo(kind, id, to, sibs[i + 2])]);
  return rows.length ? ['-', ...rows] : [];
}

// Cancel buttons are type=button so Enter submits the form's real action instead.
document.querySelectorAll('[data-cancel]').forEach((b) => (b.onclick = () => b.closest('dialog').close('cancel')));

// Any failed call to main (keyring, disk) shows up instead of failing silently.
const errText = (e) => String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
addEventListener('unhandledrejection', (e) => toast(errText(e.reason)));

// ---------------------------------------------------------------- context menus

function menu(e, items) {
  e.preventDefault();
  const m = $('#menu');
  m.replaceChildren(...items.map((it) => it === '-' ? el('hr') : el('button', { textContent: it[0], className: it[2] || '', onclick: () => { m.hidden = true; it[1](); } })));
  m.hidden = false;
  m.style.left = Math.min(e.clientX, innerWidth - m.offsetWidth - 8) + 'px';
  m.style.top = Math.min(e.clientY, innerHeight - m.offsetHeight - 8) + 'px';
}
addEventListener('click', () => ($('#menu').hidden = true));
addEventListener('blur', () => ($('#menu').hidden = true));

function connMenu(e, c) {
  // An open remote desktop of this connection (this tab's first), as runOn picks a terminal.
  const desk = findPane((x) => x.connId === c.id && isDesk(x));
  menu(e, [
    ...(desk ? [...deskRows(desk), '-'] : []),
    ['Connect in new tab', () => connect(c.id)],
    ['Connect in split', () => connect(c.id, true)],
    ...(c.protocol === 'ssh' || c.protocol === 'local' ? (c.commands || []).map((x) => [`Run: ${x.name}`, () => runOn(c.id, x.cmd)]) : []),
    ...moveRows('conn', c.id, c.folder || '', connsIn(c.folder || '').map((x) => x.id)),
    '-',
    ['Edit…', () => editConn(c)],
    ['Duplicate', () => { const { id, ...rest } = c; editConn({ ...rest, name: c.name + ' copy', copyPasswordFrom: c.hasPassword || c.hasGatewayPassword ? id : undefined }); }],
    ['Bulk edit everyone with this username…', () => openBulk('username', c.username || '')],
    ...(c.protocol === 'ssh' || c.protocol === 'rdp' ? [['Forget saved key', async () => toast(await window.bp.forgetHost(c.id) ? `Forgot the saved key of ${c.gatewayHost || c.host}; the next connect saves the new one` : 'No saved key for this host')]] : []),
    '-',
    ['Delete', async () => { if (confirm(`Delete "${c.name}"?`)) refresh(await window.bp.remove(c.id)); }, 'danger'],
  ]);
}

function folderMenu(e, f) {
  menu(e, [
    ['New connection here…', () => editConn({ folder: f, protocol: 'ssh' })],
    ['New subfolder…', () => newFolder(f + '/')],
    ['Open all in split', () => openFolder(f)],
    ['Change icon…', () => pickIcon(f)],
    ['Bulk edit this folder…', () => openBulk('folder', f)],
    ...moveRows('folder', f, parentOf(f), kidsOf(parentOf(f))),
    '-',
    ['Delete folder', async () => refresh(await window.bp.removeFolder(f)), 'danger'], // main refuses a non-empty one; the rejection toasts
  ]);
}

function pickIcon(f) {
  const d = $('#icon-dlg'), cur = view.folderIcons[f] || 'crate';
  $('#icon-grid').replaceChildren(...ICONS.map((n) => el('button', {
    type: 'button', className: 'pic', title: n, ariaLabel: n, ariaPressed: String(n === cur),
    onclick: async () => { d.close(); refresh(await window.bp.folderIcon(f, n)); },
  }, el('img', { src: `svg/${n}.svg`, alt: '' }))));
  d.showModal();
}

async function ask(title, value = '') {
  const d = $('#prompt-dlg');
  $('#prompt-title').textContent = title;
  $('#prompt-in').value = value;
  d.showModal();
  return new Promise((res) => {
    d.querySelector('form').onsubmit = () => res($('#prompt-in').value.trim()); // OK or Enter
    d.onclose = () => { if (!d.open) res(null); }; // Esc/Cancel; a late close arriving after a reopen is ignored
  });
}

async function newFolder(prefix = '') {
  const name = await ask('New folder', prefix);
  if (name) { openFolders.add(name); saveOpen(); refresh(await window.bp.addFolder(name.replace(/^\/+|\/+$/g, ''))); }
}
$('#new-folder').onclick = () => newFolder();

function openFolder(f) {
  const ids = view.connections.filter((c) => inFolder(c.folder, f)).map((c) => c.id);
  if (ids.length > MAX_PANES) toast(`Opening the first ${MAX_PANES} of ${ids.length}`);
  ids.slice(0, MAX_PANES).forEach((id, i) => connect(id, i > 0));
}

// ---------------------------------------------------------------- edit dialog

const form = $('#edit-form');
const DEFAULT_PORT = { ssh: 22, rdp: 3389, vnc: 5900 };

function editConn(c = { protocol: 'ssh' }) {
  const d = $('#edit-dlg');
  form.reset();
  $('#edit-title').textContent = c.id ? 'Edit connection' : 'New connection';
  for (const k of ['name', 'protocol', 'folder', 'host', 'port', 'username', 'domain', 'keyPath', 'gatewayHost', 'gatewayPort', 'gatewayUsername', 'gatewayDomain', 'serverFingerprint']) form.elements[k].value = c[k] ?? '';
  // Main keeps a saved gateway password only for the gateway and account it was saved for: say so while typing.
  const gwHint = () => {
    const f = form.elements;
    const same = gatewayWho(c) === gatewayWho({ gatewayHost: f.gatewayHost.value.trim(), gatewayPort: f.gatewayPort.value, gatewayUsername: f.gatewayUsername.value.trim() });
    f.gatewayPassword.placeholder = !c.hasGatewayPassword ? '' : same ? '•••••• (unchanged)' : 'Enter it again: the gateway changed';
  };
  gwHint();
  $('#edit-dlg .gateway-box').oninput = gwHint; // typing in any of its fields bubbles up to the box
  // The gateway's fields take room only for a connection that has one.
  form.elements.viaGateway.checked = !!c.gatewayHost;
  $('#edit-dlg .gateway-box').hidden = !c.gatewayHost;
  form.elements.viaGateway.onchange = (e) => { $('#edit-dlg .gateway-box').hidden = !e.target.checked; };
  form.elements.tags.value = (c.tags || []).join(', ');
  // Main keeps (or copies) a saved password only for the server and account it was saved for: say so while typing.
  const pwHint = () => {
    const f = form.elements;
    const same = account(c) === account({ protocol: f.protocol.value, host: f.host.value.trim(), port: Number(f.port.value), username: f.username.value.trim() });
    f.password.placeholder = !c.hasPassword ? '' : !same ? 'Enter it again: the server or account changed' : c.copyPasswordFrom ? '•••••• (copied)' : '•••••• (unchanged)';
  };
  pwHint();
  form.oninput = pwHint;
  $('#clear-pw').hidden = !c.hasPassword;
  form.elements.password.disabled = false;
  form.elements.clearPassword.onchange = (e) => { form.elements.password.disabled = e.target.checked; };
  d.dataset.proto = c.protocol || 'ssh';
  form.elements.adminSession.checked = !!c.adminSession;
  form.elements.clipboard.value = c.clipboard || 'both';
  // One row for each shared folder, and always at least one: an empty row shares nothing.
  const rows = $('#share-rows');
  const shareRow = (s = {}) => {
    // The path cannot be typed: main saves a share only for a folder chosen with Choose…, or one already saved.
    const input = el('input', { name: 'sharePath', type: 'text', readOnly: true, placeholder: 'None: nothing is shared', ariaLabel: 'Folder on this computer', value: s.path || '' });
    // Main shows the folder dialog and answers with the folder's real path, or rejects (toasted) if it may not be shared.
    const pick = el('button', { className: 'btn small share-pick', type: 'button', textContent: 'Choose…', onclick: async () => { const p = await window.bp.pickFolder(input.value); if (p) input.value = p; } });
    // Taking the last row out leaves an empty one, read-only again: nothing is shared.
    const drop = el('button', { className: 'btn small share-drop', type: 'button', textContent: '✕', title: 'Stop sharing this folder', ariaLabel: 'Stop sharing this folder', onclick: () => { row.remove(); if (!rows.children.length) shareRow(); } });
    const row = el('div', { className: 'row share-row' }, input, pick,
      el('label', { className: 'check', title: 'Let the remote computer change and delete files in this folder' }, el('input', { name: 'shareWritable', type: 'checkbox', checked: s.writable === true }), 'Can change files'),
      drop);
    rows.append(row);
  };
  rows.replaceChildren();
  for (const s of c.shares?.length ? c.shares : [{}]) shareRow(s);
  $('#share-add').onclick = () => shareRow();
  form.elements.port.placeholder = DEFAULT_PORT[d.dataset.proto] || '';
  form.elements.protocol.onchange = () => { d.dataset.proto = form.elements.protocol.value; form.elements.port.placeholder = DEFAULT_PORT[d.dataset.proto] || ''; };
  const cmds = editCmds(c.commands);
  d.showModal();
  // Save on submit (Save, Save and connect, or Enter; Cancel is not a submit button). Not on close: Chromium can
  // deliver the close event late, after the dialog has already been reopened with other values.
  form.onsubmit = async (e) => {
    const andConnect = e.submitter?.value === 'connect'; // Enter presses Save, the first submit button
    const f = form.elements;
    const conn = {
      id: c.id, name: f.name.value.trim(), protocol: f.protocol.value, folder: f.folder.value.trim().replace(/^\/+|\/+$/g, ''),
      host: f.host.value.trim(), port: f.port.value ? Number(f.port.value) : undefined, username: f.username.value.trim(),
      domain: f.domain.value.trim(), keyPath: f.keyPath.value.trim(),
      tags: f.tags.value.split(',').map((t) => t.trim()).filter(Boolean),
      copyPasswordFrom: c.copyPasswordFrom, // main copies the encrypted password unless a new one is given or the server or account differs
    };
    if (f.clearPassword.checked) conn.password = ''; // '' = remove the saved one
    else if (f.password.value) conn.password = f.password.value; // empty = keep existing (main drops it if the server or account changed)
    if (!conn.id) delete conn.id;
    if (conn.folder) { openFolders.add(conn.folder); saveOpen(); }
    conn.adminSession = conn.protocol === 'rdp' && f.adminSession.checked;
    conn.clipboard = f.clipboard.value; // kept for every type, so a limit survives a change to SSH and back
    if (conn.protocol === 'rdp') { // main drops all of it when the gateway host is empty
      Object.assign(conn, { gatewayHost: f.viaGateway.checked ? f.gatewayHost.value.trim() : '', gatewayPort: f.gatewayPort.value ? Number(f.gatewayPort.value) : undefined, gatewayUsername: f.gatewayUsername.value.trim(), gatewayDomain: f.gatewayDomain.value.trim(), serverFingerprint: f.viaGateway.checked ? f.serverFingerprint.value.trim() : '' });
      if (f.gatewayPassword.value) conn.gatewayPassword = f.gatewayPassword.value; // empty = keep existing
    }
    // Rows left empty are not folders. No folder at all (or not RDP) = not shared.
    conn.shares = conn.protocol !== 'rdp' ? [] : [...rows.children]
      .map((r) => ({ path: r.querySelector('[name=sharePath]').value, writable: r.querySelector('[name=shareWritable]').checked })).filter((s) => s.path);
    if (conn.protocol === 'ssh' || conn.protocol === 'local') {
      conn.commands = cmds.map((x) => ({ ...x, name: x.name.trim() || x.cmd.trim() })); // the store drops empty ones
      const empty = cmds.filter((x) => x.name.trim() && !x.cmd.trim()).length;
      if (empty) toast(`Not saved: ${empty} command${empty > 1 ? 's' : ''} with a name but nothing to run`);
    }
    const v = await window.bp.save(conn); // a refused save rejects (toasted), and nothing is connected
    refresh(v);
    if (andConnect) connect(v.result); // the saved connection's id, which main makes up for a new one
  };
}
// The "Saved commands" block of the edit dialog works on a copy of the list; Save stores the copy.
// The dropdown picks which command the three fields below it edit; its last entry starts a new one.
function editCmds(saved = []) {
  const cmds = saved.map((x) => ({ ...x }));
  const pick = $('#cmd-pick'), name = $('#cmd-name'), text = $('#cmd-text'), start = $('#cmd-start');
  let i = 0;
  const options = () => pick.replaceChildren(...cmds.map((x, j) => el('option', { value: j, textContent: x.name || x.cmd || '(empty)' })), el('option', { value: cmds.length, textContent: '＋ New command' }));
  const load = () => {
    options();
    pick.value = i;
    const x = cmds[i] || {};
    name.value = x.name || ''; text.value = x.cmd || ''; start.checked = !!x.onStart;
    $('#cmd-del').disabled = i >= cmds.length;
  };
  name.oninput = text.oninput = start.onchange = () => {
    cmds[i] = { name: name.value, cmd: text.value, onStart: start.checked }; // typing into "New command" creates it
    options();
    pick.value = i;
    $('#cmd-del').disabled = false;
  };
  pick.onchange = () => { i = Number(pick.value); load(); };
  $('#cmd-del').onclick = () => { cmds.splice(i, 1); i = Math.min(i, cmds.length); load(); };
  load();
  return cmds;
}

$('#new-conn').onclick = () => editConn({ protocol: 'ssh', folder: selectedFolder() });
const selectedFolder = () => view.connections.find((c) => c.id === selected)?.folder || '';

// ---------------------------------------------------------------- bulk edit

const bform = $('#bulk-form');
let bulkFilter = null;

function openBulk(by = 'username', value = '') {
  bform.reset();
  bform.elements.by.value = by;
  bform.elements.value.value = value;
  $('#bulk-err').hidden = true;
  bulkOptions();
  bulkPreview();
  $('#bulk-dlg').showModal();
}
$('#bulk').onclick = () => openBulk('username', view.connections.find((c) => c.id === selected)?.username || '');

function bulkOptions() {
  const vals = bform.elements.by.value === 'folder' ? view.folders : [...new Set(view.connections.map((c) => c.username).filter(Boolean))].sort();
  $('#bulk-values').replaceChildren(...vals.map((v) => el('option', { value: v })));
}
bform.elements.by.onchange = () => { bform.elements.value.value = ''; bulkOptions(); bulkPreview(); };
bform.elements.value.oninput = () => bulkPreview();

async function bulkPreview() {
  const by = bform.elements.by.value;
  const value = bform.elements.value.value.trim();
  bulkFilter = value || by === 'username' ? { [by]: value } : null; // empty folder would mean "everything"
  const rows = bulkFilter ? await window.bp.bulkPreview(bulkFilter) : [];
  $('#bulk-matches').replaceChildren(...rows.map((r) => el('label', {},
    el('input', { type: 'checkbox', checked: true, value: r.id }),
    el('span', { textContent: r.name }), el('span', { className: 'meta', textContent: `${r.username || '—'} · ${r.folder || 'no folder'}` }))));
}

$('#bulk-apply').onclick = async (e) => {
  e.preventDefault();
  const f = bform.elements;
  const err = (m) => { $('#bulk-err').textContent = m; $('#bulk-err').hidden = false; };
  const ids = [...document.querySelectorAll('#bulk-matches input:checked')].map((i) => i.value);
  if (!bulkFilter || !ids.length) return err('Nothing selected.');
  if (f.clearPassword.checked && (f.password.value || f.password2.value)) return err('Either set a new password or remove it, not both.');
  if (f.password.value !== f.password2.value) return err('Passwords do not match.');
  const patch = { username: f.username.value.trim() || undefined, password: f.password.value || undefined, domain: f.domain.value.trim() || undefined, clearPassword: f.clearPassword.checked };
  if (!patch.username && !patch.password && !patch.clearPassword && patch.domain === undefined) return err('Fill in at least one new value.');
  const what = patch.clearPassword ? 'Remove the saved password of' : 'Update';
  if (!confirm(`${what} ${ids.length} connection${ids.length > 1 ? 's' : ''}? A backup of the old file is kept.`)) return;
  const res = await window.bp.bulkApply({ ...bulkFilter, ids }, patch);
  $('#bulk-dlg').close();
  refresh(res);
  toast(`Updated ${res.result} connection${res.result === 1 ? '' : 's'} 🍌`);
};

// ---------------------------------------------------------------- quick search

const sIn = $('#search-in');
const sList = $('#search-list');
let hits = [];
let hitIdx = 0;

function openSearch() {
  sIn.value = '';
  runSearch();
  $('#search-dlg').showModal();
  sIn.focus();
}
$('#open-search').onclick = openSearch;

function runSearch() {
  hits = view.connections.filter((c) => matches(c, sIn.value)).slice(0, 50);
  hitIdx = 0;
  drawHits();
}
function drawHits() {
  sList.replaceChildren(...hits.map((c, i) => {
    const li = el('li', { role: 'option', ariaSelected: String(i === hitIdx) },
      icon(c.protocol), el('span', { textContent: c.name }),
      el('span', { className: 'meta', textContent: `${c.username ? c.username + '@' : ''}${c.host || 'local'} · ${c.folder || '—'}` }));
    li.onclick = (e) => { $('#search-dlg').close(); connect(c.id, e.shiftKey); };
    return li;
  }));
  sList.children[hitIdx]?.scrollIntoView({ block: 'nearest' });
}
sIn.oninput = runSearch;
sIn.onkeydown = (e) => {
  if (e.key === 'ArrowDown') { hitIdx = Math.min(hits.length - 1, hitIdx + 1); drawHits(); e.preventDefault(); }
  if (e.key === 'ArrowUp') { hitIdx = Math.max(0, hitIdx - 1); drawHits(); e.preventDefault(); }
  if (e.key === 'Enter' && hits[hitIdx]) { $('#search-dlg').close(); connect(hits[hitIdx].id, e.shiftKey); }
};

// ---------------------------------------------------------------- tabs and panes
// tab  = { id, tree, panes: [pane], active: pane, root: <div.split>, name? }
//        tree: how the panes are arranged (see layout.mjs). panes: the tree's panes in reading order.
// pane = { id, title, protocol, connId, root, body, term?, fit?, sid?, guac?, dispose() }

const tabs = [];
let current = null;
let picks = 0; // counts tab selections, so a collapsed group can show the tab picked last (t.picked)
// Groups the user collapsed, by group (folder path, '' or MIXED). Not saved: tabs do not outlive the app.
const shutGroups = new Set();
const hidden = new Set(); // tabs that a collapsed group is not showing, as last drawn
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const stage = $('#stage');

function newTab() {
  const t = { id: crypto.randomUUID(), tree: null, panes: [], active: null, root: el('div', { className: 'split' }) };
  stage.append(t.root);
  tabs.push(t);
  return t;
}

function selectTab(t) {
  if (fsPane && !t?.panes.includes(fsPane)) setFull(null);
  current = t;
  if (t) t.picked = ++picks;
  for (const x of tabs) x.root.hidden = x !== t;
  render(); // first: it moves the panes into place again, which takes the keyboard away from them
  if (t?.active) focusPane(t.active);
}

function render() {
  $('#empty').hidden = tabs.length > 0;
  // shortcut: an open tab counts as an active connection, even if its session has dropped; track per-pane state if that matters
  const juice = $('#juice');
  juice.classList.toggle('on', tabs.length > 0);
  juice.src = tabs.length ? 'juice-full.png' : 'juice-empty.png';
  juice.alt = tabs.length ? 'Connections active' : 'No active connections';
  $('#fullscreen').disabled = !current?.active;
  // Tabs of one folder sit together, in the sidebar's order; then tabs with no folder; then tabs that mix folders.
  const tree = treeOrder();
  const rank = (g) => (g === MIXED ? Infinity : g ? tree.indexOf(g) : tree.length);
  tabs.sort((a, b) => rank(groupOf(a)) - rank(groupOf(b))); // sort is stable, so each group keeps its opening order
  const groups = Map.groupBy(tabs, groupOf); // keeps the sorted order, group by group
  for (const g of shutGroups) if (!groups.has(g)) shutGroups.delete(g); // a group that empties starts open next time
  const several = groups.size > 1; // a "No folder" chip only matters next to other groups
  hidden.clear();
  $('#tabs').replaceChildren(...[...groups].flatMap(([g, list]) => {
    if (!(g || several) || list.length < 2) shutGroups.delete(g); // drawn open, so open it is: it must not fold by itself later
    const chip = g || several ? groupChip(g, list) : null;
    const shown = shutGroups.has(g) ? [standIn(list)] : list;
    for (const t of list) if (!shown.includes(t)) hidden.add(t);
    return [chip, ...shown.map(tabEl)].filter(Boolean);
  }));
  for (const t of tabs) layout(t);
  document.querySelectorAll('[data-layout]').forEach((b) => b.classList.toggle('on', current?.panes.length > 1 && kindOf(current.tree) === b.dataset.layout));
}

function tabEl(t) {
  const title = tabTitle(t);
  const tab = el('div', { className: 'tab' + (t === current ? ' active' : ''), title },
    icon(t.panes.length === 1 ? t.panes[0].protocol : 'mixed'), el('span', { className: 't', textContent: title }),
    el('button', { className: 'x', textContent: '×', title: 'Close tab', onclick: (e) => { e.stopPropagation(); closeTab(t); } }));
  tab.dataset.key = t.id;
  tab.onclick = () => selectTab(t);
  tab.onauxclick = (e) => { if (e.button === 1) closeTab(t); };
  tab.oncontextmenu = (e) => tabMenu(e, t);
  paneDrop(tab, () => t);
  return tab;
}

// A tab's group: the folder of its sessions ('' = none, e.g. local terminals), or MIXED when they differ.
// Looked up live, so moving a connection in the tree regroups its tab.
const MIXED = '*mixed';
function groupOf(t) {
  const fs = new Set(t.panes.map((p) => view.connections.find((c) => c.id === p.connId)?.folder || ''));
  return fs.size === 1 ? [...fs][0] : MIXED;
}
// Every folder in the order the sidebar draws them: each folder, then everything inside it.
const treeOrder = (parent = '') => kidsOf(parent).flatMap((f) => [f, ...treeOrder(f)]);
// The chip in front of a group's tabs. With two or more tabs, clicking it collapses the group into one tab.
function groupChip(g, list) {
  const chip = g === MIXED ? el('button', { className: 'tab-group', textContent: 'Mixed', title: 'Sessions from different folders' })
    : !g ? el('button', { className: 'tab-group', textContent: 'No folder', title: 'Local terminals and connections outside any folder' })
    : el('button', { className: 'tab-group', title: g }, el('img', { src: `svg/${view.folderIcons[g] || 'crate'}.svg`, alt: '' }), el('span', { textContent: g.split('/').pop() }));
  chip.dataset.key = 'group:' + g;
  const shut = shutGroups.has(g); // render() keeps only groups with a chip and two or more tabs in it
  if (list.length > 1) {
    chip.classList.add('folds');
    chip.ariaExpanded = String(!shut);
    chip.onclick = () => foldGroups(new Map([[g, !shut]]));
  }
  if (shut) { // the badge, drawn by CSS so the chip's text stays its name; it pops when a session joins the group
    chip.dataset.more = list.length - 1;
    if (list.length > shutSize.get(g) && !calm()) chip.animate([{ transform: 'scale(1.15)' }, { transform: 'none' }], SLIDE);
  }
  shutSize.set(g, shut ? list.length : Infinity);
  chip.oncontextmenu = (e) => groupMenu(e, g, list);
  return chip;
}
const shutSize = new Map(); // group -> its number of tabs when last drawn collapsed (Infinity: drawn open)
// The one tab a collapsed group shows: the one picked last, so the tab you are on stays in view.
const standIn = (list) => list.reduce((a, b) => ((b.picked || 0) > (a.picked || 0) ? b : a));

function groupMenu(e, g, list) {
  const all = [...new Set(tabs.map(groupOf))], others = all.filter((x) => x !== g);
  const foldable = others.filter((x) => !shutGroups.has(x) && tabs.filter((t) => groupOf(t) === x).length > 1);
  const shut = shutGroups.has(g);
  const folds = [
    ...(list.length > 1 ? [[shut ? 'Expand group' : 'Collapse group', () => foldGroups(new Map([[g, !shut]]))]] : []),
    ...(foldable.length ? [['Collapse other groups', () => foldGroups(new Map(foldable.map((x) => [x, true])))]] : []),
    ...(shutGroups.size ? [['Expand all groups', () => foldGroups(new Map(all.map((x) => [x, false])))]] : []),
  ];
  menu(e, [
    ...(folds.length ? [...folds, '-'] : []),
    [`Close ${list.length > 1 ? `all ${list.length} tabs` : 'tab'} in group`, () => list.forEach(closeTab), 'danger'],
  ]);
}

// Collapse (true) or expand (false) groups, and slide the tabs: hidden ones into their group's remaining tab,
// shown ones out of it, everything else to its new place. render() builds new tab elements, so this is FLIP:
// measure where each element is (First), render (Last), then animate each one from its old place (Invert, Play).
const SLIDE = { duration: 180, easing: 'cubic-bezier(.2, .8, .2, 1)' }; // the sidebar's .18s
const STAGGER = 20; // ms between tabs sliding into the same tab, so they visibly stack up
let sliding = [];
function foldGroups(changes) {
  const strip = $('#tabs');
  const before = new Map([...strip.children].map((n) => [n.dataset.key, n]));
  const was = new Map([...before].map(([k, n]) => [k, n.getBoundingClientRect()])); // mid-slide, this is where it is now
  for (const a of sliding) a.cancel();
  sliding = [];
  $('.tab-ghosts')?.remove();
  for (const [g, shut] of changes) shut ? shutGroups.add(g) : shutGroups.delete(g);
  render();
  if (current?.active) focusPane(current.active); // the chip took the keyboard on the click, and render() dropped it
  if (calm()) return;
  const box = strip.getBoundingClientRect();
  const now = new Map([...strip.children].map((n) => [n.dataset.key, n]));
  const is = new Map([...now].map(([k, n]) => [k, n.getBoundingClientRect()])); // before any slide starts moving them
  const lead = new Map(); // tab id -> the id of the tab its group shows when collapsed: where it folds to
  for (const list of Map.groupBy(tabs, groupOf).values()) for (const t of list) lead.set(t.id, standIn(list).id);
  // fill: a ghost holds its first frame through its delay and its last until it is removed; nothing else outlasts its slide
  const slide = (n, frames, delay = 0, fill = 'none') => sliding.push(n.animate(frames, { ...SLIDE, delay, fill }));
  for (const n of now.values()) { // still shown: from where it was, or (just shown) from where its group's tab was
    const from = was.get(n.dataset.key) || was.get(lead.get(n.dataset.key));
    if (!from) continue;
    const dx = from.left - is.get(n.dataset.key).left;
    if (was.has(n.dataset.key)) { if (dx) slide(n, [{ transform: `translateX(${dx}px)` }, { transform: 'none' }]); }
    else slide(n, [{ transform: `translateX(${dx}px) scale(.9)`, opacity: 0 }, { transform: 'none', opacity: 1 }]);
  }
  // Just hidden: their old elements are gone from the strip, so slide them as ghosts over it, into their group's tab.
  const ghosts = el('div', { className: 'tab-ghosts' });
  Object.assign(ghosts.style, { left: box.left + 'px', top: box.top + 'px', width: box.width + 'px', height: box.height + 'px' });
  const queued = new Map(); // stand-in id -> ghosts already sliding into it
  for (const [k, n] of before) {
    const to = !now.has(k) && is.get(lead.get(k)); // a closed tab or a chip that went away has nowhere to go
    if (!to) continue;
    const from = was.get(k), dx = to.left - from.left, order = queued.get(lead.get(k)) || 0;
    queued.set(lead.get(k), order + 1);
    Object.assign(n.style, { left: from.left - box.left + 'px', top: from.top - box.top + 'px', width: from.width + 'px', height: from.height + 'px' });
    ghosts.append(n);
    slide(n, [{ transform: 'none', opacity: 1 }, { transform: `translateX(${dx}px) scale(.9)`, opacity: 0 }], STAGGER * order, 'both');
  }
  if (!ghosts.children.length) return;
  document.body.append(ghosts);
  Promise.all(sliding.map((a) => a.finished)).then(() => ghosts.remove(), () => {}); // a cancel is fine: the next fold removes it
}

// The only places a tab's panes change, so t.panes always matches the tree.
function setTree(t, tree) { t.tree = tree; t.panes = leaves(tree); }
// Add a pane: beside the pane `beside` (to its right for dir 'h', below it for 'v'), or wherever the tab's layout puts it.
function addPane(t, p, beside, dir) {
  const kind = kindOf(t.tree);
  if (!t.panes.includes(beside)) beside = null;
  if (!beside && kind === 'custom') { // hand-made: split the active pane across its longer side
    beside = t.active;
    const { offsetWidth: w, offsetHeight: h } = beside.root;
    dir = h > w ? 'v' : 'h'; // a hidden tab measures 0 by 0, so there it is always side by side
  }
  setTree(t, beside ? insert(t.tree, p, beside, dir)
    : kind === 'v' || t.panes.length < 2 ? append(t.tree, p, kind) // one more in the row or column; dragged sizes stay
    : preset([...t.panes, p], 'grid')); // a third pane side by side would be narrow, and a grid's rows change length
  t.active = p;
}
function removePane(t, p) {
  setTree(t, map(t.tree, (x) => x !== p && x));
  if (t.active === p) t.active = t.panes[0] || null;
}

// Rebuild a tab's split from its tree.
function layout(t) {
  const single = t.panes.length === 1;
  t.root.className = 'split ' + (single ? 'single' : kindOf(t.tree));
  for (const p of t.panes) p.root.classList.toggle('active', p === t.active && !single);
  t.root.replaceChildren(...(t.tree ? [draw(t.tree)] : []));
}
// A pane draws as itself; a split as a flex box of its children with a gutter between each pair.
function draw(n, grow = '') {
  const box = n.pane ? n.pane.root : el('div', { className: 'node ' + n.dir }, ...n.children.flatMap((c, i) => [i ? gutter(n, i) : null, draw(c, n.sizes[i])]));
  box.style.flexGrow = grow;
  return box;
}

// Drag between two children of a split to resize them; the tree remembers the sizes.
// shortcut: the 80 px minimum is per child, so panes inside a nested child can get smaller; enforce it per pane if that bites.
function gutter(n, i) {
  const g = el('div', { className: 'gutter' });
  g.onpointerdown = (e) => {
    const a = g.previousElementSibling, b = g.nextElementSibling;
    const horiz = n.dir === 'h';
    const size = (n) => (horiz ? n.getBoundingClientRect().width : n.getBoundingClientRect().height);
    const total = size(a) + size(b);
    const start = horiz ? e.clientX : e.clientY;
    const sa = size(a);
    const grow = n.sizes[i - 1] + n.sizes[i];
    g.setPointerCapture(e.pointerId);
    g.classList.add('dragging');
    g.onpointermove = (m) => {
      const na = Math.max(80, Math.min(total - 80, sa + (horiz ? m.clientX : m.clientY) - start));
      a.style.flexGrow = n.sizes[i - 1] = (grow * na) / total;
      b.style.flexGrow = n.sizes[i] = grow - n.sizes[i - 1];
    };
    g.onpointerup = () => { g.onpointermove = null; g.classList.remove('dragging'); };
  };
  return g;
}

const tabTitle = (t) => t.name || (t.panes.length === 1 ? t.panes[0].title : `${t.panes.length} sessions`);

function setLayout(t, l) {
  setTree(t, preset(t.panes, l)); // equal sizes again
  render();
}
document.querySelectorAll('[data-layout]').forEach((b) => (b.onclick = () => current && setLayout(current, b.dataset.layout)));

// Right-click a tab. Sections that would be empty are left out, so no two separators touch.
function tabMenu(e, t) {
  const many = t.panes.length > 1, others = tabs.filter((x) => x !== t);
  // To its right as you see it: a collapsed group's hidden tabs go with the tab they fold into, so t's own stay.
  const right = tabs.slice(tabs.indexOf(t) + 1).filter((x) => !hidden.has(x) || groupOf(x) !== groupOf(t));
  const closeAll = (list) => () => list.forEach(closeTab);
  // A tab with one session has no pane header to right-click, so its remote desktops are offered here too.
  const desks = t.panes.filter(isDesk);
  const sections = [
    desks.flatMap((p) => deskRows(p, desks.length > 1 ? ` to ${p.title}` : '')),
    [
      ['Rename…', async () => { const n = await ask('Rename tab (empty = automatic)', t.name || ''); if (n !== null && tabs.includes(t)) { t.name = n; render(); } }],
      ['Reconnect', () => reconnect(t)],
      ['Duplicate', () => copyTab(t)],
    ],
    [
      ...(many ? [['Side by side', () => setLayout(t, 'h')], ['Stacked', () => setLayout(t, 'v')], ['Grid', () => setLayout(t, 'grid')]] : []),
      ...(others.length && t.panes.length < MAX_PANES ? [['Split all into this tab', () => mergeInto(t)]] : []),
      ...(many ? [['Give each session its own tab', () => explode(t)]] : []),
    ],
    [
      ...(others.length ? [['Close other tabs', closeAll(others)]] : []),
      ...(right.length ? [['Close tabs to the right', closeAll(right)]] : []),
      ['Close tab', () => closeTab(t), 'danger'],
    ],
  ];
  menu(e, sections.filter((s) => s.length).flatMap((s, i) => (i ? ['-', ...s] : s)));
}

// Open the same sessions again in a new tab with the same layout and name. A deleted connection is skipped.
function copyTab(t) {
  const t2 = newTab(), twin = new Map(); // twin: old pane -> its copy
  t2.name = t.name;
  for (const p of t.panes) { const n = t2.panes.length; connect(p.connId, false, t2); if (t2.panes.length > n) twin.set(p, t2.active); }
  if (!t2.panes.length) { dropTab(t2); selectTab(current); return null; }
  setTree(t2, map(t.tree, (p) => twin.get(p))); // the same arrangement and sizes
  render();
  return t2;
}
// Reconnect = a fresh copy in this tab's place, then close the old sessions. A session whose connection
// was deleted cannot be opened again, so it moves over still running instead of being closed.
function reconnect(t) {
  const t2 = copyTab(t);
  if (!t2) return toast('Nothing to reconnect: its connections were deleted');
  tabs.splice(tabs.indexOf(t2), 1);
  tabs.splice(tabs.indexOf(t), 0, t2);
  const kept = t.panes.filter((p) => p.connId !== 'local' && !view.connections.some((c) => c.id === p.connId));
  for (const p of kept) movePane(p, t2);
  if (kept.length) toast(`Kept ${kept.length} session${kept.length > 1 ? 's' : ''} whose connection was deleted, without reconnecting`);
  closeTab(t);
}

function focusPane(p) {
  const t = tabOf(p);
  if (!t) return;
  t.active = p;
  for (const x of t.panes) x.root.classList.toggle('active', x === p && t.panes.length > 1);
  (p.term || p.body).focus();
}

function movePane(p, to) {
  const from = tabOf(p);
  if (from === to) return;
  if (to && to.panes.length >= MAX_PANES) return toast(`A tab holds up to ${MAX_PANES} sessions`);
  const own = !to;
  to ||= newTab();
  removePane(from, p);
  addPane(to, p);
  if (!from.panes.length) dropTab(from);
  if (own) shutGroups.delete(groupOf(to)); // a session given its own tab shows up next to the tab it left, not folded away
  selectTab(to);
}

// Where pane headers can be dropped: a tab (join it) or empty tab bar (new tab).
function paneDrop(node, target) {
  dropZone(node, ['bp/pane'], () => ({ cls: 'drop', drop: (id) => { const p = allPanes().find((x) => x.id === id); if (p) movePane(p, target()); } }));
}
paneDrop($('#tabs'), () => null);
const allPanes = () => tabs.flatMap((t) => t.panes);
const tabOf = (p) => tabs.find((t) => t.panes.includes(p));
// An open pane that passes `ok`: the current tab's first, else any tab's.
const findPane = (ok) => current?.panes.find(ok) || allPanes().find(ok);
// Bring a pane's tab forward and give the pane the keyboard.
function showPane(p) {
  const t = tabOf(p);
  if (!t) return;
  if (t !== current) selectTab(t);
  focusPane(p);
}

function mergeInto(t) {
  for (const p of allPanes()) if (!t.panes.includes(p) && t.panes.length < MAX_PANES) movePane(p, t);
  selectTab(t);
}
function explode(t) {
  for (const p of t.panes.slice(1)) movePane(p, null);
  selectTab(t);
}
$('#merge').onclick = () => current && mergeInto(current);
$('#explode').onclick = () => current && explode(current);

// Full screen current: pin the active pane over the window (no re-parenting, so the session
// keeps running) and full-screen the real window. The pane's own ResizeObserver re-fits it.
let fsPane = null;
function setFull(p) { // p = the pane to full-screen, or null to leave; pane class, banana and real window change together
  if (p === fsPane) return;
  const was = fsPane;
  fsPane = p;
  was?.root.classList.remove('full');
  p?.root.classList.add('full');
  $('#fs-banana').hidden = !p;
  fsControls();
  window.bp.fullScreen(!!p);
  focusPane(p || was); // focusPane ignores a pane that is no longer in a tab
}
function fsControls() { // what sits under the banana is read from the full-screen pane each time, never remembered
  $('#fs-cad').hidden = !isDesk(fsPane);
  const label = fsPane?.root.querySelector('.pane-head .shared'); // the header's own label, which full screen hides
  $('#fs-shared').hidden = !label;
  $('#fs-shared').textContent = label?.textContent || '';
  $('#fs-shared').title = label?.title || '';
}
const unfull = (p) => { if (p === fsPane) setFull(null); }; // a pane that closes or ends leaves full screen
window.bp.onLeftFullScreen(() => setFull(null)); // e.g. a window manager shortcut took the window out of full screen
$('#fullscreen').onclick = () => current?.active && setFull(current.active);
$('#fs-back').onclick = () => setFull(null);
$('#fs-min').onclick = () => window.bp.minimize();
$('#fs-cad').onclick = () => sendCtrlAltDel(fsPane);

function closePane(p) {
  p.closed = true;
  unfull(p);
  p.dispose();
  const t = tabOf(p);
  if (!t) return;
  removePane(t, p);
  if (!t.panes.length) dropTab(t);
  selectTab(tabs.includes(current) ? current : tabs.at(-1) || null);
}
function closeTab(t) { for (const p of [...t.panes]) closePane(p); }
function dropTab(t) {
  tabs.splice(tabs.indexOf(t), 1);
  t.root.remove();
  if (current === t) current = tabs.at(-1) || null;
}

function makePane(title, protocol) {
  const p = { id: crypto.randomUUID(), title, protocol, dispose: () => {} };
  const head = el('div', { className: 'pane-head', draggable: true, title: 'Drag onto a tab to move this session' },
    icon(protocol), el('span', { className: 't', textContent: title }),
    el('button', { className: 'icon-btn small', textContent: '⇱', title: 'Own tab', onclick: () => movePane(p, null) }),
    el('button', { className: 'icon-btn small', textContent: '×', title: 'Close', onclick: () => closePane(p) }));
  head.ondragstart = (e) => e.dataTransfer.setData('bp/pane', p.id);
  head.oncontextmenu = (e) => {
    // What this kind of session offers of its own, then what every pane has.
    const own = isDesk(p) ? deskRows(p)
      : p.term && !p.ended ? cmdsOf(p.connId).map((x) => [`Run: ${x.name}`, () => { runCmd(p, x.cmd); focusPane(p); }]) : [];
    // Split right / down: another session of the same connection next to this one, inside this pane's space.
    const again = (p.connId === 'local' || view.connections.some((c) => c.id === p.connId)) && current.panes.length < MAX_PANES;
    const splits = again ? [['Split right', () => connect(p.connId, true, null, undefined, { beside: p, dir: 'h' })], ['Split down', () => connect(p.connId, true, null, undefined, { beside: p, dir: 'v' })]] : [];
    menu(e, [...own, ...(own.length ? ['-'] : []), ...splits, ['Own tab', () => movePane(p, null)], ['Close', () => closePane(p), 'danger']]);
  };
  p.body = el('div', { className: 'pane-body', tabIndex: -1 });
  p.root = el('div', { className: 'pane' }, head, p.body);
  p.root.addEventListener('pointerdown', () => focusPane(p), true);
  p.root.addEventListener('focusin', () => focusPane(p));
  return p;
}

function status(p, text, err = false) {
  p.body.querySelector('.status')?.remove();
  if (text == null) return;
  p.body.append(el('div', { className: 'status' + (err ? ' err' : '') }, el('img', { src: `svg/${err ? 'coconut' : 'banana'}.svg`, alt: '' }), el('div', { textContent: text })));
}

// Open a connection: new tab, or (split) beside the current tab's sessions, or into tab `into`.
// `at` says where in the tab: { beside: pane, dir: 'h' | 'v' } splits that pane.
// The pane is added synchronously, before any await: copyTab reads it from the tab right after calling this.
// `run`: a saved command to type in once the session is up.
async function connect(connId, split = false, into = null, run, at = {}) {
  const c = connId === 'local' ? { id: 'local', name: 'Terminal', protocol: 'local' } : view.connections.find((x) => x.id === connId);
  if (!c) return;
  const p = makePane(c.name, c.protocol);
  p.connId = c.id;
  let t = into || (split && current && current.panes.length < MAX_PANES ? current : newTab());
  addPane(t, p, at.beside, at.dir);
  selectTab(t);
  try {
    if (c.protocol === 'rdp' || c.protocol === 'vnc') await openRemote(p, c);
    else await openTerm(p, c, run);
  } catch (e) {
    status(p, errText(e), true);
  }
}

// Saved commands: typed into the session followed by Enter ('\r' is what the Enter key sends to a terminal).
const cmdsOf = (connId) => view.connections.find((c) => c.id === connId)?.commands || [];
const runCmd = (p, cmd) => p.sid && window.bp.write(p.sid, cmd + '\r');
// From the sidebar: in an open session of that connection (this tab's first), else in a new one.
function runOn(connId, cmd) {
  const p = findPane((x) => x.connId === connId && x.sid && !x.closed && !x.ended);
  if (!p) return connect(connId, false, null, cmd); // main types it in once the shell is ready
  runCmd(p, cmd);
  showPane(p);
}

// ---------------------------------------------------------------- terminals

const terms = new Map(); // session id -> pane

async function openTerm(p, c, run) {
  const term = new Terminal({ fontFamily: 'ui-monospace, "DejaVu Sans Mono", monospace', fontSize: 14, cursorBlink: true, theme: termTheme() });
  const fit = new FitAddon();
  term.loadAddon(fit);
  const box = el('div', { className: 'term' });
  p.body.append(box);
  term.open(box);
  fit.fit();
  p.term = term;
  p.fit = fit;
  const res = await window.bp.open(c.id, term.cols, term.rows, run); // main also types the "Run on start" commands
  if (p.closed) { window.bp.close(res.id); term.dispose(); return; } // pane closed while connecting
  p.sid = res.id;
  terms.set(p.sid, p);
  term.onData((d) => window.bp.write(p.sid, d));
  // Ctrl+Shift+C / Ctrl+Shift+V, as in most Linux terminals (plain Ctrl+C must stay "interrupt").
  term.attachCustomKeyEventHandler((e) => {
    if (e.type !== 'keydown' || !e.ctrlKey || !e.shiftKey) return true;
    const k = e.key.toLowerCase();
    if (k === 'c' && term.hasSelection()) { window.bp.clipboardWrite(term.getSelection()); return false; }
    if (k === 'v') { e.preventDefault(); window.bp.clipboardRead().then((t) => t && term.paste(clean(t))); return false; }
    return true;
  });
  term.onResize(({ cols, rows }) => window.bp.resize(p.sid, cols, rows));
  const ro = new ResizeObserver(() => { if (box.offsetWidth) fit.fit(); });
  ro.observe(box);
  p.dispose = () => { ro.disconnect(); window.bp.close(p.sid); terms.delete(p.sid); term.dispose(); };
  term.focus();
}

window.bp.onData((id, d) => terms.get(id)?.term.write(d));
window.bp.onExit((id, clean) => {
  const p = terms.get(id);
  if (!p) return;
  terms.delete(id);
  p.ended = true; // saved commands skip it from now on
  if (clean) return closePane(p); // you typed exit or logged out: the pane (and a tab left empty) goes too
  unfull(p);
  p.term.write('\r\n\x1b[2m[session ended — press any key to close]\x1b[0m');
  p.term.onKey(() => closePane(p));
});

// ---------------------------------------------------------------- remote desktops (remote.js)

const { openRemote, deskRows, sendCtrlAltDel } = remoteDesktops({ el, status, toast, closePane, unfull, showPane, gotClient: (p) => p === fsPane && fsControls() });

// ---------------------------------------------------------------- updates (update.js)

updates({ $, el, errText, openSessions: () => allPanes().length });

// ---------------------------------------------------------------- shortcuts

$('#new-term').onclick = (e) => connect('local', e.shiftKey);
addEventListener('keydown', (e) => {
  const remoteFocused = document.activeElement?.closest('.pane-body') && current?.active?.guac;
  if (e.ctrlKey && !e.shiftKey && e.key.toLowerCase() === 'k' && !remoteFocused) { e.preventDefault(); openSearch(); }
  if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 't') { e.preventDefault(); connect('local'); }
  if (e.ctrlKey && !e.shiftKey && e.key.toLowerCase() === 'b' && !remoteFocused) { e.preventDefault(); $('#toggle-side').click(); }
  if (e.ctrlKey && e.key === 'Tab' && tabs.length) {
    e.preventDefault();
    selectTab(tabs[(tabs.indexOf(current) + (e.shiftKey ? tabs.length - 1 : 1)) % tabs.length]);
  }
  if (e.ctrlKey && e.altKey && e.key.toLowerCase() === 'f' && (fsPane || current?.active)) { e.preventDefault(); e.stopPropagation(); setFull(fsPane ? null : current.active); }
  // Ctrl+Alt+Arrow: move focus between panes in this tab
  if (e.ctrlKey && e.altKey && e.key.startsWith('Arrow') && current?.panes.length > 1) {
    e.preventDefault();
    const i = current.panes.indexOf(current.active);
    const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1;
    focusPane(current.panes[(i + step + current.panes.length) % current.panes.length]);
  }
}, true);

refresh();
