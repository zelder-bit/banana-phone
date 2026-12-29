// Terminals (SSH and local shells) through xterm.js: opening one in a pane, and what happens when its session ends.
import { Terminal } from '../node_modules/@xterm/xterm/lib/xterm.mjs';
import { FitAddon } from '../node_modules/@xterm/addon-fit/lib/addon-fit.mjs';
import { el } from './ui.js';
import { clean } from './clipboard.js';

export function termTheme() {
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

// What this needs from the page: closePane and unfull (leave full screen, if this pane has it).
export function terminals({ closePane, unfull }) {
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

  return { openTerm };
}
