// Shared folders: a guacd of its own, in a container of its own, for each connection that shares folders.
const { execFileSync, spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const crypto = require('crypto');
const { NAME, IMAGE, GUACD_PORT, docker } = require('./docker');

// A connection that shares folders gets a guacd of its own, in a container that can see those
// folders and nothing else of this computer. guacd follows symlinks and trusts whoever connects to it,
// so the limits are set by the container, not by guacd:
//  - only the shared folder is mounted, read-only unless the share is writable, and read-only all the
//    way down: a drive mounted inside the folder is read-only too (READ_ONLY, below). A link inside it
//    that points elsewhere on this computer leads nowhere. Each connection has its own container, so
//    two servers never meet in one.
//  - several folders are several mounts, each read-only or not on its own, side by side under /drive
//    (mountAt, below). /drive is then one of the container's own folders: root's, and read-only like
//    the rest of them (--read-only), so nothing can be written beside the folders.
//  - which container a session reaches is written inside its encrypted token (guacdPort), with the
//    settings you agreed to. The page cannot pair one share's settings with another share's folder.
//  - guacd runs as you (--user, with the groups you are in), so it can open only what you can, and what
//    the remote side writes is yours. It can write nowhere but the folder and a /tmp kept in memory.
//  - guacd listens on the container's own loopback (-b 127.0.0.1) and no port is published. The plain
//    guacd's port on localhost is harmless; this one would hand the folder to any program or user on
//    this computer that connected to it. The only way in is `docker exec`, through relay() below.
const DRIVE = '/drive'; // where the folder appears inside the container
// One folder is the drive itself. Several are folders in it, each under the name share.js gave it.
const mountAt = (share, f) => (share.folders.length === 1 ? DRIVE : `${DRIVE}/${f.name}`);
// What is known of each share's container, by its name:
//   starting: the Promise of its relay's socket path, once a start has begun (startShare)
//   up:       it has started
//   sock:     the Promise of its relay's socket path; the relay outlives the container (relay)
//   held:     how many sessions and good tokens are using it (hold)
//   idle:     the timer that removes it once nothing holds it (hold)
//   stopping: the Promise of its removal, once one has begun (removeShare)
const shares = new Map();
const shareEntry = (name) => shares.get(name) || shares.set(name, { starting: null, up: false, sock: null, held: 0, idle: null, stopping: null }).get(name);
// The one way a share's container goes while the app runs (its network stays: that is the launch's, removed on quit). It is marked as not started in the same
// step in which the removal begins, so nobody takes it for running, and a start that comes meanwhile
// waits for `stopping` (startShare).
function removeShare(s, name) {
  Object.assign(s, { starting: null, up: false });
  return (s.stopping = docker(['rm', '-f', name]).catch(() => {}));
}
const me = () => `${process.getuid()}:${process.getgid()}`;
// The other groups you are in. --user alone leaves them out, and a folder you reach through one of
// them (a team's folder) would then look empty from the remote side.
const myGroups = () => process.getgroups().filter((g) => g !== process.getgid()).flatMap((g) => ['--group-add', String(g)]);

// Docker mounts a folder together with whatever is mounted inside it: a USB drive, a network share.
// On its own, `readonly` reaches those inner mounts only on Docker Engine 25 and later with Linux
// 5.12 and later; before that they stay writable, without a word. bind-recursive=readonly asks for
// read-only all the way down and makes Docker refuse to start the container where it cannot be had
// (it must be said together with bind-propagation=rprivate, Docker's default).
const READ_ONLY = ',readonly,bind-recursive=readonly,bind-propagation=rprivate';
// An Engine older than 25 does not know that option. Asked first, so the refusal says what to do.
const READ_ONLY_SINCE = 25;

// Ways of running containers where a share is known not to work. Left to fail on its own, the folder
// shows up empty, refuses writes, or is said to have "changed".
// Each row: how one is recognised (i: docker info, v: docker version, options: info's security options
// as one string), and what is said about it. The first row that fits is the answer.
const OTHER_USER = 'the container as another user on this computer, so the folder would be unreadable or files would arrive with the wrong owner';
const BLOCKERS = [
  // Podman's own `docker` command answers in Podman's shape (host, store). Reached through its socket by the real docker, it names itself as a component.
  [(i, v) => (i.host && !i.ServerVersion) || /podman/i.test(JSON.stringify(v.Server?.Components || '')), `with Podman yet: it can run ${OTHER_USER}`],
  [(i) => i.OperatingSystem === 'Docker Desktop', 'with Docker Desktop yet: its containers run in a virtual machine, where banana-phone cannot confirm that the folder mounted is the one you chose'],
  [(i, v, options) => /\bname=rootless\b/.test(options), `with rootless Docker yet: it runs ${OTHER_USER}`],
  [(i, v, options) => /\bname=selinux\b/.test(options), 'where Docker enforces SELinux (Fedora, RHEL) yet: the folder has no label that lets a container in, and banana-phone will not relabel a folder you also use elsewhere'],
];

// Why this Docker cannot serve a share, said before anything is started, or nothing where it can.
// info, version: what `docker info` and `docker version` print with --format '{{json .}}'. writable: the share's mode.
function shareBlocker(info, version, writable) {
  const json = (s) => { try { const o = JSON.parse(s); return o && typeof o === 'object' && !Array.isArray(o) ? o : null; } catch { return null; } };
  const i = json(info), v = json(version);
  // An answer that is no JSON object could hide any of the rows above, so it is not taken for "none of them".
  if (!i || !v) return "Docker's answer about how it runs could not be read, so nothing was shared.";
  // Searched as one string, not compared entry by entry: an entry can say more than its name ("name=seccomp,profile=builtin").
  const options = [].concat(i.SecurityOptions || []).join(' ');
  const why = BLOCKERS.find(([fits]) => fits(i, v, options))?.[1];
  if (why) return `Shared folders do not work ${why}. Nothing was shared.`;
  // Only now the Engine's number: Podman's is its own (5.x) and would read as an Engine that is too old.
  const engine = v.Server?.Version;
  if (writable !== true && !(parseInt(engine, 10) >= READ_ONLY_SINCE)) {
    return `A read-only shared folder needs Docker Engine ${READ_ONLY_SINCE} or newer, and this is ${engine || 'not known'}. Older ones leave a drive mounted inside the folder open to changes. Update Docker, then connect again.`;
  }
  return null;
}
const dockerSays = (what) => docker([what, '--format', '{{json .}}']);

// share: what share.js's pinAll() found, for one connection:
//   { id: the connection, server: its host and port,
//     folders: [{ path: the folder, writable: boolean, dev, ino: which folder that was on disk, name: what it is called in the drive }] }
// The name says whose it is: your user number, then this launch (its process id), then the connection, server, folders and modes.
// The server is in it so that a connection pointed at another server does not join the first one's container.
const shareName = (share) => `${NAME}-${process.getuid()}-${process.pid}-`
  + crypto.createHash('sha256').update(JSON.stringify([share.id, share.server, share.folders.map((f) => [f.path, f.writable === true])])).digest('hex').slice(0, 12);

// Measured with one session and a busy screen: 54 MB at 1920x1080, 128 MB at 3840x2160, 189 MB at 7680x2160.
// A limit, not a reservation; /tmp counts towards it. The same figure for --memory-swap means no swap on top.
const MEMORY = '1g';
// Share containers get a network of their own, one per launch, where containers cannot talk to each
// other (enable_icc=false). On Docker's default bridge a guacd turned against you could reach the plain
// guacd's port and every other container there. It still reaches the servers you connect to.
const shareNet = () => `${NAME}-${process.getuid()}-${process.pid}`;
const NO_ICC = 'com.docker.network.bridge.enable_icc';
let networking;
// Asked each time a share's container starts: the network may have been pruned while no share was up.
const ensureNet = () => (networking ||= (async () => {
  const closed = () => docker(['network', 'inspect', '-f', `{{index .Options "${NO_ICC}"}}`, shareNet()]).then((icc) => icc === 'false', () => false);
  if (await closed()) return;
  // Docker may only have been too busy to answer the first time: a network that is there and closed after all is fine.
  // One of that name that is not closed was not made here (the name carries our process id), and nothing is started on it.
  await docker(['network', 'create', '-o', `${NO_ICC}=false`, shareNet()]).catch(async (e) => { if (!(await closed())) throw e; });
})().finally(() => { networking = null; }));

function shareRunArgs(name, share) {
  if (!Array.isArray(share?.folders) || !share.folders.length) throw new Error('This folder cannot be shared: no folder was named');
  for (const f of share.folders) {
    // --mount takes comma-separated fields, so a path with a comma or quote could add fields of its own.
    if (typeof f?.path !== 'string' || !path.isAbsolute(f.path) || /[,"\x00-\x1f\x7f]/.test(f.path)) {
      throw new Error('This folder cannot be shared: its path must be absolute, without commas, quotes or control characters');
    }
    // So could a name, which is also one step of a path: a slash or ".." in it would mount the folder somewhere else.
    if (share.folders.length > 1 && (typeof f.name !== 'string' || !/^(?!\.{1,2}$)[^/,"\x00-\x1f\x7f]+$/.test(f.name))) {
      throw new Error(`${f.path} cannot be shared: its name in the drive must be plain, without slashes, commas, quotes or control characters`);
    }
  }
  return ['run', '-d', '--rm', '--name', name,
    '--user', me(), ...myGroups(), '-e', 'HOME=/tmp', // FreeRDP wants a home it can write to; yours does not exist in there
    '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
    // guacd reads whatever the server sends. Should that ever turn it against you, it finds nothing to
    // change but the folder: its own files are read-only, /tmp is memory that is yours alone (said outright:
    // left to itself Docker gives it the owner the image's /tmp has), and it cannot multiply without end.
    '--read-only', '--tmpfs', `/tmp:uid=${process.getuid()},gid=${process.getgid()},mode=700`, '--pids-limit', '512',
    '--network', shareNet(), '--memory', MEMORY, '--memory-swap', MEMORY,
    // Unlike -v, --mount fails if the folder is missing instead of creating it as root.
    ...share.folders.flatMap((f) => ['--mount', `type=bind,source=${f.path},target=${mountAt(share, f)}${f.writable === true ? '' : READ_ONLY}`]),
    IMAGE, '-b', '127.0.0.1']; // the image's entrypoint passes extra arguments to guacd; the last -b wins
}

// A unix socket in a folder only you can enter; each connection to it becomes one connection to the
// guacd inside container `name`. Resolves to the socket's path.
let runDir;
const relays = [];
const execs = new Set(); // the `docker exec`s of sessions that are open
function relay(name) {
  runDir ||= fs.mkdtempSync(path.join(process.env.XDG_RUNTIME_DIR || os.tmpdir(), 'bp-')); // mkdtemp makes it mode 700
  const sock = path.join(runDir, `${name.slice(-12)}.sock`); // short: socket paths end at 107 bytes
  const server = net.createServer((c) => {
    const p = spawn('docker', ['exec', '-i', name, 'nc', '127.0.0.1', String(GUACD_PORT)], { stdio: ['pipe', 'pipe', 'ignore'] });
    execs.add(p);
    const end = () => { c.destroy(); p.kill(); execs.delete(p); };
    for (const x of [c, p, p.stdin, p.stdout]) x.on('error', end);
    c.on('close', end);
    p.on('close', end); // 'close', not 'exit': by then everything guacd sent has been passed on
    c.pipe(p.stdin);
    p.stdout.pipe(c);
  });
  relays.push(server);
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(sock, () => { fs.chmodSync(sock, 0o600); resolve(sock); });
  });
}

// A normal quit stops this launch's containers (stopGuacd). Ones whose launch is no longer running were
// left by a crash: remove them the first time a folder is shared. A second banana-phone that is still
// running (another profile, a test run) keeps its own.
let swept;
const sweep = () => (swept ||= (async () => {
  const running = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } }; // signal 0 only asks
  // Containers first: Docker does not remove a network that still has one on it.
  for (const [list, format, hash, rm] of [[['ps', '-a'], '{{.Names}}', '-[0-9a-f]{12}', ['rm', '-f']], [['network', 'ls'], '{{.Name}}', '', ['network', 'rm']]]) {
    const ours = new RegExp(`^${NAME}-${process.getuid()}-(\\d+)${hash}$`);
    const old = (await docker([...list, '--filter', `name=${NAME}-${process.getuid()}-`, '--format', format]))
      .split('\n').filter((n) => ours.test(n) && !running(Number(ours.exec(n)[1])));
    if (old.length) await docker([...rm, ...old]);
  }
})().catch(() => {}));

