// Remote desktops (RDP, VNC) through Guacamole: opening one in a pane, and what its menus offer.
import Guacamole from '../node_modules/guacamole-common-js/dist/esm/guacamole-common.js';
import { el, toast } from './ui.js';
import { shareClipboard, clean } from './clipboard.js';
import { sharingText, keysymsOf } from './shared.mjs';

// Ctrl+Alt+Del for a remote desktop, as the X11 keysyms of Control_L, Alt_L and Delete: pressed in that order, released in reverse.
// It has to be sent this way: this computer's own system takes the real key combination before the app sees it.
const CTRL_ALT_DEL = [0xFFE3, 0xFFE9, 0xFFFF];
export const isDesk = (p) => !!p?.guac && !p.failed; // a remote desktop whose session has not failed

// `app` is what this needs from the page: status, closePane, unfull, showPane, and
// gotClient(p), called once a pane has its Guacamole client.
export function remoteDesktops(app) {
  async function openRemote(p, c) {
    app.status(p, `Connecting to ${c.host}…`);
    const { url, notice, shared } = await window.bp.open(c.id);
    // What this session can reach on this computer is said out loud and stays on the pane's header.
    const folders = shared?.folders;
    const sharing = folders && sharingText(folders, c.host);
    if (notice || sharing) toast([notice, sharing].filter(Boolean).join(' · '), 12000); // long enough to compare the fingerprint
    if (sharing) {
      p.root.classList.add('sharing'); // keeps the header, and so the label, even when the pane has the tab to itself
      const writable = folders.filter((s) => s.writable).length;
      const label = `${folders.length > 1 ? `${folders.length} shared folders` : 'shared folder'}: ${writable === folders.length ? 'writable' : writable ? `${writable} writable` : 'read-only'}`;
      p.root.querySelector('.pane-head .t').after(el('span', { className: 'shared', textContent: label, title: sharing }));
    }
    if (p.closed) return; // pane closed while guacd was starting
    const [base, query] = url.split('?');
    const client = new Guacamole.Client(new Guacamole.WebSocketTunnel(base));
    const display = client.getDisplay();
    const wrap = el('div', { className: 'remote' }, display.getElement());
    p.body.append(wrap);
    p.body.tabIndex = 0;
    p.guac = client;
    app.gotClient(p); // if it went full screen while still starting, Ctrl+Alt+Del and the shared-folder label show from now on

    // Scale the remote screen to fit the pane, and ask the server to match the pane size.
    const fitDisplay = () => {
      const w = p.body.clientWidth, h = p.body.clientHeight;
      if (!w || !h) return;
      if (display.getWidth()) display.scale(Math.min(w / display.getWidth(), h / display.getHeight()));
    };
    let sizeTimer;
    const ro = new ResizeObserver(() => {
      fitDisplay();
      clearTimeout(sizeTimer);
      sizeTimer = setTimeout(() => p.body.clientWidth && client.sendSize(p.body.clientWidth, p.body.clientHeight), 300);
    });
    ro.observe(p.body);
    display.onresize = fitDisplay;

    const clip = shareClipboard(client, p.body, window.bp, c.clipboard);
    const fail = (msg) => { p.failed = true; app.unfull(p); app.status(p, msg, true); }; // the one way a remote session ends in error
    client.onstatechange = (s) => {
      if (s === 3) { p.up = true; app.status(p, null); clip.onConnected(); } // CONNECTED
      // A normal end (you signed out, or chose Disconnect) is guacd's `disconnect` with no `error` before it.
      // So a session that was up and ended without an error closes; one that never got up says so.
      // shortcut: if guacd itself dies, only the websocket closes and the pane freezes on its last frame; wire the tunnel's onerror if that matters.
      if (s === 5 && !p.closed && !p.failed) p.up ? app.closePane(p) : fail('Disconnected');
    };
    client.onerror = (e) => {
      if (e.code === 0) return; // an older guacd reports a normal end as status 0 (SUCCESS): the DISCONNECTED state above closes the pane
      fail(`${c.host}: ${e.message || 'connection error'}`);
    };

    const mouse = new Guacamole.Mouse(display.getElement());
    // The pointer is this computer's own cursor wearing the remote cursor's image, so it moves with your hand.
    // Guacamole's drawn cursor only moves on the page's next paint, a frame or more behind.
    display.oncursor = (canvas, x, y) => mouse.setCursor(canvas, x, y);
    // Hidden again on every event: guacd's `mouse` instruction turns the drawn cursor back on.
    mouse.onEach(['mousedown', 'mouseup', 'mousemove'], (e) => { display.showCursor(false); client.sendMouseState(e.state, true); });
    // Keyboard only reaches this pane while it has focus, so splits never share keystrokes.
    const kb = new Guacamole.Keyboard(p.body);
    kb.onkeydown = (k) => { client.sendKeyEvent(1, k); return false; };
    kb.onkeyup = (k) => client.sendKeyEvent(0, k);

    const dpi = Math.round(96 * devicePixelRatio);
    client.connect(`${query}&width=${p.body.clientWidth || 1024}&height=${p.body.clientHeight || 768}&dpi=${dpi}`);
    p.dispose = () => { p.closed = true; ro.disconnect(); kb.reset(); client.disconnect(); };
    p.body.focus();
  }

  // What a remote desktop offers in a menu. `to` names it when a menu lists several.
  const deskRows = (p, to = '') => [
    [`Send Ctrl+Alt+Del${to}`, () => sendCtrlAltDel(p)],
    [`Type clipboard${to}`, () => typeClipboard(p)],
  ];
  // The clipboard's text typed on a remote desktop as key presses, for where paste does not reach:
  // the Windows sign-in screen, a UAC prompt, a console with no clipboard.
  async function typeClipboard(p) {
    const text = clean((await window.bp.clipboardRead()) || '');
    if (!text) return toast('The clipboard has no text to type');
    if (text.length > 2000) return toast('The clipboard is too long to type (over 2000 characters)');
    if (!isDesk(p)) return; // the session ended while the clipboard was being read
    for (const k of keysymsOf(text)) { p.guac.sendKeyEvent(1, k); p.guac.sendKeyEvent(0, k); }
    app.showPane(p);
  }
  function sendCtrlAltDel(p) {
    for (const k of CTRL_ALT_DEL) p.guac.sendKeyEvent(1, k);
    for (const k of CTRL_ALT_DEL.toReversed()) p.guac.sendKeyEvent(0, k);
    app.showPane(p); // the click took the keyboard away from the remote screen
  }

  return { openRemote, deskRows, sendCtrlAltDel };
}
