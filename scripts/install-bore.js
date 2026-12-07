const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { execFileSync } = require('child_process');

const BIN_DIR = path.join(__dirname, '..', 'bin');
const BORE_BIN = path.join(BIN_DIR, 'bore');
const URL =
  'https://github.com/ekzhang/bore/releases/download/v0.6.0/bore-v0.6.0-aarch64-unknown-linux-musl.tar.gz';

async function downloadBuffer(url) {
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} downloading ${url}`);
  }
  const arrayBuf = await res.arrayBuffer();
  return Buffer.from(arrayBuf);
}

// Minimal POSIX/USTAR tar extractor in pure Node so we don't depend on external `tar`
function extractTarGz(gzBuffer, outDir) {
  const tarBuffer = zlib.gunzipSync(gzBuffer);
  let offset = 0;

  while (offset + 512 <= tarBuffer.length) {
    const header = tarBuffer.subarray(offset, offset + 512);
    const isZeroBlock = header.every((b) => b === 0);
    if (isZeroBlock) break;

    const rawName = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
    const rawPrefix = header.subarray(345, 500).toString('utf8').replace(/\0.*$/, '');
    const fullName = rawPrefix ? `${rawPrefix}/${rawName}` : rawName;
    const typeFlag = String.fromCharCode(header[156]);
    const sizeOctal = header.subarray(124, 136).toString('utf8').replace(/\0.*$/, '').trim();
    const size = parseInt(sizeOctal || '0', 8);

    offset += 512;
    const dataEnd = offset + size;
    if (dataEnd > tarBuffer.length) {
      throw new Error('Corrupt tar archive: unexpected EOF');
    }

    const cleanName = fullName.replace(/^\.\//, '');
    if (cleanName) {
      const destPath = path.join(outDir, cleanName);
      if (typeFlag === '5' || cleanName.endsWith('/')) {
        fs.mkdirSync(destPath, { recursive: true });
      } else if (typeFlag === '0' || typeFlag === '' || typeFlag === '\0') {
        fs.mkdirSync(path.dirname(destPath), { recursive: true });
        fs.writeFileSync(destPath, tarBuffer.subarray(offset, dataEnd));
      }
    }

    const paddedSize = Math.ceil(size / 512) * 512;
    offset += paddedSize;
  }
}

async function main() {
  if (process.platform !== 'linux' || process.arch !== 'arm64') {
    console.log(`[install-bore] Skipping download on ${process.platform}/${process.arch}`);
    return;
  }

  if (fs.existsSync(BORE_BIN)) {
    fs.chmodSync(BORE_BIN, 0o755);
    console.log('[install-bore] ./bin/bore already exists');
    return;
  }

  fs.mkdirSync(BIN_DIR, { recursive: true });
  console.log('[install-bore] Downloading bore v0.6.0 for arm64 via Node fetch...');
  const gzBuffer = await downloadBuffer(URL);

  try {
    extractTarGz(gzBuffer, BIN_DIR);
  } catch (err) {
    console.warn('[install-bore] Pure-JS untar fallback to system tar:', err.message);
    const archive = path.join(BIN_DIR, 'bore.tar.gz');
    fs.writeFileSync(archive, gzBuffer);
    execFileSync('tar', ['-xzf', archive, '-C', BIN_DIR], { stdio: 'inherit' });
    fs.unlinkSync(archive);
  }

  if (!fs.existsSync(BORE_BIN)) {
    throw new Error('Extracted archive did not contain ./bin/bore');
  }

  fs.chmodSync(BORE_BIN, 0o755);
  console.log('[install-bore] Installed ./bin/bore successfully');
}

main().catch((err) => {
  console.error('[install-bore] Failed:', err);
  process.exit(1);
});
