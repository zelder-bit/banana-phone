const test = require('node:test');
const assert = require('node:assert');
const Crypt = require('guacamole-lite/lib/Crypt');
const { encryptToken, key } = require('./guacd');

test('token survives guacamole-lite decryption, non-ASCII password included', () => {
  const token = { connection: { type: 'rdp', settings: { hostname: 'dc01', password: 'pässwörd€', domain: 'CORP' } } };
  assert.deepStrictEqual(new Crypt('AES-256-CBC', key).decrypt(encryptToken(token)), token);
});

// A fake RDP server: answers the X.224 request, then speaks TLS with a throwaway self-signed certificate.
const net = require('net');
const tls = require('tls');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { X509Certificate } = require('crypto');
const { rdpFingerprint } = require('./guacd');

function fakeRdp(selected, extra = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-cert-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=fake-rdp', ...extra,
    '-keyout', path.join(dir, 'k.pem'), '-out', path.join(dir, 'c.pem')], { stdio: 'ignore' });
  const key = fs.readFileSync(path.join(dir, 'k.pem'));
  const cert = fs.readFileSync(path.join(dir, 'c.pem'));
  const server = net.createServer((s) => s.once('data', () => {
    s.write(Buffer.from([3, 0, 0, 19, 14, 0xd0, 0, 0, 0, 0, 0, 2, 0, 8, 0, selected, 0, 0, 0]));
    if (selected) new tls.TLSSocket(s, { isServer: true, key, cert }).on('error', () => {});
    else s.end();
  }));
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ server, port: server.address().port, fp: new X509Certificate(cert).fingerprint256 })));
}

test('rdpFingerprint returns the certificate fingerprint after the RDP-to-TLS switch', async () => {
  const { server, port, fp } = await fakeRdp(2); // 2 = server picked NLA
  try { assert.deepStrictEqual(await rdpFingerprint('127.0.0.1', port), { fingerprint: fp, nla: true }); } finally { server.close(); }
});

// Windows' self-signed RDP certificate allows only key encipherment. Electron's BoringSSL refuses that in a
// modern handshake (plain Node's OpenSSL does not), so run this file with `npm run test:electron` too.
test('rdpFingerprint reads a Windows-style certificate (key encipherment only)', async () => {
  const { server, port, fp } = await fakeRdp(2, ['-addext', 'keyUsage=keyEncipherment,dataEncipherment', '-addext', 'extendedKeyUsage=serverAuth']);
  try { assert.deepStrictEqual(await rdpFingerprint('127.0.0.1', port), { fingerprint: fp, nla: true }); } finally { server.close(); }
});

test('rdpFingerprint fails fast when the server hangs up or is not RDP', async () => {
  const hangUp = net.createServer((s) => s.once('data', () => s.end()));
  const ssh = net.createServer((s) => s.write('SSH-2.0-OpenSSH_9.6\r\n'));
  await Promise.all([hangUp, ssh].map((srv) => new Promise((r) => srv.listen(0, '127.0.0.1', r))));
  try {
    await assert.rejects(rdpFingerprint('127.0.0.1', hangUp.address().port), /closed the connection/);
    await assert.rejects(rdpFingerprint('127.0.0.1', ssh.address().port), /does not look like an RDP server/);
  } finally { hangUp.close(); ssh.close(); }
});

test('rdpFingerprint refuses servers that only offer legacy RDP security', async () => {
  const { server, port } = await fakeRdp(0);
  try { await assert.rejects(rdpFingerprint('127.0.0.1', port), /legacy RDP security/); } finally { server.close(); }
});

test('RDP settings: pinned certificate, and the admin (console) session only when asked', () => {
  const { remoteSettings } = require('./guacd');
  const cert = { fingerprint: 'AA:BB', nla: true };
  const base = { protocol: 'rdp', host: 'dc01', username: 'admin', domain: 'CORP' };
  const s = remoteSettings(base, 'pw', cert);
  assert.deepStrictEqual([s.security, s['cert-fingerprints'], s.port, 'console' in s], ['nla', 'sha256:AA:BB', '3389', false]);
  assert.strictEqual(remoteSettings({ ...base, adminSession: true }, 'pw', cert).console, 'true');
  assert.ok(!('console' in remoteSettings({ protocol: 'vnc', host: 'k', adminSession: true }, 'pw')));
});

test('the clipboard goes only the ways the connection allows, for RDP and VNC, and no way at all for a word not known', () => {
  const { remoteSettings } = require('./guacd');
  const cert = { fingerprint: 'AA:BB', nla: true };
  // [leaves the remote desktop (guacd: copy), reaches it (guacd: paste)]
  const ways = { both: [true, true], toRemote: [false, true], fromRemote: [true, false], off: [false, false], sideways: [false, false], true: [false, false], constructor: [false, false] };
  for (const conn of [{ protocol: 'rdp', host: 'dc01' }, { protocol: 'vnc', host: 'k' }]) {
    for (const [clipboard, want] of [[undefined, [true, true]], ['', [false, false]], [null, [false, false]], [['both'], [false, false]], ...Object.entries(ways)]) {
      const s = remoteSettings({ ...conn, clipboard }, 'pw', cert);
      assert.deepStrictEqual([s['disable-copy'] !== 'true', s['disable-paste'] !== 'true'], want, `${conn.protocol} ${clipboard}`);
    }
  }
});

