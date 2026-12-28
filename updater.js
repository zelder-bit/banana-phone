// In-app updates: asks GitHub for the newest release, downloads its AppImage and puts it in place of the
// one that is running. No Electron here: main.js passes in Electron's `fetch` (which knows the system's
// proxy) and tests pass in their own.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const REPO = 'zelder-bit/banana-phone';
const PAGE = `https://github.com/${REPO}/releases/latest`; // "the releases page" in the dialog
const API = `https://api.github.com/repos/${REPO}/releases/latest`; // never a draft or a pre-release
const STALL = 60000; // give up when nothing arrives for this long; a slow download may take as long as it needs

// "0.10.0" is newer than "0.9.3": compared number by number, not as text. Anything but x.y.z is never newer.
function newer(a, b) {
  const [x, y] = [a, b].map((v) => /^(\d+)\.(\d+)\.(\d+)$/.exec(v)?.slice(1).map(Number));
  if (!x || !y) return false;
  const i = x.findIndex((n, j) => n !== y[j]);
  return i >= 0 && x[i] > y[i];
}

// What changed, from the notes GitHub writes: one line for each pull request, without its author and link.
const changes = (body) => String(body || '').split(/\r?\n/).filter((l) => /^[*-] /.test(l) && !/ made their first contribution /.test(l))
  .map((l) => l.slice(2).replace(/ by @\S+ in https:\/\/\S+$/, '').trim()).filter((l) => l && !/^Release \d/.test(l)).slice(0, 30);

// The newest release: { version, changes, file }. file is null when it has no AppImage that can be checked.
async function latest(fetch) {
  const res = await fetch(API, { headers: { accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(15000) })
    .catch((e) => { throw new Error(`Could not reach GitHub to look for updates (${e.message}).`); });
  if (res.status === 403 || res.status === 429) throw new Error('GitHub is not answering more update checks from this network for now. Try again in an hour.');
  if (!res.ok) throw new Error(`Could not look for updates: GitHub answered ${res.status}.`);
  const r = await res.json();
  const version = String(r.tag_name).replace(/^v/, '');
  const name = `banana-phone-${version}.AppImage`; // as electron-builder names it
  const a = (r.assets || []).find((x) => x.name === name);
  const sha256 = /^sha256:([0-9a-f]{64})$/.exec(a?.digest)?.[1];
  // The address is put together here, not taken from the answer.
  const file = sha256 && /^\d+\.\d+\.\d+$/.test(version) ? { url: `https://github.com/${REPO}/releases/download/v${version}/${name}`, size: a.size, sha256 } : null;
  return { version, changes: changes(r.body), file };
}

// The AppImage this process runs from: { file } or { why } it cannot be replaced.
// APPIMAGE alone is not proof: a program started from another AppImage (an editor's terminal, say) inherits
// that one's, and replacing it would destroy it. So our own program must lie in what that AppImage mounted (APPDIR).
function running({ APPIMAGE, APPDIR }, execPath) {
  const none = { why: 'This copy was not started from an AppImage, so it cannot replace itself. Get the new version from the releases page.' };
  if (!APPIMAGE || !APPDIR) return none;
  try {
    if (!fs.realpathSync(execPath).startsWith(fs.realpathSync(APPDIR) + path.sep)) return none;
    const file = fs.realpathSync(APPIMAGE); // a link to the AppImage stays a link
    try { fs.accessSync(path.dirname(file), fs.constants.W_OK); }
    catch { return { why: `banana-phone may not write to ${path.dirname(file)}, so it cannot replace itself there. Get the new version from the releases page.` }; }
    return { file };
  } catch { return { why: 'The AppImage banana-phone was started from has been moved or deleted. Get the new version from the releases page.' }; }
}

// Named after the process that writes it: a second banana-phone (another profile) may be updating the same AppImage.
const partOf = (target, pid = process.pid) => path.join(path.dirname(target), `.${path.basename(target)}.${pid}.update`);
const runs = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } }; // signal 0 only asks

// Removes what launches that were killed during a download left beside `target`.
function sweep(target) {
  const dir = path.dirname(target), start = `.${path.basename(target)}.`;
  for (const f of fs.readdirSync(dir)) {
    const pid = f.startsWith(start) && /^(\d+)\.update$/.exec(f.slice(start.length))?.[1];
    if (pid && (Number(pid) === process.pid || !runs(Number(pid)))) fs.rmSync(path.join(dir, f), { force: true });
  }
}

// Downloads `file` next to `target`, checks it, and only then renames it over `target`. A rename is all or
// nothing, and the running app keeps reading the old file, which the system keeps until it quits.
// The name stays the same, whatever version is in it, so that launchers and shortcuts keep working.
async function install(fetch, file, target, progress = () => {}, stall = STALL) {
  const part = partOf(target);
  const stop = new AbortController();
  let timer;
  const alive = () => { clearTimeout(timer); timer = setTimeout(() => stop.abort(new Error('nothing arrived for a while')), stall); };
  let out;
  try {
    alive();
    const res = await fetch(file.url, { signal: stop.signal });
    if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
    sweep(target);
    out = await fs.promises.open(part, 'wx', 0o600);
    const hash = crypto.createHash('sha256');
    let got = 0;
    for await (const chunk of res.body) {
      alive();
      got += chunk.length;
      if (got > file.size) break; // not the file that was announced: the check below says so
      hash.update(chunk);
      await out.writeFile(chunk);
      progress(got / file.size);
    }
    clearTimeout(timer);
    if (got !== file.size || hash.digest('hex') !== file.sha256) throw new Error('the file that arrived is not the one GitHub announced');
    await out.chmod((fs.statSync(target).mode & 0o777) | 0o100); // as the old one, and always runnable by you
    await out.sync(); // on the disk before it takes the old one's place
    await out.close();
    out = null;
    fs.renameSync(part, target);
  } catch (e) {
    const why = stop.signal.aborted ? stop.signal.reason : e;
    throw new Error(`The update was not installed, and nothing was changed: ${why.message}.`);
  } finally {
    clearTimeout(timer);
    await out?.close().catch(() => {});
    fs.rmSync(part, { force: true });
  }
}

// What to spawn so that `target` starts once this process has ended (at most 30 seconds from now). It has to
// wait: a second banana-phone gives way to the one that is running. sh, not Electron's app.relaunch, whose helper
// would run from the old AppImage while that is being unmounted. Nothing is pasted into the script.
// The exec first closes what sh inherited: one of those is how the old AppImage knows it is still in use, and it
// would stay mounted (and its deleted file on the disk) for as long as the new one runs.
const relaunch = (pid, target, args) => ['/bin/sh', ['-c',
  'pid=$1; shift; n=0; while kill -0 "$pid" 2>/dev/null && [ $n -lt 150 ]; do sleep 0.2; n=$((n+1)); done; exec 3>&- 4>&- 5>&- 6>&- 7>&- 8>&- 9>&-; exec "$@"', 'sh', String(pid), target, ...args]];

module.exports = { PAGE, newer, changes, latest, running, partOf, install, relaunch };
