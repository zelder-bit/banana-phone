// Which servers are known: the SSH host keys and RDP certificates trusted so far, kept in known_hosts.json.
// `file` is that file's path, `id` the name a server is kept under (sshId, rdpId), `fp` a fingerprint.
const fs = require('fs');
const store = require('./store');

// An unreadable file must not count as "no hosts known": that would silently re-trust every server.
function knownHosts(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) {
    if (e.code === 'ENOENT') return {};
    throw new Error(`${file} is unreadable (${e.message}); fix or delete it to trust servers anew`);
  }
}
const saveHosts = (file, hosts) => store.save(file, hosts); // atomic write, mode 600

// Trust on first use, for SSH host keys and RDP certificates alike. Returns the fingerprint saved
// before this call: undefined the first time (fp is saved now), equal to fp if unchanged.
function trust(file, id, fp) {
  const hosts = knownHosts(file);
  const saved = hosts[id];
  if (!saved) { hosts[id] = fp; saveHosts(file, hosts); }
  return saved;
}
// The user has agreed to a changed key or certificate.
function replace(file, id, fp) {
  const hosts = knownHosts(file);
  hosts[id] = fp;
  saveHosts(file, hosts);
}
// Returns whether there was anything to forget.
function forget(file, id) {
  const hosts = knownHosts(file);
  if (!(id in hosts)) return false;
  delete hosts[id];
  saveHosts(file, hosts);
  return true;
}

// The name a connection's server is kept under.
const sshId = (c) => `${c.host}:${c.port || 22}`;
// Through a Remote Desktop Gateway, the certificate banana-phone can read and remember is the gateway's.
const gatewayOf = (c) => (c.gatewayHost ? `${c.gatewayHost}:${store.gatewayPort(c)}` : '');
const rdpId = (c) => (c.gatewayHost ? `rdgw ${gatewayOf(c)}` : `rdp ${c.host}:${c.port || 3389}`);

module.exports = { trust, replace, forget, sshId, rdpId, gatewayOf };
