const fs = require('fs');
const path = require('path');
const https = require('https');
const { spawn } = require('child_process');

const BORE_BIN = path.join(__dirname, '..', 'bin', 'bore');
const state = {
  running: false,
  host: process.env.BORE_SERVER || 'bore.pub',
  port: null,
  updatedAt: null,
  lastError: null,
};

function publishToGist(endpoint) {
  const gistId = process.env.GITHUB_GIST_ID;
  const token = process.env.GITHUB_TOKEN;
  if (!gistId || !token) return;

  const body = JSON.stringify({
    files: {
      'endpoint.json': {
        content: JSON.stringify(endpoint, null, 2),
      },
    },
  });

  const req = https.request(
    {
      hostname: 'api.github.com',
      path: `/gists/${gistId}`,
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${token}`,
        'User-Agent': 'homedroid-vpn-proxy',
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
      },
    },
    (res) => {
      res.resume();
      console.log(`[bore] Gist update HTTP ${res.statusCode}`);
    }
  );
  req.on('error', (err) => console.error('[bore] Gist update error:', err.message));
  req.write(body);
  req.end();
}

function startBoreSupervisor(localPort = 8899) {
  if (!fs.existsSync(BORE_BIN)) {
    console.log('[bore] Binary not found at ./bin/bore; tunnel disabled');
    return state;
  }

  const remoteHost = process.env.BORE_SERVER || 'bore.pub';
  const args = ['local', String(localPort), '--to', remoteHost];
  if (process.env.BORE_SECRET) {
    args.push('--secret', process.env.BORE_SECRET);
  }

  let backoffMs = 2000;

  const launch = () => {
    console.log(`[bore] Starting: bore ${args.join(' ')}`);
    const child = spawn(BORE_BIN, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    state.running = true;

    const handleOutput = (chunk) => {
      const text = chunk.toString();
      process.stdout.write(`[bore] ${text}`);
      const match = text.match(/listening at ([^:\s]+):(\d+)/i);
      if (match) {
        backoffMs = 2000;
        state.host = match[1];
        state.port = Number(match[2]);
        state.updatedAt = new Date().toISOString();
        state.lastError = null;
        publishToGist({
          host: state.host,
          port: state.port,
          updatedAt: state.updatedAt,
        });
      }
    };

    child.stdout.on('data', handleOutput);
    child.stderr.on('data', handleOutput);

    child.on('exit', (code, signal) => {
      state.running = false;
      state.lastError = `exited (code=${code}, signal=${signal})`;
      console.warn(`[bore] ${state.lastError}, restarting in ${backoffMs}ms...`);
      setTimeout(launch, backoffMs);
      backoffMs = Math.min(backoffMs * 2, 30000);
    });
  };

  launch();
  return state;
}

module.exports = { startBoreSupervisor, boreState: state };
