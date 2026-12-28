// Calling the docker program, and the guacd image that is run with it.
const { execFile } = require('child_process');

const NAME = 'banana-phone-guacd';
// 1.6 adds cert-fingerprints; still serves guacamole-common-js 1.5 clients. The digest is the one of the multi-platform
// index (x86 and ARM), from `docker buildx imagetools inspect guacamole/guacd:1.6.0`: a tag can be moved, a digest cannot.
const IMAGE = 'guacamole/guacd:1.6.0@sha256:8974eaa9ba32f713daf311e7cc8cd7e4cdfba1edea39eed75524e78ef4b08f4f';
const GUACD_PORT = 4822;
const docker = (args) => new Promise((resolve, reject) =>
  execFile('docker', args, { timeout: 300000 }, (err, stdout, stderr) =>
    err ? reject(err.code === 'ENOENT' ? Object.assign(new Error('Docker is not installed'), { code: 'NO_DOCKER' }) : new Error((stderr || err.message).trim()))
        : resolve(stdout.trim())));

module.exports = { NAME, IMAGE, GUACD_PORT, docker };