test('through a gateway: both certificates pinned, NLA, the gateway named with its own account', () => {
  const { remoteSettings } = require('./guacd');
  const conn = { protocol: 'rdp', host: 'dc01.corp.internal', username: 'admin', gatewayHost: 'gw.example', gatewayUsername: 'me', gatewayDomain: 'CORP' };
  const s = remoteSettings(conn, 'pw', { fingerprint: 'AA:BB', nla: true }, null, { gateway: { fingerprint: 'CC:DD', password: 'gwpw' } });
  assert.deepStrictEqual([s.security, s['cert-fingerprints'], s.hostname, s.password], ['nla', 'sha256:AA:BB,sha256:CC:DD', 'dc01.corp.internal', 'pw']);
  assert.deepStrictEqual([s['gateway-hostname'], s['gateway-port'], s['gateway-username'], s['gateway-domain'], s['gateway-password']], ['gw.example', '443', 'me', 'CORP', 'gwpw']);
  assert.strictEqual(remoteSettings({ ...conn, gatewayPort: 8443 }, 'pw', { fingerprint: 'AA:BB', nla: true }, null, { gateway: { fingerprint: 'CC:DD' } })['gateway-port'], '8443');
  // Without the gateway's certificate in hand there is no gateway: saved fields alone do not make one.
  assert.ok(!Object.keys(remoteSettings(conn, 'pw', { fingerprint: 'AA:BB', nla: true })).some((k) => k.startsWith('gateway-')));
});

test("tlsFingerprint reads a gateway's certificate, and fails fast on what is not TLS", async () => {
  const { tlsFingerprint } = require('./guacd');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-cert-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=fake-gateway',
    '-keyout', path.join(dir, 'k.pem'), '-out', path.join(dir, 'c.pem')], { stdio: 'ignore' });
  const cert = fs.readFileSync(path.join(dir, 'c.pem'));
  const gateway = tls.createServer({ key: fs.readFileSync(path.join(dir, 'k.pem')), cert }, (s) => s.on('error', () => {}));
  const hangUp = net.createServer((s) => s.end());
  await Promise.all([gateway, hangUp].map((srv) => new Promise((r) => srv.listen(0, '127.0.0.1', r))));
  try {
    assert.strictEqual(await tlsFingerprint('127.0.0.1', gateway.address().port), new X509Certificate(cert).fingerprint256);
    assert.strictEqual(await tlsFingerprint('localhost', gateway.address().port), new X509Certificate(cert).fingerprint256);
    await assert.rejects(tlsFingerprint('127.0.0.1', hangUp.address().port), /127\.0\.0\.1:\d+: /);
  } finally { gateway.close(); hangUp.close(); }
});

// ---- shared folders ----

// A share as main.js hands it over (see shareName in guacd.js), with one folder in it.
const one = (folder, rest = {}) => ({ ...rest, folders: [folder] });

test('the drive is on only for an RDP connection that was given a share', () => {
  const { remoteSettings } = require('./guacd');
  const cert = { fingerprint: 'AA:BB', nla: true };
  const rdp = { protocol: 'rdp', host: 'dc01' };
  const s = remoteSettings(rdp, 'pw', cert, { path: '/home/u/Projects' });
  // The path guacd gets is the mount point in its container, never the folder's real path.
  assert.deepStrictEqual([s['enable-drive'], s['drive-path'], s['drive-name'], s['client-name']], ['true', '/drive', 'Shared', 'banana-phone']);
  assert.ok(!JSON.stringify(s).includes('/home/u'));
  // Files move through the folder only: guacd's own transfer through the page is off, and with it the "Download" folder it would make.
  assert.deepStrictEqual([s['disable-download'], s['disable-upload']], ['true', 'true']);
  for (const plain of [remoteSettings(rdp, 'pw', cert), remoteSettings({ protocol: 'vnc', host: 'k' }, 'pw', undefined, { path: '/x' })]) {
    assert.ok(!Object.keys(plain).some((k) => /drive|client-name|disable-/.test(k)));
  }
});

test("a share's container sees only that folder, read-only by default, as you, with no port", () => {
  const { shareRunArgs, shareName, shareNet } = require('./guacd');
  const args = shareRunArgs('n', one({ path: '/home/u/My Files' }));
  const after = (a, flag) => a[a.indexOf(flag) + 1];
  assert.strictEqual(after(args, '--mount'), 'type=bind,source=/home/u/My Files,target=/drive,readonly,bind-recursive=readonly,bind-propagation=rprivate');
  assert.strictEqual(after(args, '--user'), `${process.getuid()}:${process.getgid()}`);
  assert.strictEqual(after(args, '--cap-drop'), 'ALL');
  assert.strictEqual(after(args, '--security-opt'), 'no-new-privileges');
  assert.ok(!args.some((a) => /^(-p|-P|--publish|--publish-all|-v|--volume|--privileged|--net$|--net=|--network=)/.test(a)));
  // On this launch's own network, never Docker's default bridge or the host's, and with a limit on memory (and no swap on top).
  assert.strictEqual(shareNet(), `banana-phone-guacd-${process.getuid()}-${process.pid}`);
  assert.deepStrictEqual(args.filter((a, i) => args[i - 1] === '--network'), [shareNet()]);
  assert.match(after(args, '--memory'), /^\d+[mg]$/);
  assert.strictEqual(after(args, '--memory-swap'), after(args, '--memory'));
  // In the groups you are in, so a folder you reach through one of them is not empty over there.
  const added = args.flatMap((a, i) => (a === '--group-add' ? [Number(args[i + 1])] : []));
  assert.deepStrictEqual(added, process.getgroups().filter((g) => g !== process.getgid()));
  // Nothing of its own to write to: its files read-only, /tmp in memory, a limit on how many processes.
  assert.ok(args.includes('--read-only'));
  assert.strictEqual(after(args, '--tmpfs'), `/tmp:uid=${process.getuid()},gid=${process.getgid()},mode=700`); // the home FreeRDP writes to
  assert.match(after(args, '--pids-limit'), /^\d+$/);
  assert.strictEqual(args.filter((a) => a === '--mount').length, 1);
  assert.deepStrictEqual(args.slice(-2), ['-b', '127.0.0.1']); // guacd on the container's own loopback
  assert.match(args.at(-3), /^guacamole\/guacd:1\.6\.0@sha256:[0-9a-f]{64}$/); // by digest: a tag can be pointed at another image
  // Writable only when asked in so many words.
  assert.strictEqual(after(shareRunArgs('n', one({ path: '/srv/x', writable: true })), '--mount'), 'type=bind,source=/srv/x,target=/drive');
  for (const writable of [undefined, null, false, 'true', 1, {}]) assert.match(after(shareRunArgs('n', one({ path: '/srv/x', writable })), '--mount'), /,target=\/drive,readonly,bind-recursive=readonly,/);
  // A path that could add mount options of its own, or is no path at all, starts nothing.
  for (const bad of ['relative/x', '', '/a,readonly=false', '/a,source=/', '/a"b', '/a\nb', '/a\u0000b', undefined, null, 42, ['/a']]) {
    assert.throws(() => shareRunArgs('n', one({ path: bad })), /cannot be shared/, String(bad));
  }
  for (const none of [undefined, null, {}, { path: '/a' }, { folders: [] }, { folders: '/a' }, one(undefined), one(null)]) assert.throws(() => shareRunArgs('n', none), /cannot be shared/, JSON.stringify(none));
  // One container per connection, folder and mode, named for this user and this launch.
  const c1 = { id: 'c1' };
  assert.match(shareName(one({ path: '/a' }, c1)), new RegExp(`^banana-phone-guacd-${process.getuid()}-${process.pid}-[0-9a-f]{12}$`));
  assert.strictEqual(shareName(one({ path: '/a' }, c1)), shareName(one({ path: '/a', writable: false, dev: '1', ino: '2' }, c1)));
  const names = [one({ path: '/a' }, c1), one({ path: '/a', writable: true }, c1), one({ path: '/b' }, c1), one({ path: '/a' }, { id: 'c2' }), one({ path: '/a' }, { id: 'c1', server: 'dc02:3389' }),
    { id: 'c1', folders: [{ path: '/a' }, { path: '/b' }] }, { id: 'c1', folders: [{ path: '/b' }, { path: '/a' }] }, { id: 'c1', folders: [{ path: '/a' }, { path: '/b', writable: true }] }].map(shareName);
  assert.strictEqual(new Set(names).size, 8); // two servers never share a container, nor do read-only and writable, nor two lists of folders
});

