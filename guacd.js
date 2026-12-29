// Runs guacd (in Docker, or the one installed on this computer) and a guacamole-lite websocket bridge on localhost, for RDP/VNC panes.
const { execFile, execFileSync, spawn } = require('child_process');
const net = require('net');
const crypto = require('crypto');
const url = require('url');
const GuacamoleLite = require('guacamole-lite');
const Crypt = require('guacamole-lite/lib/Crypt');
const ClientConnection = require('guacamole-lite/lib/ClientConnection');
require('./pagefilter'); // before any session: the page's requests for files never reach guacd
const { NAME, IMAGE, GUACD_PORT, docker } = require('./docker');
const { DRIVE, hold, ensureShare, endShareSessions, forgetShares } = require('./sharebox');
const { resolveHost } = require('./certificate');
const { clipboardWays, gatewayPort } = require('./renderer/shared.mjs');

const key = crypto.randomBytes(32); // per-launch: tokens die with the app

const portOpen = (port) => new Promise((resolve) => {
  const s = net.connect(port, '127.0.0.1');
  s.once('connect', () => { s.destroy(); resolve(true); });
  s.once('error', () => resolve(false));
});

async function startDockerGuacd() {
  // Reuse a running container only if it is the image this version expects.
  const running = await docker(['inspect', '-f', '{{.State.Running}} {{.Config.Image}}', NAME]).catch(() => '');
  if (running !== `true ${IMAGE}`) {
    await docker(['rm', '-f', NAME]).catch(() => {});
    await docker(['run', '-d', '--rm', '--name', NAME, '-p', `127.0.0.1:${GUACD_PORT}:4822`, IMAGE]);
    startedHere = true;
  }
  for (let i = 0; i < 50; i++) {
    if (await portOpen(GUACD_PORT)) return GUACD_PORT;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('guacd did not start listening on 127.0.0.1:4822');
}

// ---- without Docker: the guacd installed on this computer -----------------------
// Older guacds ignore settings they do not know. One that ignored cert-fingerprints would connect to a
// server whose certificate nobody checked, so anything older than the version tested here is not used.
const MIN_GUACD = [1, 6, 0];
// out: what `guacd -v` printed, e.g. "Guacamole proxy daemon (guacd) version 1.6.0". Returns '' if it will do, or why not.
function guacdTooOld(out) {
  const m = /version (\d+)\.(\d+)\.(\d+)/.exec(out);
  if (!m) return 'guacd is not installed on this computer';
  const older = MIN_GUACD.map((n, i) => Number(m[i + 1]) - n).find((d) => d !== 0) < 0;
  return older ? `the guacd installed on this computer is ${m.slice(1).join('.')}, and ${MIN_GUACD.join('.')} or newer is needed (an older one would not check the RDP server's certificate)` : '';
}
// -f: stay in the foreground, so it is our child and can be stopped. -b: reachable from this computer only.
const localGuacdArgs = (port) => ['-f', '-b', '127.0.0.1', '-l', String(port)];
// A port nothing is using, so a guacd service already on 4822 (Debian's package starts one) is not in the way.
const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer().once('error', reject);
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

let local; // the guacd process this launch started, if Docker is not installed
let quit = new AbortController(); // stopGuacd aborts it: that ends the guacd started here, and stops a start still under way
// shortcut: if banana-phone is killed outright (kill -9, a crash) this guacd stays on its localhost
// port until you log out; add a sweep like the shares' if that turns out to happen.
async function startLocalGuacd(signal) {
  const version = await new Promise((resolve) => execFile('guacd', ['-v'], { timeout: 10000 }, (err, stdout, stderr) => resolve(err ? '' : stdout + stderr)));
  const why = guacdTooOld(version);
  if (why) throw new Error(why);
  const port = await freePort();
  if (signal.aborted) throw new Error('banana-phone is quitting'); // stopGuacd ran meanwhile: do not start what nothing would stop
  const child = local = spawn('guacd', localGuacdArgs(port), { signal, stdio: ['ignore', 'ignore', 'pipe'] });
  let said = '', gone = false, up = false;
  child.stderr.on('data', (d) => { said = (said + d).slice(-500); }); // read always, so guacd never waits on a full pipe
  child.on('error', (e) => { said = e.message; gone = true; });
  // Once it has ended its port is free for any program to take, so the port is forgotten with it.
  child.on('exit', () => { gone = true; if (local === child) { local = null; if (up) starting = null; } });
  for (let i = 0; i < 50 && !gone; i++) {
    if (await portOpen(port)) { up = true; return port; }
    await new Promise((r) => setTimeout(r, 200));
  }
  child.kill();
  throw new Error(`guacd did not start listening on 127.0.0.1:${port}${said.trim() && `: ${said.trim()}`}`);
}

let starting; // a Promise of the port the plain guacd listens on
let startedHere = false; // only stop a guacd this launch created
// Docker first: there guacd is shut in a container, and that is the way that has been run for real.
// The guacd of this computer runs as you, so it is used only where Docker is not installed.
function ensureGuacd() {
  const { signal } = quit; // this launch's, taken now: a quit while Docker is still being tried must reach the guacd started after it
  return (starting ||= startDockerGuacd().catch((viaDocker) => {
    // A Docker that is installed and failed (not running, no permission, no image) is to be put right, not quietly swapped for the weaker way.
    if (viaDocker.code !== 'NO_DOCKER') throw new Error(`${viaDocker.message}\nThe guacd installed on this computer is used only when Docker is not installed.`);
    return startLocalGuacd(signal).catch((viaLocal) => {
      throw new Error(`RDP and VNC need Docker, or guacd ${MIN_GUACD.join('.')} or newer installed on this computer.\nDocker: ${viaDocker.message}\nguacd: ${viaLocal.message}`);
    });
  }).catch((e) => { starting = null; throw e; }));
}

// Forgets a guacd that was started and no longer answers (it died, or Docker restarted), so that the next call starts one.
async function forgetDeadGuacd() {
  const was = starting;
  if (!was) return;
  const port = await was.catch(() => null); // a start that failed has already cleared `starting` itself
  if (port && !(await portOpen(port)) && starting === was) starting = null; // unless someone else already started the next one
}

// guacamole-lite opens the socket to guacd itself; this sets it up the moment it exists, before any byte arrives.
// - UTF-8: guacamole-lite turns each chunk into text on its own, so a character whose bytes straddle two chunks
//   (clipboard text, file names) came out as two U+FFFD. With the encoding set, Node keeps the split bytes for the next chunk.
// - Nagle: mouse moves are tiny messages, and with Nagle's algorithm on each waits for guacd to acknowledge the one
//   before (8 ms typical, up to 40 ms, measured). For a share this does nothing (its connection is a unix socket),
//   and the `nc` hop inside the share's container keeps Nagle on.
const connect = ClientConnection.prototype.connect;
ClientConnection.prototype.connect = function (...args) {
  connect.apply(this, args);
  this.guacdClient.guacdConnection.setEncoding('utf8').setNoDelay(true);
};

let bridge, bridgeServer;
function ensureBridge() {
  if (bridge) return bridge;
  bridge = new Promise((resolve) => {
    const server = bridgeServer = new GuacamoleLite(
      { host: '127.0.0.1', port: 0, verifyClient },
      { host: '127.0.0.1', port: GUACD_PORT }, // where a token goes unless it names another guacd (a shared folder's, from sharebox.js)
      { crypt: { cypher: 'AES-256-CBC', key }, log: { level: 'ERRORS' }, maxInactivityTime: 0 },
    );
    server.webSocketServer.on('listening', () => resolve(server.webSocketServer.address().port));
  });
  return bridge;
}

// A token opens one websocket, within a minute of being made. The page holds every token it was
// given, and a token decides what guacd is told (which server, which folder), so one that worked
// twice would let the page open an agreed share again after you had taken it away.
const TOKEN_LIFE = 60000;
const tickets = new Map(); // a token's `once` -> { end: when it stops being good, release, timer: for a share's token (hold, in sharebox.js) }
function ticket(release) {
  for (const [t, { end }] of tickets) if (end < Date.now()) tickets.delete(t);
  const t = crypto.randomBytes(16).toString('hex');
  // A share's container is held for its token: until the token runs out unused, or else until its websocket has closed.
  const timer = release && setTimeout(() => { tickets.delete(t); release(); }, TOKEN_LIFE).unref();
  tickets.set(t, { end: Date.now() + TOKEN_LIFE, release, timer });
  return t;
}
// Asked by the websocket server before it accepts a connection, so a spent token never reaches guacamole-lite.
// It does two things: it checks the token, and for a share's token it hands the hold on the share's
// container (hold, in sharebox.js) from the token to the connection, to be let go when that closes.
function verifyClient(info) {
  try {
    const { token } = url.parse(info.req.url, true).query; // parsed the way guacamole-lite will parse it
    if (typeof token !== 'string') return false;
    const { once } = new Crypt('AES-256-CBC', key).decrypt(token);
    const t = tickets.get(once);
    tickets.delete(once);
    if (!(t?.end > Date.now())) return false;
    // The socket under the websocket, not guacamole-lite's 'close': that one is not sent for every way a connection can end.
    if (t.release) { clearTimeout(t.timer); info.req.socket.once('close', t.release); }
    return true;
  } catch {
    return false;
  }
}

// guacamole-lite decrypts as ASCII, so escape non-ASCII (e.g. "pässword") to \uXXXX first.
function encryptToken(obj) {
  const json = JSON.stringify(obj).replace(/[\u007f-\uffff]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv('aes-256-cbc', key, iv);
  const value = Buffer.concat([cipher.update(json, 'ascii'), cipher.final()]);
  return Buffer.from(JSON.stringify({ iv: iv.toString('base64'), value: value.toString('base64') })).toString('base64');
}

// cert: required for RDP (the result of rdpFingerprint), ignored for VNC.
// share: the folders to show the RDP server as a drive (see shareName in sharebox.js), already checked and agreed to. VNC has no drives.
// gateway: for an RDP connection that goes through one, { fingerprint: of the gateway's certificate, password }.
async function openRemote(conn, password, cert, share, { gateway } = {}) {
  if (conn.protocol !== 'rdp') share = null;
  conn = { ...conn }; // as it is now: a change made while Docker starts must not reach a session already agreed to
  let guacdPort; // guacamole-lite reads this from the token and calls net.connect(guacdPort, host), which takes a socket path too
  const release = share && hold(share); // before the first await: from here on the share's container is not stopped as idle
  try {
    if (share) {
      // Never the guacd of this computer: it runs as you and follows links, so nothing would keep the server inside the folder.
      guacdPort = await ensureShare(share).catch((e) => {
        throw e.code === 'NO_DOCKER' ? new Error('A shared folder needs Docker, which is not installed: its container is what keeps the remote computer inside that one folder. Install Docker, or take the shared folder off this connection.') : e;
      });
    } else {
      await forgetDeadGuacd();
      guacdPort = await ensureGuacd();
    }
    const port = await ensureBridge();
    // Behind a gateway the server's name is the gateway's to look up: it may mean nothing out here.
    // The gateway's own name is looked up here like any server's: guacd, in Docker, may not see /etc/hosts or a VPN's DNS.
    const names = gateway ? { gatewayHost: await resolveHost(conn.gatewayHost) } : { host: await resolveHost(conn.host) };
    const token = encryptToken({ once: ticket(release), connection: { type: conn.protocol, settings: remoteSettings({ ...conn, ...names }, password, cert, share, { gateway }), ...(guacdPort && { guacdPort }) } });
    return `ws://127.0.0.1:${port}/?token=${encodeURIComponent(token)}`;
  } catch (e) {
    release?.(); // no token was made, so nothing else would let go
    throw e;
  }
}

// guacd has a second way to move files: through the Guacamole connection itself, to and from the page.
// The folder is the whole feature here, so that way is closed. Left open, guacd makes a "Download"
// folder in your folder, and a file the remote side moves into it is sent to the page instead of
// being moved; the page takes no files, so the move would seem to work and do nothing.
const NO_TRANSFER = { 'disable-download': 'true', 'disable-upload': 'true' };
// The guacd connection parameters for one RDP or VNC connection.
function remoteSettings(conn, password, cert, share, { gateway } = {}) {
  const settings = { hostname: conn.host, port: String(conn.port || (conn.protocol === 'rdp' ? 3389 : 5900)), password: password || '' };
  if (conn.protocol === 'rdp') {
    Object.assign(settings, {
      username: conn.username || '', domain: conn.domain || '',
      // Exactly the security the server picked when checked: never 'any', which would let an
      // impostor fall back to legacy RDP (no certificate) and slip past the pinned fingerprint.
      security: cert.nla ? 'nla' : 'tls',
      // Accept exactly this certificate, self-signed or not; anything else is refused by FreeRDP in guacd.
      // Through a gateway guacd makes two TLS connections, to the gateway and (inside the tunnel) to the server,
      // and checks both against this one list: the server's certificate as the user wrote it down, the
      // gateway's as read a moment ago.
      'cert-fingerprints': [cert, gateway].filter(Boolean).map((c) => `sha256:${c.fingerprint}`).join(','),
      'resize-method': 'display-update',
    });
    if (conn.adminSession) settings.console = 'true'; // the server's console / admin session, like mstsc /admin
    if (gateway) Object.assign(settings, {
      'gateway-hostname': conn.gatewayHost, 'gateway-port': String(gatewayPort(conn)),
      'gateway-username': conn.gatewayUsername || '', 'gateway-domain': conn.gatewayDomain || '', 'gateway-password': gateway.password || '',
    });
    // The shared folder as a drive: "Shared on banana-phone" in Explorer, \\tsclient\Shared in a path. Several folders are folders in that one drive.
    if (share) Object.assign(settings, { 'enable-drive': 'true', 'drive-path': DRIVE, 'drive-name': 'Shared', 'client-name': 'banana-phone', ...NO_TRANSFER });
  } else if (conn.username) settings.username = conn.username;
  // The clipboard, RDP and VNC alike. guacd names the directions from the remote side's point of view: "copy" is
  // text leaving the remote desktop, "paste" is text going to it. What each word allows: clipboardWays in shared.mjs.
  const { toRemote, fromRemote } = clipboardWays(conn.clipboard);
  if (!fromRemote) settings['disable-copy'] = 'true';
  if (!toRemote) settings['disable-paste'] = 'true';
  return settings;
}

// Sync so it finishes before the process exits. Shared folders' containers always go: nothing else uses them.
function stopGuacd() {
  const names = [...(startedHere ? [NAME] : []), ...endShareSessions()];
  quit.abort(); // Node ends the guacd process spawned with this signal
  quit = new AbortController();
  local = starting = null;
  if (names.length) try { execFileSync('docker', ['stop', '-t', '1', ...names], { timeout: 10000, stdio: 'ignore' }); } catch {}
  forgetShares();
  bridgeServer?.close();
  bridge = bridgeServer = null;
  tickets.clear();
}

// ensureBridge is here for guacd.test.js alone, which sends a page's messages through the real bridge to see what comes out.
module.exports = { openRemote, remoteSettings, stopGuacd, encryptToken, key, guacdTooOld, localGuacdArgs, verifyClient, ticket, ensureBridge };
