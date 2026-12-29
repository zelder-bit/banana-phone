// Terminal sessions: a shell on a server over SSH, or on this computer.
const fs = require('fs');
const os = require('os');
const { Client } = require('ssh2');
const pty = require('node-pty');
const { sshId } = require('./knownhosts');

// The AppImage launcher adds its own variables; keep them out of the user's shell.
function shellEnv() {
  const env = { ...process.env };
  for (const k of ['APPDIR', 'APPIMAGE', 'ARGV0', 'OWD', 'CHROME_DESKTOP', 'GDK_BACKEND', 'ELECTRON_RUN_AS_NODE', 'ORIGINAL_XDG_CURRENT_DESKTOP']) delete env[k];
  if (process.env.APPDIR) for (const k of ['PATH', 'LD_LIBRARY_PATH', 'XDG_DATA_DIRS']) {
    if (env[k]) env[k] = env[k].split(':').filter((d) => d && !d.startsWith(process.env.APPDIR)).join(':');
  }
  return env;
}

// What this needs from main.js: send(channel, …) to the page; sessions, from which a session that has ended is taken out;
// dec, which decrypts a saved password; trust(id, fp), and confirmChanged, which asks about a changed host key.
// Both functions return { write, resize, close }.
function shells({ send, sessions, dec, trust, confirmChanged }) {
  function openSsh(id, conn, cols, rows, start) {
    const client = new Client();
    let stream, exited = false, failed = false;
    const out = (s) => send('session:data', id, s);
    const hostId = sshId(conn);
    const password = dec(conn.password);

    client.on('ready', () => {
      const asked = [cols, rows];
      client.shell({ term: 'xterm-256color', cols, rows }, (err, s) => {
        if (err) { out(`\r\n${err.message}\r\n`); return client.end(); }
        stream = s;
        if (cols !== asked[0] || rows !== asked[1]) s.setWindow(rows, cols, 0, 0); // resized while the shell was being opened
        for (const d of start) s.write(d); // saved commands wait for the shell; keys typed before it are dropped (below)
        // Not d.toString() per chunk: a character whose bytes are split over two chunks would come out as two U+FFFD.
        s.setEncoding('utf8').on('data', out);
        s.stderr.setEncoding('utf8').on('data', out);
        s.on('exit', (code, signal) => { exited = !signal; }); // the shell ended by itself (exit, logout), not killed
        s.on('close', () => { client.end(); });
      });
    });
    // With a key file the stored secret is its passphrase, so it must never go to the server.
    client.on('keyboard-interactive', (_n, _i, _l, prompts, finish) => finish(privateKey ? [] : prompts.map(() => password)));
    client.on('error', (e) => { failed = true; out(`\r\n\x1b[31m${e.message}\x1b[0m\r\n`); });
    // Clean: the shell exited by itself and nothing went wrong, so you ended it (exit, logout). The page then closes the pane.
    client.on('close', () => { sessions.delete(id); send('session:exit', id, exited && !failed); });

    let privateKey;
    if (conn.keyPath) {
      try { privateKey = fs.readFileSync(conn.keyPath.replace(/^~(?=\/)/, os.homedir())); }
      catch (e) { throw new Error(`Could not read key ${conn.keyPath}: ${e.message}`); }
    }
    client.connect({
      host: conn.host, port: conn.port || 22, username: conn.username || os.userInfo().username,
      password: privateKey ? undefined : password || undefined, privateKey, passphrase: privateKey ? password || undefined : undefined,
      agent: process.env.SSH_AUTH_SOCK, tryKeyboard: !privateKey, readyTimeout: 20000,
      hostHash: 'sha256',
      // Trust on first use; if a known host's key changes, ask. ssh2 waits until verify() is called.
      hostVerifier: (fp, verify) => {
        let saved;
        try { saved = trust(hostId, fp); } catch (e) { out(`\x1b[31m${e.message}\x1b[0m\r\n`); return verify(false); }
        if (!saved) out(`\x1b[33mNew host key for ${hostId} saved (SHA256 ${fp}).\x1b[0m\r\n`);
        if (!saved || saved === fp) return verify(true);
        out(`\x1b[31mThe host key of ${hostId} has CHANGED.\r\nSaved ${saved}\r\nNow   ${fp}\x1b[0m\r\n`
          + 'Waiting for your answer in the dialog. After 20 seconds the connection gives up, but a key you trust is still saved: open it again.\r\n');
        confirmChanged(hostId, 'host key', hostId, saved, fp).then((ok) => {
          out(ok ? '\x1b[33mTrusted the new host key.\x1b[0m\r\n' : '\x1b[31mNot trusted: connection refused.\x1b[0m\r\n');
          try { verify(ok); } catch {} // the connection may have timed out or been closed meanwhile
        }, () => { try { verify(false); } catch {} });
      },
    });
    return {
      write: (d) => stream?.write(d),
      resize: (c, r) => { cols = c; rows = r; stream?.setWindow(r, c, 0, 0); }, // before the shell exists: it opens at this size
      close: () => client.end(),
    };
  }

  function openLocal(id, cols, rows, start) {
    const shell = process.env.SHELL || '/bin/bash';
    const p = pty.spawn(shell, [], { name: 'xterm-256color', cols, rows, cwd: os.homedir(), env: shellEnv() });
    for (const d of start) p.write(d); // the pty holds them until the shell reads its input
    p.onData((d) => send('session:data', id, d));
    p.onExit(({ exitCode, signal }) => { sessions.delete(id); send('session:exit', id, exitCode === 0 && !signal); }); // a shell that could not start exits 1: keep its message
    return { write: (d) => p.write(d), resize: (c, r) => p.resize(c, r), close: () => p.kill() };
  }

  return { openSsh, openLocal };
}

module.exports = { shells, shellEnv };