test('several folders are several mounts under /drive, each read-only unless it alone is writable', () => {
  const { shareRunArgs } = require('./guacd');
  const mounts = (folders) => { const a = shareRunArgs('n', { folders }); return a.flatMap((x, i) => (x === '--mount' ? [a[i + 1]] : [])); };
  const ro = ',readonly,bind-recursive=readonly,bind-propagation=rprivate';
  assert.deepStrictEqual(mounts([{ path: '/home/u/Projects', name: 'Projects' }, { path: '/home/u/Scans', name: 'Scans', writable: true }, { path: '/srv/Projects', name: 'Projects (2)', writable: 'true' }]), [
    `type=bind,source=/home/u/Projects,target=/drive/Projects${ro}`,
    'type=bind,source=/home/u/Scans,target=/drive/Scans',
    `type=bind,source=/srv/Projects,target=/drive/Projects (2)${ro}`,
  ]);
  // /drive itself is never a mount then: it is one of the container's own folders, which are read-only.
  const args = shareRunArgs('n', { folders: [{ path: '/a', name: 'a', writable: true }, { path: '/b', name: 'b', writable: true }] });
  assert.ok(args.includes('--read-only') && !args.some((a) => /target=\/drive(,|$)/.test(a)));
  // Every folder is held to the rule for paths, and its name cannot lead out of /drive or add mount options.
  assert.throws(() => mounts([{ path: '/a', name: 'a' }, { path: '/b,readonly=false', name: 'b' }]), /cannot be shared/);
  for (const name of ['', '.', '..', '../etc', 'a/b', '/', 'a,readonly=false', 'a"b', 'a\nb', undefined, null, 42]) {
    assert.throws(() => mounts([{ path: '/a', name: 'a' }, { path: '/b', name }]), /cannot be shared: its name/, String(name));
  }
});

