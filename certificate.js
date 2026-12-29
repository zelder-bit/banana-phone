// Reads the certificate an RDP server or a Remote Desktop Gateway shows, and looks up the address it is read from.
const net = require('net');
const tls = require('tls');
const dns = require('dns');

// Asks an RDP server to switch to TLS, as every RDP client does first, and returns
// { fingerprint: SHA-256 of its certificate ("AB:CD:…"), nla: whether it picked NLA over plain TLS }.
// Fails if the server only offers legacy RDP security, which has no certificate to check.
// Windows' self-signed RDP certificates usually allow only "key encipherment". Electron's TLS library
// (BoringSSL) then rejects a modern (ECDHE) handshake with KEY_USAGE_BIT_INCORRECT, while FreeRDP in guacd
// accepts it. RSA key exchange is exactly what key encipherment permits, so retry with that; the probe
// only reads the certificate and sends nothing secret.
const RSA_KEY_EXCHANGE = { maxVersion: 'TLSv1.2', ciphers: 'AES256-GCM-SHA384:AES128-GCM-SHA256:AES256-SHA:AES128-SHA' };

async function rdpFingerprint(host, port) {
  try {
    return await probeRdp(host, port, {});
  } catch (e) {
    if (!/KEY_USAGE_BIT_INCORRECT/.test(e.message)) throw e;
    return probeRdp(host, port, RSA_KEY_EXCHANGE).catch(() => {
      throw new Error(`${host}'s certificate only allows RSA key exchange, which the server refused, so its identity could not be read`);
    });
  }
}

function probeRdp(host, port, tlsOptions) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(port, host);
    const fail = (msg) => { sock.destroy(); reject(new Error(msg)); }; // no-op once resolved
    sock.setTimeout(10000, () => fail(`${host}:${port} did not answer in time`)); // idle timer, covers the TLS handshake too
    sock.once('error', (e) => fail(`${host}:${port}: ${e.message}`));
    sock.once('close', () => fail(`${host}:${port} closed the connection`));
    // TPKT header (4 bytes) + X.224 Connection Request (7) + RDP_NEG_REQ (8) asking for TLS (1) or NLA (2)
    sock.write(Buffer.from([3, 0, 0, 19, 14, 0xe0, 0, 0, 0, 0, 0, 1, 0, 8, 0, 3, 0, 0, 0]));
    let buf = Buffer.alloc(0);
    sock.on('data', function onData(d) {
      buf = Buffer.concat([buf, d]);
      if (buf[0] !== 3) return fail(`${host}:${port} does not look like an RDP server`); // TPKT version is always 3
      if (buf.length < 4 || buf.length < buf.readUInt16BE(2)) return; // TPKT length says more is coming
      sock.off('data', onData);
      // byte 11: 2 = RDP_NEG_RSP, 3 = RDP_NEG_FAILURE; bytes 15-18: the protocol picked (or failure code)
      if (buf.length >= 19 && buf[11] === 3) return fail(`${host} refused TLS and NLA (failure code ${buf.readUInt32LE(15)})`);
      const selected = buf.length >= 19 && buf[11] === 2 ? buf.readUInt32LE(15) : 0;
      if ((selected & 3) === 0) return fail(`${host} only offers legacy RDP security, so its identity cannot be checked`);
      const t = tls.connect({ socket: sock, rejectUnauthorized: false, ...tlsOptions }, () => {
        const fingerprint = t.getPeerCertificate().fingerprint256;
        t.destroy();
        fingerprint ? resolve({ fingerprint, nla: (selected & 2) !== 0 }) : reject(new Error(`${host} sent no certificate`));
      });
      t.once('error', (e) => fail(`${host}: TLS failed: ${e.message}`));
    });
  });
}

// A Remote Desktop Gateway is an HTTPS server: the SHA-256 fingerprint ("AB:CD:…") of the certificate it shows.
// shortcut: no retry for a certificate that only allows RSA key exchange (see rdpFingerprint); add it if a gateway turns up with one.
// The gateway is dialled by address, as guacd will dial it (see openRemote in guacd.js), so both are shown the same certificate:
// a server with several picks one by the name it is asked for, and an address is no name.
async function tlsFingerprint(host, port) {
  const address = await resolveHost(host);
  return new Promise((resolve, reject) => {
    const t = tls.connect({ host: address, port, rejectUnauthorized: false }, () => {
      const fingerprint = t.getPeerCertificate().fingerprint256;
      t.destroy();
      fingerprint ? resolve(fingerprint) : reject(new Error(`${host} sent no certificate`));
    });
    const fail = (msg) => { t.destroy(); reject(new Error(msg)); }; // no-op once resolved
    t.setTimeout(10000, () => fail(`${host}:${port} did not answer in time`));
    t.once('error', (e) => fail(`${host}:${port}: ${e.message}`));
  });
}

// guacd usually runs in Docker, whose DNS is only a copy of /etc/resolv.conf: no /etc/hosts, mDNS or VPN
// split DNS. So look the name up here, the way the rest of the system (and other RDP apps) does,
// and give guacd the address. IPv4 first: Docker's default bridge network has no IPv6.
async function resolveHost(host) {
  try {
    return (await dns.promises.lookup(host, { order: 'ipv4first' })).address;
  } catch (e) {
    throw new Error(`Could not look up ${host}: ${e.code || e.message}`);
  }
}

module.exports = { rdpFingerprint, tlsFingerprint, resolveHost };