const shareRunning = (name) => docker(['inspect', '-f', '{{.State.Running}}', name]).then((out) => out === 'true', () => false);

// A share's container runs only while it is in use. Every session holds it, from before its token is
// made until its websocket has closed, and a while after the last one lets go the container is removed:
// a folder is not left mounted for hours, and the next session's container sees drives plugged in since.
// The wait spares a quick reconnect the restart.
const IDLE = 10000;
function hold(share) {
  const name = shareName(share);
  const s = shareEntry(name);
  s.held++;
  clearTimeout(s.idle);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--s.held > 0) return;
    s.idle = setTimeout(() => {
      if (s.held || shares.get(name) !== s) return; // held again, or the app has quit
      removeShare(s, name);
    }, IDLE).unref();
  };
}

function startShare(share) {
  const name = shareName(share);
  const s = shareEntry(name);
  return (s.starting ||= (async () => {
    await s.stopping; // a session that arrives while the container is being removed starts a new one after it
    const args = shareRunArgs(name, share); // refuses a bad path before anything is started
    // One read-only folder in the list is enough for the read-only question to be asked.
    const blocked = shareBlocker(...await Promise.all([dockerSays('info'), dockerSays('version')]), share.folders.every((f) => f.writable === true)); // asked each time: a share's container starts rarely, and Docker can be updated meanwhile
    if (blocked) throw new Error(blocked);
    await sweep();
    await docker(['rm', '-f', name]).catch(() => {});
    await ensureNet();
    await docker(args);
    for (let i = 0; i < 50; i++) {
      const up = await docker(['exec', name, 'nc', '-z', '127.0.0.1', String(GUACD_PORT)]).then(() => true, () => false);
      if (up) { s.up = true; return (s.sock ||= relay(name).catch((e) => { s.sock = null; throw e; })); }
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error('guacd for the shared folder did not start');
  })().catch((e) => { s.starting = null; throw e; }));
}

// The socket that leads to this share's guacd, once its container is known to hold the right folder.
// Docker mounts by path, and a path can be made to lead elsewhere between the moment the folder was
// checked and the moment it is mounted (someone who can write to a folder above it swaps in a link).
// So the folder is identified the way the kernel does, by device and inode number: what the container
// has at /drive must be the very folder share.js looked at, and with several folders each of them
// where it is mounted. Asked on every connect, as the folder at that path may have been replaced
// since the container started.
async function ensureShare(share) {
  const name = shareName(share);
  const s = shares.get(name);
  // Only a container that had started can have died: one still starting is not "gone".
  if (s?.up && !(await shareRunning(name))) Object.assign(s, { starting: null, up: false }); // Docker restarted, or it crashed
  const sock = await startShare(share);
  const mounted = await docker(['exec', name, 'stat', '-c', '%d:%i', ...share.folders.map((f) => mountAt(share, f))]).catch(() => ''); // one line for each
  if (share.folders.some((f) => !f.dev || !f.ino) || mounted !== share.folders.map((f) => `${f.dev}:${f.ino}`).join('\n')) {
    // Deliberate, even while other sessions hold it: a swapped folder is served to nobody, so open sessions lose their drive.
    await removeShare(shares.get(name), name);
    throw new Error(`${share.folders.length > 1 ? 'One of ' : ''}${share.folders.map((f) => f.path).join(', ')} changed while it was being shared, so nothing was shared. Connect again.`);
  }
  return sock;
}

// Quitting, in two steps around the one `docker stop` in stopGuacd (guacd.js), which stops every container at once.
// Before it: ends the sessions' `docker exec`s, and returns the names of the containers to stop.
function endShareSessions() {
  // `docker stop` waits for a `docker exec` that is still attached, and nothing here can read from one while
  // the stop blocks: a session left open at quit held the stop up until it timed out.
  for (const p of execs) p.kill();
  execs.clear();
  return [...shares.keys()];
}
// After it: removes this launch's network and sockets, and forgets the containers. Sync, like stopGuacd.
function forgetShares() {
  if (shares.size) try { execFileSync('docker', ['network', 'rm', shareNet()], { timeout: 10000, stdio: 'ignore' }); } catch {}
  for (const r of relays.splice(0)) r.close();
  shares.clear();
  if (runDir) fs.rmSync(runDir, { recursive: true, force: true });
  runDir = null;
}

module.exports = { DRIVE, hold, ensureShare, sweep, shareRunArgs, shareName, shareNet, shareBlocker, endShareSessions, forgetShares };