// A stand-in for the docker program: writes down what it was asked, `exec -i` (the relay's way in) echoes,
// `ps` lists the container names in `existing`, and `exec <name> stat` says which folder is mounted (the file `mounted`).
function fakeDocker(t, existing = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-docker-'));
  const log = path.join(dir, 'log');
  fs.writeFileSync(path.join(dir, 'docker'), `#!/bin/sh\necho "$*" >> "${log}"\n[ "$1 $2" = "network create" ] && echo false > "${dir}/icc"\n[ "$1 $2" = "network inspect" ] && { cat "${dir}/icc"; exit; }\n[ "$1 $2" = "exec -i" ] && exec cat\n[ "$1" = inspect ] && echo true\n[ "$1" = version ] && cat "${dir}/version"\n[ "$1" = info ] && cat "${dir}/info"\n[ "$1" = ps ] && cat "${dir}/ps"\n[ "$1 $2" = "network ls" ] && cat "${dir}/nets"\n[ "$1 $3" = "exec stat" ] && cat "${dir}/mounted"\nexit 0\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'ps'), existing.map((n) => n + '\n').join(''));
  fs.writeFileSync(path.join(dir, 'nets'), existing.map((n) => n.replace(/-[^-]*$/, '') + '\n').join('')); // each one's network: its name without the last part
  const engine = (v) => fs.writeFileSync(path.join(dir, 'version'), JSON.stringify({ Server: { Version: v } }) + '\n');
  engine('29.1.0');
  fs.writeFileSync(path.join(dir, 'info'), '{}\n');
  const before = { PATH: process.env.PATH, XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR };
  Object.assign(process.env, { PATH: `${dir}:${before.PATH}`, XDG_RUNTIME_DIR: dir });
  t.after(() => {
    process.env.PATH = before.PATH;
    if (before.XDG_RUNTIME_DIR === undefined) delete process.env.XDG_RUNTIME_DIR; else process.env.XDG_RUNTIME_DIR = before.XDG_RUNTIME_DIR;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : []);
  return Object.assign(calls, { mounted: (id) => fs.writeFileSync(path.join(dir, 'mounted'), id + '\n'), engine, info: (o) => fs.writeFileSync(path.join(dir, 'info'), JSON.stringify(o) + '\n') });
}

test('a share starts its container once, is reached through a private socket, and is stopped on quit', async (t) => {
  // Containers already there: one left by a launch that has ended, one of a launch still running (this
  // process stands in for it), one of another user, and one that only looks similar.
  const uid = process.getuid();
  const ended = require('child_process').spawnSync(process.execPath, ['-e', '']).pid;
  const left = `banana-phone-guacd-${uid}-${ended}-aaaaaaaaaaaa`;
  const calls = fakeDocker(t, [left, `banana-phone-guacd-${uid}-${process.pid}-bbbbbbbbbbbb`, `banana-phone-guacd-${uid + 1}-${ended}-cccccccccccc`, `banana-phone-guacd-${uid}-${ended}-not-ours`]);
  const { ensureShare, shareName, shareNet, stopGuacd } = require('./guacd');
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-share-'));
  const share = { id: 'c1', folders: [{ path: folder, dev: '64', ino: '1234' }] };
  const name = shareName(share);
  calls.mounted('64:1234');
  const [sock, again] = await Promise.all([ensureShare(share), ensureShare(share)]);
  assert.strictEqual(sock, again);
  const runs = calls().filter((c) => c.startsWith('run '));
  assert.strictEqual(runs.length, 1);
  assert.match(runs[0], new RegExp(`--name ${name} .*--mount type=bind,source=${folder},target=/drive,readonly,bind-recursive=readonly,bind-propagation=rprivate `));
  assert.deepStrictEqual(calls().filter((c) => c.startsWith('rm -f ') && c !== `rm -f ${name}`), [`rm -f ${left}`]); // only the crashed launch's
  // The same for networks: the crashed launch's goes, and ours is made, closed between containers, before the container is run on it.
  const made = `network create -o com.docker.network.bridge.enable_icc=false ${shareNet()}`;
  assert.deepStrictEqual(calls().filter((c) => c.startsWith('network rm ') || c.startsWith('network create ')), [`network rm banana-phone-guacd-${uid}-${ended}`, made]);
  assert.ok(calls().indexOf(made) < calls().indexOf(runs[0]));
  assert.match(runs[0], new RegExp(` --network ${shareNet()} `));
  // Only this user may connect: the socket and the folder around it.
  assert.strictEqual(fs.statSync(sock).mode & 0o777, 0o600);
  assert.strictEqual(fs.statSync(path.dirname(sock)).mode & 0o777, 0o700);
  // Bytes go in and come back through `docker exec -i <container> nc 127.0.0.1 4822`.
  const echoed = await new Promise((resolve, reject) => {
    const c = net.connect(sock);
    c.on('error', reject);
    c.on('data', (d) => { resolve(d.toString()); c.destroy(); });
    c.write('6.select,3.rdp;');
  });
  assert.strictEqual(echoed, '6.select,3.rdp;');
  assert.ok(calls().includes(`exec -i ${name} nc 127.0.0.1 4822`));

  // The container must hold the folder that was looked at, not whatever its path led to when Docker mounted it.
  calls.mounted('64:9999'); // as if the folder had been swapped for a link to another one
  await assert.rejects(ensureShare(share), /changed while it was being shared/);
  assert.strictEqual(calls().filter((c) => c === `rm -f ${name}`).length, 2); // once before starting, once now
  await assert.rejects(ensureShare({ id: 'c2', folders: [{ path: folder }] }), /changed while it was being shared/); // a share nobody identified is not served either

  // Several folders: each must be the folder that was looked at, where it is mounted, in the order they were given.
  const two = { id: 'c3', folders: [{ path: folder, name: 'a', dev: '64', ino: '1234' }, { path: os.tmpdir(), name: 'b', writable: true, dev: '64', ino: '77' }] };
  calls.mounted('64:1234\n64:77');
  await ensureShare(two);
  assert.ok(calls().includes(`exec ${shareName(two)} stat -c %d:%i /drive/a /drive/b`));
  for (const wrong of ['64:1234\n64:9999', '64:77\n64:1234', '64:1234', '64:1234\n64:77\n64:1']) {
    calls.mounted(wrong);
    await assert.rejects(ensureShare(two), /^Error: One of .* changed while it was being shared/, wrong);
  }
  assert.ok(calls().filter((c) => c === `rm -f ${shareName(two)}`).length >= 4);
  calls.mounted('64:1234\n64:77');
  await assert.rejects(ensureShare({ ...two, id: 'c4', folders: [two.folders[0], { ...two.folders[1], ino: undefined }] }), /changed while it was being shared/);

  assert.strictEqual(calls().filter((c) => c.startsWith('network create ')).length, 1); // the later starts found the network as it should be and left it

  stopGuacd();
  assert.ok(calls().some((c) => c.startsWith('stop -t 1 ') && c.split(' ').includes(name)));
  assert.strictEqual(calls().at(-1), `network rm ${shareNet()}`); // after the stop: a network in use cannot be removed
  assert.ok(!fs.existsSync(path.dirname(sock)));
});

test('a read-only share is not started where Docker cannot keep all of it read-only', async (t) => {
  const calls = fakeDocker(t);
  const { ensureShare, shareName, stopGuacd } = require('./guacd');
  t.after(stopGuacd);
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-share-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  calls.mounted('64:1234');
  const readOnly = { id: 'old', folders: [{ path: folder, dev: '64', ino: '1234' }] };
  const mixed = { id: 'old', folders: [{ path: folder, name: 'a', writable: true, dev: '64', ino: '1234' }, { path: os.tmpdir(), name: 'b', dev: '64', ino: '77' }] };
  // Before Engine 25 a drive mounted inside the folder would stay writable, so nothing is started at all.
  for (const old of ['24.0.7', '20.10.24', '', 'what']) {
    calls.engine(old);
    await assert.rejects(ensureShare(readOnly), /needs Docker Engine 25 or newer/, old);
    await assert.rejects(ensureShare(mixed), /needs Docker Engine 25 or newer/, old); // one read-only folder among writable ones is enough
  }
  assert.deepStrictEqual(calls().filter((c) => c.startsWith('run ')), []);
  // A writable share promises no such thing, and starts on any Engine.
  const writable = { id: 'old', folders: [{ path: folder, writable: true, dev: '64', ino: '1234' }] };
  await ensureShare(writable);
  assert.match(calls().filter((c) => c.startsWith('run '))[0], new RegExp(`--name ${shareName(writable)} .*,target=/drive guacamole/guacd`));
  // And the read-only one starts once Docker is new enough.
  calls.engine('25.0.0');
  await ensureShare(readOnly);
  assert.strictEqual(calls().filter((c) => c.startsWith('run ')).length, 2);
});

// Sample answers, cut down to the fields that are read. The plain Docker one is from Debian 13 (Engine 26.1);
// the others follow what each program is documented to print and were not captured from a real one.
test('shareBlocker names rootless Docker, Podman, SELinux, Docker Desktop and an Engine too old, and nothing else', () => {
  const { shareBlocker } = require('./guacd');
  const info = (o) => JSON.stringify({ ServerVersion: '26.1.5', OperatingSystem: 'Debian GNU/Linux 13 (trixie)', SecurityOptions: ['name=apparmor', 'name=seccomp,profile=builtin', 'name=cgroupns'], ...o });
  const version = JSON.stringify({ Client: { Version: '26.1.5' }, Server: { Version: '26.1.5', Components: [{ Name: 'Engine', Version: '26.1.5' }, { Name: 'containerd' }] } });
  assert.strictEqual(shareBlocker(info(), version), null);
  assert.match(shareBlocker(info({ SecurityOptions: ['name=seccomp,profile=builtin', 'name=rootless', 'name=cgroupns'] }), version), /^Shared folders do not work with rootless Docker yet: .*Nothing was shared\.$/);
  assert.match(shareBlocker(info({ OperatingSystem: 'Fedora Linux 42 (Workstation Edition)', SecurityOptions: ['name=seccomp,profile=builtin', 'name=selinux'] }), version), /where Docker enforces SELinux/);
  assert.match(shareBlocker(info({ OperatingSystem: 'Docker Desktop' }), version), /with Docker Desktop yet/);
  // Podman's own `docker` command: info in Podman's shape, and a version with no Server at all.
  const podmanInfo = JSON.stringify({ host: { security: { rootless: true, selinuxEnabled: false } }, store: {}, version: { Version: '5.4.2' } });
  assert.match(shareBlocker(podmanInfo, JSON.stringify({ Client: { Version: '5.4.2' } })), /with Podman yet/);
  // The real docker talking to Podman's socket: Docker-shaped info, and Podman named among the components.
  assert.match(shareBlocker(info({ SecurityOptions: ['name=rootless'] }), JSON.stringify({ Server: { Version: '5.4.2', Components: [{ Name: 'Podman Engine', Version: '5.4.2' }] } })), /with Podman yet/);
  // A read-only share also needs Engine 25; a writable one starts on any. Podman's 5.x is called Podman, not an old Engine.
  const engine = (v) => JSON.stringify({ Server: { Version: v } });
  for (const old of ['24.0.7', '20.10.24', '', 'what', undefined]) {
    assert.match(shareBlocker(info(), engine(old)), /needs Docker Engine 25 or newer/, old);
    assert.strictEqual(shareBlocker(info(), engine(old), true), null, old);
  }
  assert.match(shareBlocker(info(), engine('')), /and this is not known\./);
  assert.strictEqual(shareBlocker(info(), engine('25.0.0')), null);
  assert.match(shareBlocker(podmanInfo, engine('5.4.2')), /with Podman yet/);
  // An answer that cannot be read could hide any of them, so it shares nothing, writable or not.
  for (const odd of ['', 'what', 'null', '42', '[]', '"name=rootless"', '{"SecurityOptions":']) {
    for (const [i, v] of [[odd, version], [info(), odd], [odd, odd]]) {
      for (const writable of [true, false]) assert.match(shareBlocker(i, v, writable), /^Docker's answer about how it runs could not be read, so nothing was shared\.$/, odd);
    }
  }
  // One that can be read but says something unexpected names none of the four.
  assert.strictEqual(shareBlocker('{"SecurityOptions":"name=other"}', version), null);
});

test('a share is not started where it is known not to work, and the message says why', async (t) => {
  const calls = fakeDocker(t);
  const { ensureShare, stopGuacd } = require('./guacd');
  t.after(stopGuacd);
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-share-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  calls.mounted('64:1234');
  calls.info({ ServerVersion: '27.0.3', SecurityOptions: ['name=seccomp,profile=builtin', 'name=rootless'] });
  for (const writable of [false, true]) await assert.rejects(ensureShare({ id: 'r', folders: [{ path: folder, writable, dev: '64', ino: '1234' }] }), /do not work with rootless Docker/);
  // Podman gives its own version number (5.x). The reason given is Podman, not an Engine that is too old.
  calls.engine('5.4.2');
  calls.info({ host: { security: { rootless: true } }, version: { Version: '5.4.2' } });
  await assert.rejects(ensureShare({ id: 'r', folders: [{ path: folder, dev: '64', ino: '1234' }] }), /do not work with Podman/);
  assert.deepStrictEqual(calls().filter((c) => c.startsWith('run ')), []);
  // Asked again on the next connect: with an ordinary Docker the same share starts.
  calls.engine('27.0.3');
  calls.info({ ServerVersion: '27.0.3', SecurityOptions: ['name=seccomp,profile=builtin'] });
  await ensureShare({ id: 'r', folders: [{ path: folder, dev: '64', ino: '1234' }] });
  assert.strictEqual(calls().filter((c) => c.startsWith('run ')).length, 1);
});

test('a token opens one websocket, soon, and says itself which guacd it is for', async (t) => {
  const calls = fakeDocker(t);
  const { openRemote, verifyClient, ticket, stopGuacd } = require('./guacd');
  t.after(stopGuacd);
  const asked = (token) => verifyClient({ req: { url: `/?token=${encodeURIComponent(token)}&width=1` } });
  const make = (once) => encryptToken({ once, connection: { type: 'rdp', settings: {} } });
  const good = make(ticket());
  assert.strictEqual(asked(good), true);
  assert.strictEqual(asked(good), false, 'a second use is refused');
  assert.strictEqual(asked(make('never-issued')), false);
  assert.strictEqual(asked(encryptToken({ connection: { type: 'rdp', settings: {} } })), false, 'a token without a ticket');
  assert.strictEqual(asked('not a token'), false);
  assert.strictEqual(verifyClient({ req: { url: '/' } }), false);
  assert.strictEqual(verifyClient({ req: { url: `/?token=${encodeURIComponent(make(ticket()))}&token=x` } }), false, 'two tokens');
  t.mock.timers.enable({ apis: ['Date'] });
  const late = make(ticket());
  t.mock.timers.tick(61000);
  assert.strictEqual(asked(late), false, 'too late');
  t.mock.timers.reset();

  // A share's token carries the way to its own guacd, encrypted with the settings that were agreed to.
  // The page cannot pair those settings with another share's folder: there is one bridge, and no port to choose.
  const share = (id, dir) => ({ id, folders: [{ path: fs.mkdtempSync(path.join(os.tmpdir(), dir)), dev: '64', ino: '1' }] });
  calls.mounted('64:1');
  const cert = { fingerprint: 'AA:BB', nla: false };
  const conn = { protocol: 'rdp', host: '127.0.0.1', username: 'u' };
  const open = async (c, s) => { const u = new URL(await openRemote(c, 'pw', cert, s)); return { port: u.port, ...new Crypt('AES-256-CBC', key).decrypt(u.searchParams.get('token')) }; };
  const a = await open({ ...conn, id: 'c1' }, share('c1', 'bp-a-'));
  const b = await open({ ...conn, id: 'c2' }, share('c2', 'bp-b-'));
  assert.strictEqual(a.port, b.port);
  assert.match(a.connection.guacdPort, /\.sock$/);
  assert.notStrictEqual(a.connection.guacdPort, b.connection.guacdPort);
  assert.strictEqual(a.connection.settings['enable-drive'], 'true');
  assert.notStrictEqual(a.once, b.once);

  // Through a gateway the names swap roles: the gateway's is looked up here, since guacd in Docker dials it;
  // the server's is left as written, for the gateway to look up where it means something.
  const u = new URL(await openRemote({ ...conn, id: 'c1', host: 'dc01.corp.invalid', gatewayHost: 'localhost' }, 'pw', cert, share('c1', 'bp-a-'), { gateway: { fingerprint: 'CC:DD', password: 'gwpw' } }));
  const { settings } = new Crypt('AES-256-CBC', key).decrypt(u.searchParams.get('token')).connection;
  assert.deepStrictEqual([settings.hostname, settings['gateway-hostname'], settings['gateway-port'], settings['cert-fingerprints']], ['dc01.corp.invalid', '127.0.0.1', '443', 'sha256:AA:BB,sha256:CC:DD']);
});

test('the bridge drops the page\'s requests for files, however they are cut up, and passes the rest', async (t) => {
  const { fromPage } = require('./pagefilter');
  const { ensureBridge, ticket, stopGuacd } = require('./guacd');
  const through = (...messages) => { const out = []; const f = fromPage((i) => out.push(i)); for (const m of messages) f(Buffer.from(m)); return out.join(''); };
  const rest = '4.sync,2.10;5.mouse,1.1,1.2,1.0;3.key,5.65307,1.1;9.clipboard,1.0,10.text/plain;4.blob,1.0,4.aGk=;3.end,1.0;3.ack,1.1,2.OK,1.0;3.nop;';
  assert.strictEqual(through(rest), rest, 'screen, mouse, keys and clipboard pass as they are');
  assert.strictEqual(through('3.get,1.0,1./;3.nop;3.put,1.0,1.1,10.text/plain,2./x;'), '3.nop;');
  assert.strictEqual(through('3.g', 'et,1.0,', '1./;3.n', 'op;'), '3.nop;', 'cut across messages');
  assert.strictEqual(through('3.nop,14.;3.get,1.0,1./;'), '3.nop,14.;3.get,1.0,1./;', 'inside a value it is only text');
  assert.strictEqual(through('3.nop,1.😀;3.get,1.0,1./;'), '3.nop,1.😀;', 'lengths count characters the way guacd counts them');
  assert.strictEqual(through('3abc.get,1.0,1./;03.nop;'), '3.nop;', 'guacd is sent what was understood, not what was written');
  assert.throws(() => through('get.files;'), /length/);
  assert.throws(() => through('4.get\0,1.0,1./;'), /NUL/, 'guacd would read that name as get');
  assert.throws(() => through('9999999.', 'x'.repeat(1 << 20), 'x'), /does not end/);

  // The real bridge, with a stand-in for guacd that does the handshake and then keeps what it is sent.
  let got = '';
  const guacd = net.createServer((s) => s.on('error', () => {}).on('data', (d) => {
    got += d;
    if (got.endsWith('6.select,3.vnc;')) s.write('4.args,13.VERSION_1_1_0,8.hostname;');
    if (/7\.connect,[^;]*;$/.test(got)) { got = ''; s.write('5.ready,2.$1;'); }
  }));
  await new Promise((r) => guacd.listen(0, '127.0.0.1', r));
  t.after(() => { stopGuacd(); guacd.close(); });
  const token = encryptToken({ once: ticket(), connection: { type: 'vnc', settings: { hostname: 'h' }, guacdPort: guacd.address().port } });
  const ws = new WebSocket(`ws://127.0.0.1:${await ensureBridge()}/?token=${encodeURIComponent(token)}`, 'guacamole');
  t.after(() => ws.close());
  await new Promise((resolve, reject) => { ws.onmessage = resolve; ws.onerror = reject; }); // guacd's "ready", passed on to the page
  ws.send('3.get,1.0,1./;4.sync,1.1;3.g');
  ws.send('et,1.0,1./;3.key,2.65,1.1;');
  for (let i = 0; i < 100 && !got.endsWith('3.key,2.65,1.1;'); i++) await new Promise((r) => setTimeout(r, 20));
  assert.strictEqual(got, '4.sync,1.1;3.key,2.65,1.1;');
});

