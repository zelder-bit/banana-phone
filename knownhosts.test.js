const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { trust, replace, forget, sshId, rdpId } = require('./knownhosts');

function hostsFile(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-hosts-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'known_hosts.json');
}

test('a server is saved the first time, and a changed fingerprint is reported, not saved', (t) => {
  const file = hostsFile(t);
  assert.strictEqual(trust(file, 'web:22', 'AA'), undefined); // no file yet: first use
  assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600);
  assert.strictEqual(trust(file, 'web:22', 'AA'), 'AA');
  assert.strictEqual(trust(file, 'web:22', 'BB'), 'AA');
  assert.strictEqual(trust(file, 'web:22', 'BB'), 'AA'); // still the first one: only replace() takes the new one
  replace(file, 'web:22', 'BB');
  assert.strictEqual(trust(file, 'web:22', 'BB'), 'BB');
});

test('forgetting a server leaves the others, and says whether there was one', (t) => {
  const file = hostsFile(t);
  assert.strictEqual(forget(file, 'web:22'), false);
  trust(file, 'web:22', 'AA');
  trust(file, 'db:22', 'CC');
  assert.strictEqual(forget(file, 'web:22'), true);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { 'db:22': 'CC' });
});

test('an unreadable file is an error, never "no servers known", and is left as it is', (t) => {
  const file = hostsFile(t);
  fs.writeFileSync(file, '{"web:22": "AA"');
  for (const act of [() => trust(file, 'web:22', 'BB'), () => replace(file, 'web:22', 'BB'), () => forget(file, 'web:22')]) assert.throws(act, /is unreadable .* to trust servers anew/);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), '{"web:22": "AA"');
});

test('SSH, RDP and a gateway in front of RDP are kept under names of their own', () => {
  assert.strictEqual(sshId({ host: 'web' }), 'web:22');
  assert.strictEqual(sshId({ host: 'web', port: 2222 }), 'web:2222');
  assert.strictEqual(rdpId({ host: 'dc01' }), 'rdp dc01:3389');
  assert.strictEqual(rdpId({ host: 'dc01', gatewayHost: 'gw.example' }), 'rdgw gw.example:443');
  assert.strictEqual(rdpId({ host: 'dc02', gatewayHost: 'gw.example', gatewayPort: 8443 }), 'rdgw gw.example:8443');
});
