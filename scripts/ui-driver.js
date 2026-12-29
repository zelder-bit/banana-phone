// Drives the real app for the UI tests: starts it with a throwaway profile and speaks to its window through the
// Chrome DevTools Protocol (CDP), with real mouse and keyboard events.
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const electron = require('electron'); // in plain Node this is the path to the Electron binary

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// saved: what connections.json holds when the app starts (default: no file).
async function launch(saved) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-ui-'));
  if (saved) fs.writeFileSync(path.join(profile, 'connections.json'), JSON.stringify(saved));
  const args = ['--inspect=0', '.', '--remote-debugging-port=0', `--user-data-dir=${profile}`]; // --inspect: see `main` below
  if (process.env.CI) args.push('--no-sandbox'); // CI runners cannot set up Chromium's sandbox
  const proc = spawn(electron, args, { cwd: path.join(__dirname, '..'), stdio: ['ignore', 'ignore', 'pipe'] });
  const exited = new Promise((r) => proc.once('exit', r));
  let log = '';
  proc.stderr.on('data', (d) => { log += d; });
  // Runs an expression in the main process, through Node's inspector: for what no click in the page
  // can reach, such as the system's folder dialog. Gives back its value, if that is a string, number or the like.
  let inspector; // its address, set below once Node has printed it
  const main = (expr) => new Promise((resolve, reject) => {
    const ws = new WebSocket(inspector);
    ws.onerror = () => reject(new Error('could not connect to the main process'));
    ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: expr, includeCommandLineAPI: true } })); // which is what gives the expression `require`
    ws.onmessage = (e) => {
      const d = JSON.parse(e.data);
      if (d.id !== 1) return;
      ws.close();
      d.error || d.result.exceptionDetails ? reject(new Error(`main process: ${JSON.stringify(d.error || d.result.exceptionDetails)}`)) : resolve(d.result.result.value);
    };
  });
  const cleanup = async () => { proc.kill(); await exited; fs.rmSync(profile, { recursive: true, force: true }); };
  try {
    const app = await connect(proc, cleanup);
    // Node prints "Debugger listening on ws://…" on stderr too, but nothing says it comes before the window is ready.
    for (const end = Date.now() + 10000; !(inspector = /Debugger listening on (ws:\S+)/.exec(log)?.[1]); await sleep(50)) {
      if (Date.now() > end) throw new Error(`the main process's inspector did not start within 10 s:\n${log}`);
    }
    const onDisk = (name) => JSON.parse(fs.readFileSync(path.join(profile, 'connections.json'), 'utf8')).connections.find((c) => c.name === name);
    return Object.assign(app, { main, exited, onDisk }); // exited: settles when the app has ended; onDisk: a connection as this run's connections.json has it
  } catch (e) {
    await cleanup(); // never leave the app (or its profile) behind when start-up fails
    throw e;
  }
}

