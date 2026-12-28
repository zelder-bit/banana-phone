const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const updater = require('./updater');

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const NEW = Buffer.from('#!/bin/sh\necho new\n');
const release = (over = {}) => ({ tag_name: 'v0.6.0', body: '', assets: [{ name: 'banana-phone-0.6.0.AppImage', size: NEW.length, digest: `sha256:${sha(NEW)}` }], ...over });
const answers = (body, init) => async () => new Response(typeof body === 'string' || Buffer.isBuffer(body) || body instanceof ReadableStream ? body : JSON.stringify(body), init);

function sandbox(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-upd-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const target = path.join(dir, 'banana-phone-0.5.4.AppImage');
  fs.writeFileSync(target, 'old', { mode: 0o755 });
  return { dir, target };
}

test('newer compares versions number by number, and only x.y.z counts', () => {
  for (const [a, b, is] of [['0.5.5', '0.5.4', true], ['0.10.0', '0.9.3', true], ['1.0.0', '0.99.99', true], ['0.5.4', '0.5.4', false],
    ['0.5.3', '0.5.4', false], ['0.6.0-beta', '0.5.4', false], ['nonsense', '0.5.4', false], [undefined, '0.5.4', false]]) {
    assert.strictEqual(updater.newer(a, b), is, `${a} over ${b}`);
  }
});

test('changes keeps the pull request titles of GitHub\'s notes', () => {
  assert.deepStrictEqual(updater.changes("## What's Changed\r\n* Collapse tab groups by folder by @someone in https://github.com/a/b/pull/97\r\n* Release 0.5.4 by @someone in https://github.com/a/b/pull/98\n* @new made their first contribution in https://github.com/a/b/pull/1\n\n**Full Changelog**: https://github.com/a/b/compare/v1...v2"),
    ['Collapse tab groups by folder']);
  assert.deepStrictEqual(updater.changes(null), []);
});

test('latest reads the release, builds the address itself, and offers no file it could not check', async () => {
  const url = 'https://github.com/zelder-bit/banana-phone/releases/download/v0.6.0/banana-phone-0.6.0.AppImage';
  const r = release();
  r.assets[0].browser_download_url = 'https://elsewhere.test/x';
  assert.deepStrictEqual(await updater.latest(answers(r)), { version: '0.6.0', changes: [], file: { url, size: NEW.length, sha256: sha(NEW) } });
  assert.strictEqual((await updater.latest(answers(release({ assets: [] })))).file, null);
  assert.strictEqual((await updater.latest(answers(release({ assets: [{ ...release().assets[0], digest: null }] })))).file, null);
});

test('latest says in words why it failed', async () => {
  await assert.rejects(updater.latest(async () => { throw new Error('offline'); }), /Could not reach GitHub.*offline/);
  await assert.rejects(updater.latest(answers('', { status: 403 })), /Try again in an hour/);
  await assert.rejects(updater.latest(answers('', { status: 500 })), /answered 500/);
});

test('running: only an AppImage this very program was started from may be replaced', (t) => {
  const { dir, target } = sandbox(t);
  const mount = path.join(dir, 'mount');
  fs.mkdirSync(mount);
  const exe = path.join(mount, 'banana-phone');
  fs.writeFileSync(exe, '');
  assert.deepStrictEqual(updater.running({ APPIMAGE: target, APPDIR: mount }, exe), { file: target });
  const link = path.join(dir, 'link');
  fs.symlinkSync(target, link);
  assert.deepStrictEqual(updater.running({ APPIMAGE: link, APPDIR: mount }, exe), { file: target }, 'the link itself is left alone');
  assert.match(updater.running({}, exe).why, /not started from an AppImage/);
  // Run from source in the terminal of an editor that is itself an AppImage: that one is not ours to replace.
  assert.match(updater.running({ APPIMAGE: target, APPDIR: mount }, process.execPath).why, /not started from an AppImage/);
  fs.rmSync(target);
  assert.match(updater.running({ APPIMAGE: target, APPDIR: mount }, exe).why, /moved or deleted/);
});

test('install replaces the file under its old name, runnable, and reports progress', async (t) => {
  const { dir, target } = sandbox(t);
  const seen = [];
  const body = new ReadableStream({ start(c) { c.enqueue(NEW.subarray(0, 5)); c.enqueue(NEW.subarray(5)); c.close(); } });
  const gone = spawnSync('true').pid;
  fs.writeFileSync(updater.partOf(target, gone), 'left by a launch that was killed');
  const other = updater.partOf(target, process.ppid); // another copy's download, still under way
  fs.writeFileSync(other, 'theirs');
  await updater.install(answers(body), { url: 'x', size: NEW.length, sha256: sha(NEW) }, target, (p) => seen.push(p));
  assert.deepStrictEqual(fs.readFileSync(target), NEW);
  assert.strictEqual(fs.statSync(target).mode & 0o777, 0o755);
  assert.deepStrictEqual(seen, [5 / NEW.length, 1]);
  assert.deepStrictEqual(fs.readdirSync(dir), [path.basename(other), path.basename(target)], 'only the other copy\'s download is left beside it');
});

test('install changes nothing when the download is wrong, cut short, too long, refused or stalls', async (t) => {
  const { dir, target } = sandbox(t);
  const file = { url: 'x', size: NEW.length, sha256: sha(NEW) };
  const stalled = async (_url, { signal }) => new Response(new ReadableStream({ start(c) { signal.addEventListener('abort', () => c.error(signal.reason)); } }));
  for (const [fetch, why] of [
    [answers(Buffer.alloc(NEW.length)), /not the one GitHub announced/],
    [answers(NEW.subarray(1)), /not the one GitHub announced/],
    [answers(Buffer.concat([NEW, NEW])), /not the one GitHub announced/],
    [answers('', { status: 404 }), /answered 404/],
    [stalled, /nothing arrived/],
  ]) {
    await assert.rejects(updater.install(fetch, file, target, undefined, 200), (e) => why.test(e.message) && /nothing was changed/.test(e.message));
    assert.strictEqual(fs.readFileSync(target, 'utf8'), 'old');
    assert.deepStrictEqual(fs.readdirSync(dir), [path.basename(target)]);
  }
});

test('relaunch waits for the old process to end, then starts the file with its arguments as they are', async (t) => {
  const { dir } = sandbox(t);
  const out = path.join(dir, 'out'), app = path.join(dir, 'my $(app)');
  fs.writeFileSync(app, `#!/bin/sh\nprintf '%s|' "$@" > "${out}.tmp"; mv "${out}.tmp" "${out}"\n`, { mode: 0o755 });
  const old = spawn('sleep', ['30']);
  const [cmd, args] = updater.relaunch(old.pid, app, ['--no-sandbox', 'a b; $(c)']);
  const next = spawn(cmd, args);
  const ended = new Promise((r) => next.once('exit', r));
  await new Promise((r) => setTimeout(r, 600));
  assert.ok(!fs.existsSync(out), 'not while the old one runs');
  old.kill();
  await ended;
  assert.strictEqual(fs.readFileSync(out, 'utf8'), '--no-sandbox|a b; $(c)|');
});