test("a share's container is removed a while after its last session ends, never under a session or a token that is still good", async (t) => {
  const calls = fakeDocker(t);
  const { openRemote, verifyClient, shareName, stopGuacd } = require('./guacd');
  t.after(stopGuacd);
  const share = { id: 'c1', folders: [{ path: fs.mkdtempSync(path.join(os.tmpdir(), 'bp-share-')), dev: '64', ino: '1' }] };
  t.after(() => fs.rmSync(share.folders[0].path, { recursive: true, force: true }));
  calls.mounted('64:1');
  const name = shareName(share);
  const count = (line) => calls().filter((c) => c.startsWith(line)).length;
  const removals = () => count(`rm -f ${name}`); // one comes before every start; the others are the idle container going
  const conn = { id: 'c1', protocol: 'rdp', host: '127.0.0.1', username: 'u' };
  const open = (c = conn) => openRemote(c, 'pw', { fingerprint: 'AA:BB', nla: false }, share);
  // What the websocket server asks when the page connects; `socket` stands in for the connection under the websocket.
  const connect = (url) => { const socket = new (require('events'))(); assert.ok(verifyClient({ req: { url: url.slice(url.indexOf('/?')), socket } })); return socket; };
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });

  const session = connect(await open());
  await open(); // a second pane's token, never used
  t.mock.timers.tick(61000); // the unused token has run out
  t.mock.timers.tick(60000);
  assert.deepStrictEqual([count('run '), removals()], [1, 1], 'an open session keeps the container');
  session.emit('close');
  t.mock.timers.tick(9000);
  const again = await open(); // a new session within the wait: the same container
  t.mock.timers.tick(59000);
  assert.deepStrictEqual([count('run '), removals()], [1, 1], 'a token that is still good keeps the container');
  connect(again).emit('close');
  t.mock.timers.tick(9999);
  assert.strictEqual(removals(), 1);
  t.mock.timers.tick(1); // the wait is over, and the removal has begun
  await open(); // a session that arrives now waits for the removal, then starts a container of its own
  assert.deepStrictEqual([count('run '), removals()], [2, 3]);
  assert.deepStrictEqual(calls().filter((c) => /^(run|rm) /.test(c)).map((c) => c.split(' ')[0]).slice(-3), ['rm', 'rm', 'run']);

  // A connect that fails after the container was held lets go of it again.
  await assert.rejects(open({ ...conn, host: 'no-such-host.invalid' }), /Could not look up/);
  t.mock.timers.tick(61000); // the last good token runs out
  t.mock.timers.tick(10000);
  while (removals() < 4) await new Promise(setImmediate);
  assert.strictEqual(count('run '), 2);
});