async function connect(proc, cleanup) {
  // Chromium prints "DevTools listening on ws://127.0.0.1:<port>/..." once it is ready.
  const port = await new Promise((resolve, reject) => {
    let err = '';
    proc.stderr.on('data', (d) => {
      err += d;
      const m = /DevTools listening on ws:\/\/[^:]+:(\d+)\//.exec(err);
      if (m) resolve(m[1]);
    });
    proc.on('exit', (code) => reject(new Error(`app exited (${code}) before DevTools was ready:\n${err}`)));
    setTimeout(() => reject(new Error(`DevTools did not start within 30 s:\n${err}`)), 30000).unref();
  });
  let page;
  for (let i = 0; i < 50 && !page; i++) {
    page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page');
    if (!page) await sleep(100);
  }
  if (!page) throw new Error('the app opened no window');
  // Node's built-in WebSocket (same API as in browsers).
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error('could not connect to DevTools')); });
  // Each request carries an id; the reply with the same id settles that request's Promise.
  const pending = new Map();
  let n = 0;
  ws.onmessage = (e) => {
    const d = JSON.parse(e.data);
    const p = pending.get(d.id);
    if (!p) return; // events, not replies
    pending.delete(d.id);
    d.error ? p.reject(new Error(d.error.message)) : p.resolve(d.result);
  };
  ws.onclose = () => { for (const p of pending.values()) p.reject(new Error('the app closed the DevTools connection')); pending.clear(); };
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++n;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
  await call('Emulation.setFocusEmulationEnabled', { enabled: true }); // behave as if the window has focus
  await call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] }); // slide, whatever this computer is set to
  const app = {
    async eval(expr) {
      const r = await call('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r.result.value;
    },
    async waitFor(expr, ms = 10000) {
      for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (await app.eval(expr)) return;
      const seen = await app.eval(`(async () => JSON.stringify({ tabs: ${count('.tab')}, panes: ${count('.pane')}, visible: ${visiblePanes}, dialogs: ${count('dialog[open]')},
        saved: (await window.bp.get()).connections.map((c) => c.name) }))()`);
      throw new Error(`timed out waiting for: ${expr}\n  page state: ${seen}`);
    },
    async center(selector) {
      const r = await app.eval(`(() => { const b = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; })()`);
      return { x: r[0], y: r[1] };
    },
    mouse: (type, { x, y }, extra = {}) => call('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, ...extra }),
    async click(selector, modifiers = 0) {
      const at = await app.center(selector);
      await app.mouse('mousePressed', at, { modifiers });
      await app.mouse('mouseReleased', at, { modifiers });
    },
    async drag(selector, dx, dy) {
      const from = await app.center(selector);
      await app.mouse('mousePressed', from);
      for (let i = 1; i <= 5; i++) await app.mouse('mouseMoved', { x: from.x + (dx * i) / 5, y: from.y + (dy * i) / 5 });
      await app.mouse('mouseReleased', { x: from.x + dx, y: from.y + dy });
    },
    async key(key, code = key, keyCode) {
      const k = { key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode };
      await call('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...k });
      if (key === 'Enter') await call('Input.dispatchKeyEvent', { type: 'char', text: '\r', ...k });
      await call('Input.dispatchKeyEvent', { type: 'keyUp', ...k });
    },
    type: (text) => call('Input.insertText', { text }),
    // Right-clicks `target` (a JavaScript expression in the page) and picks `item`; without one, the menu is only
    // looked at and hidden again. Returns what the menu offered.
    menu: (target, item) => app.eval(`(() => { ${target}.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 50, clientY: 50 }));
      const items = [...document.querySelectorAll('#menu button')], item = ${JSON.stringify(item ?? null)};
      if (item === null) document.querySelector('#menu').hidden = true; else items.find((b) => b.textContent === item).click();
      return items.map((b) => b.textContent); })()`),
    // Fills in fields of the open edit dialog, by name.
    fill: (fields) => app.eval(`(() => { const f = document.querySelector('#edit-form').elements;
      for (const [k, v] of Object.entries(${JSON.stringify(fields)})) f[k].value = v;
      f.protocol.dispatchEvent(new Event('change')); })()`),
    async close() { ws.close(); await cleanup(); },
  };
  await app.waitFor('document.readyState === "complete" && !!window.bp && document.querySelector("#new-term").getBoundingClientRect().width > 0');
  return app;
}
const SHIFT = 8; // CDP modifier bit
const count = (sel) => `document.querySelectorAll(${JSON.stringify(sel)}).length`;
const visiblePanes = 'document.querySelectorAll(".split:not([hidden]) .pane").length';
const size = (i, dim) => `document.querySelectorAll(".split:not([hidden]) .pane")[${i}].getBoundingClientRect().${dim}`;
// A connection's row in the sidebar, by the start of its name; and the tab in front. JavaScript expressions, like the others.
const connRow = (name) => `[...document.querySelectorAll('#tree .conn')].find((n) => n.textContent.startsWith('${name}'))`;
const activeTab = "document.querySelector('.tab.active')";

module.exports = { launch, sleep, SHIFT, count, visiblePanes, size, connRow, activeTab };
