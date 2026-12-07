const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const BIN_DIR = path.join(__dirname, '..', 'bin');
const BORE_BIN = path.join(BIN_DIR, 'bore');
const URL =
  'https://github.com/ekzhang/bore/releases/download/v0.6.0/bore-v0.6.0-aarch64-unknown-linux-musl.tar.gz';

if (process.platform !== 'linux' || process.arch !== 'arm64') {
  console.log(`[install-bore] Skipping download on ${process.platform}/${process.arch}`);
  process.exit(0);
}

if (fs.existsSync(BORE_BIN)) {
  console.log('[install-bore] ./bin/bore already exists');
  process.exit(0);
}

fs.mkdirSync(BIN_DIR, { recursive: true });
const archive = path.join(BIN_DIR, 'bore.tar.gz');

console.log('[install-bore] Downloading bore v0.6.0 for arm64...');
execFileSync('curl', ['-fL', URL, '-o', archive], { stdio: 'inherit' });
execFileSync('tar', ['-xzf', archive, '-C', BIN_DIR], { stdio: 'inherit' });
fs.unlinkSync(archive);
fs.chmodSync(BORE_BIN, 0o755);
console.log('[install-bore] Installed ./bin/bore successfully');
