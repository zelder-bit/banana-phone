// The edit dialog: a new connection, or changes to a saved one.
import { $, el, toast } from './ui.js';
import { account, gatewayWho } from './shared.mjs';

const form = $('#edit-form');
const DEFAULT_PORT = { ssh: 22, rdp: 3389, vnc: 5900 };

// What this needs from the page: refresh, connect, and openInTree(folder), so the folder a connection is saved in shows it.
export function editDialog({ refresh, connect, openInTree }) {
  function editConn(c = { protocol: 'ssh' }) {
    const d = $('#edit-dlg');
    form.reset();
    $('#edit-title').textContent = c.id ? 'Edit connection' : 'New connection';
    for (const k of ['name', 'protocol', 'folder', 'host', 'port', 'username', 'domain', 'keyPath', 'gatewayHost', 'gatewayPort', 'gatewayUsername', 'gatewayDomain', 'serverFingerprint']) form.elements[k].value = c[k] ?? '';
    // The gateway's fields take room only for a connection that has one.
    form.elements.viaGateway.checked = !!c.gatewayHost;
    $('#edit-dlg .gateway-box').hidden = !c.gatewayHost;
    form.elements.viaGateway.onchange = (e) => { $('#edit-dlg .gateway-box').hidden = !e.target.checked; };
    form.elements.tags.value = (c.tags || []).join(', ');
    d.dataset.proto = c.protocol || 'ssh';
    form.elements.adminSession.checked = !!c.adminSession;
    form.elements.clipboard.value = c.clipboard || 'both';
    form.elements.port.placeholder = DEFAULT_PORT[d.dataset.proto] || '';
    form.elements.protocol.onchange = () => { d.dataset.proto = form.elements.protocol.value; form.elements.port.placeholder = DEFAULT_PORT[d.dataset.proto] || ''; };
    passwordHints(c);
    const shares = shareRows(c.shares);
    const cmds = editCmds(c.commands);
    d.showModal();
    $('#edit-dlg .edit-body').scrollTop = 0; // not where the last connection was left
    // Save on submit (Save, Save and connect, or Enter; Cancel is not a submit button). Not on close: Chromium can
    // deliver the close event late, after the dialog has already been reopened with other values.
    form.onsubmit = async (e) => {
      const andConnect = e.submitter?.value === 'connect'; // Enter presses Save, the first submit button
      const conn = readForm(c, shares, cmds);
      if (conn.folder) openInTree(conn.folder);
      const v = await window.bp.save(conn); // a refused save rejects (toasted), and nothing is connected
      refresh(v);
      if (andConnect) connect(v.result); // the saved connection's id, which main makes up for a new one
    };
  }

  return { editConn };
}

// What the two password boxes say while you type, and the choice to remove the saved password. Run once the form is filled in.
function passwordHints(c) {
  // Main keeps a saved gateway password only for the gateway and account it was saved for: say so while typing.
  const gwHint = () => {
    const f = form.elements;
    const same = gatewayWho(c) === gatewayWho({ gatewayHost: f.gatewayHost.value.trim(), gatewayPort: f.gatewayPort.value, gatewayUsername: f.gatewayUsername.value.trim() });
    f.gatewayPassword.placeholder = !c.hasGatewayPassword ? '' : same ? '•••••• (unchanged)' : 'Enter it again: the gateway changed';
  };
  gwHint();
  $('#edit-dlg .gateway-box').oninput = gwHint; // typing in any of its fields bubbles up to the box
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
}

// The "Shared folders" block of the dialog. Returns a function that reads the folders chosen in it.
function shareRows(saved) {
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
  for (const s of saved?.length ? saved : [{}]) shareRow(s);
  $('#share-add').onclick = () => { shareRow(); rows.lastChild.scrollIntoView({ block: 'nearest' }); }; // it may land below what fits
  // Rows left empty are not folders.
  return () => [...rows.children]
    .map((r) => ({ path: r.querySelector('[name=sharePath]').value, writable: r.querySelector('[name=shareWritable]').checked })).filter((s) => s.path);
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

// The connection as the dialog has it now, for main to save. c: what the dialog was opened with; shares(): from shareRows; cmds: from editCmds.
function readForm(c, shares, cmds) {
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
  conn.adminSession = conn.protocol === 'rdp' && f.adminSession.checked;
  conn.clipboard = f.clipboard.value; // kept for every type, so a limit survives a change to SSH and back
  if (conn.protocol === 'rdp') { // main drops all of it when the gateway host is empty
    Object.assign(conn, { gatewayHost: f.viaGateway.checked ? f.gatewayHost.value.trim() : '', gatewayPort: f.gatewayPort.value ? Number(f.gatewayPort.value) : undefined, gatewayUsername: f.gatewayUsername.value.trim(), gatewayDomain: f.gatewayDomain.value.trim(), serverFingerprint: f.viaGateway.checked ? f.serverFingerprint.value.trim() : '' });
    if (f.gatewayPassword.value) conn.gatewayPassword = f.gatewayPassword.value; // empty = keep existing
  }
  // No folder at all (or not RDP) = not shared.
  conn.shares = conn.protocol !== 'rdp' ? [] : shares();
  if (conn.protocol === 'ssh' || conn.protocol === 'local') {
    conn.commands = cmds.map((x) => ({ ...x, name: x.name.trim() || x.cmd.trim() })); // the store drops empty ones
    const empty = cmds.filter((x) => x.name.trim() && !x.cmd.trim()).length;
    if (empty) toast(`Not saved: ${empty} command${empty > 1 ? 's' : ''} with a name but nothing to run`);
  }
  return conn;
}