test('resolveHost looks names up with the system resolver (including /etc/hosts)', async () => {
  const { resolveHost } = require('./guacd');
  assert.strictEqual(await resolveHost('localhost'), '127.0.0.1'); // from /etc/hosts, which guacd's container never sees
  assert.strictEqual(await resolveHost('10.1.2.3'), '10.1.2.3');
  await assert.rejects(resolveHost('no-such-host.invalid'), /Could not look up no-such-host\.invalid/);
});

test('a guacd of this computer is used only if it is new enough to pin certificates', () => {
  const { guacdTooOld, localGuacdArgs } = require('./guacd');
  for (const ok of ['1.6.0', '1.6.1', '1.10.0', '2.0.0']) assert.strictEqual(guacdTooOld(`Guacamole proxy daemon (guacd) version ${ok}\n`), '', ok);
  for (const old of ['1.5.5', '1.3.0', '0.9.14']) assert.match(guacdTooOld(`Guacamole proxy daemon (guacd) version ${old}\n`), new RegExp(`is ${old.replaceAll('.', '\\.')}, and 1\\.6\\.0 or newer`), old);
  for (const none of ['', 'guacd: command not found', 'version one']) assert.match(guacdTooOld(none), /not installed/);
  assert.deepStrictEqual(localGuacdArgs(40001), ['-f', '-b', '127.0.0.1', '-l', '40001']); // foreground, this computer only
});

test('without Docker, RDP and VNC run on the guacd of this computer, and a shared folder is refused', async (t) => {
  // A PATH with no docker on it, and a stand-in guacd that answers -v (slowly, if the file `slow` is there) and listens where it is told.
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-guacd-'));
  const file = (name, text) => fs.writeFileSync(path.join(dir, name), text);
  file('guacd.js', `const fs = require('fs'), a = process.argv.slice(2);
if (a[0] === '-v') return setTimeout(() => console.log('Guacamole proxy daemon (guacd) version ' + fs.readFileSync('${dir}/version', 'utf8')), fs.existsSync('${dir}/slow') ? 500 : 0);
fs.appendFileSync('${dir}/log', a.join(' ') + '\\n');
if (fs.existsSync('${dir}/broken')) { console.error('guacd: Unable to bind socket'); process.exit(1); }
fs.writeFileSync('${dir}/pid', String(process.pid));
require('net').createServer().listen(Number(a[a.indexOf('-l') + 1]), a[a.indexOf('-b') + 1]);`);
  fs.writeFileSync(path.join(dir, 'guacd'), `#!/bin/sh\nexec "${process.execPath}" "${dir}/guacd.js" "$@"\n`, { mode: 0o755 });
  const PATH = process.env.PATH;
  process.env.PATH = dir;
  const { openRemote, stopGuacd } = require('./guacd');
  t.after(() => { stopGuacd(); process.env.PATH = PATH; fs.rmSync(dir, { recursive: true, force: true }); });
  const vnc = { protocol: 'vnc', host: '127.0.0.1' };
  const started = () => (fs.existsSync(path.join(dir, 'log')) ? fs.readFileSync(path.join(dir, 'log'), 'utf8').trim().split('\n') : []);
  const listening = (port) => new Promise((r) => net.connect(port, '127.0.0.1').once('connect', function () { this.destroy(); r(true); }).once('error', () => r(false)));

  // A Docker that is installed but fails is not swapped for this guacd, however good it is: Docker's own error is shown.
  file('version', '1.6.0');
  fs.writeFileSync(path.join(dir, 'docker'), '#!/bin/sh\necho "Cannot connect to the Docker daemon" >&2\nexit 1\n', { mode: 0o755 });
  await assert.rejects(openRemote(vnc, 'pw'), /^Error: Cannot connect to the Docker daemon\nThe guacd installed on this computer is used only when Docker is not installed\.$/);
  assert.deepStrictEqual(started(), []);
  fs.rmSync(path.join(dir, 'docker'));

  // Too old to pin a certificate: not started, and the message says what is missing on both sides.
  file('version', '1.5.5');
  await assert.rejects(openRemote(vnc, 'pw'), /Docker: Docker is not installed\nguacd: the guacd installed on this computer is 1\.5\.5/);
  assert.deepStrictEqual(started(), []);
  // New enough, but it fails to start: what it said reaches the user.
  file('version', '1.6.0');
  file('broken', '');
  await assert.rejects(openRemote(vnc, 'pw'), /guacd did not start listening on 127\.0\.0\.1:\d+: guacd: Unable to bind socket/);
  fs.rmSync(path.join(dir, 'broken'));

  // Two panes at once share one guacd, on a port of its own, and each token says where it is.
  const tokens = (await Promise.all([openRemote(vnc, 'pw'), openRemote(vnc, 'pw')]))
    .map((u) => new Crypt('AES-256-CBC', key).decrypt(new URL(u).searchParams.get('token')));
  const port = tokens[0].connection.guacdPort;
  assert.strictEqual(tokens[1].connection.guacdPort, port);
  assert.deepStrictEqual(started().slice(1), [`-f -b 127.0.0.1 -l ${port}`]);
  assert.notStrictEqual(port, 4822);
  assert.strictEqual(await listening(port), true);

  // A shared folder is never handed to this guacd: no container, no share.
  await assert.rejects(openRemote({ protocol: 'rdp', host: '127.0.0.1', id: 'c1' }, 'pw', { fingerprint: 'AA:BB', nla: false }, { id: 'c1', folders: [{ path: dir, dev: '64', ino: '1' }] }), /A shared folder needs Docker/);
  assert.strictEqual(started().length, 2);

  // guacd dies, and its port is then anyone's. Whatever answers there next is not sent a session: a new guacd is started.
  process.kill(Number(fs.readFileSync(path.join(dir, 'pid'), 'utf8')));
  for (let i = 0; i < 50 && await listening(port); i++) await sleep(100);
  await sleep(300); // time for the app to hear that its child has ended
  const squatter = net.createServer().listen(port, '127.0.0.1');
  t.after(() => squatter.close());
  await new Promise((r) => squatter.once('listening', r));
  const next = new Crypt('AES-256-CBC', key).decrypt(new URL(await openRemote(vnc, 'pw')).searchParams.get('token')).connection.guacdPort;
  assert.notStrictEqual(next, port);
  assert.strictEqual(started().length, 3);

  // Quitting stops it.
  stopGuacd();
  for (let i = 0; i < 50 && await listening(next); i++) await sleep(100);
  assert.strictEqual(await listening(next), false);

  // Quitting while guacd is still being asked for its version: it is not started afterwards.
  file('slow', '');
  const late = openRemote(vnc, 'pw');
  await sleep(100);
  stopGuacd();
  await assert.rejects(late, /banana-phone is quitting/);
  assert.strictEqual(started().length, 3);
});

test("a character whose bytes guacd sends in two pieces reaches the page whole", async () => {
  require('./guacd'); // sets up guacamole-lite's socket to guacd
  const ClientConnection = require('guacamole-lite/lib/ClientConnection');
  const bytes = Buffer.from('4.test,2.é€;');
  const at = bytes.indexOf(0xC3) + 1; // between the two bytes of é
  const guacd = net.createServer((s) => { s.write(bytes.subarray(0, at)); setTimeout(() => s.end(bytes.subarray(at)), 50); });
  await new Promise((r) => guacd.listen(0, '127.0.0.1', r));
  let toPage;
  const got = new Promise((r) => { toPage = r; });
  const c = Object.assign(Object.create(ClientConnection.prototype), {
    logger: { log() {} }, connectionSettings: { connection: {} }, clientOptions: {}, webSocket: new (require('events'))(), send: toPage,
  });
  c.connect({ host: '127.0.0.1', port: guacd.address().port });
  try { assert.strictEqual(await got, '4.test,2.é€;'); } finally { c.guacdClient.close(); guacd.close(); }
});
