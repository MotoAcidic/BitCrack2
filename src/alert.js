'use strict';

const https = require('https');
const { URL } = require('url');

// Fire-and-forget Discord webhook post. Never throws - alert failures should
// never take down a long-running search. Resolves true/false so the caller
// can log success/failure without it being fatal either way.
function sendDiscordAlert(webhookUrl, content) {
  return new Promise((resolve) => {
    let target;
    try {
      target = new URL(webhookUrl);
    } catch (err) {
      console.error(`Discord alert skipped: invalid webhook URL (${err.message})`);
      resolve(false);
      return;
    }

    const body = JSON.stringify({ content });
    const req = https.request(
      {
        hostname: target.hostname,
        path: target.pathname + target.search,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body)
        },
        timeout: 10000
      },
      (res) => {
        res.resume();
        const ok = res.statusCode >= 200 && res.statusCode < 300;
        if (!ok) console.error(`Discord alert failed: HTTP ${res.statusCode}`);
        resolve(ok);
      }
    );
    req.on('timeout', () => req.destroy(new Error('timed out')));
    req.on('error', (err) => {
      console.error(`Discord alert failed: ${err.message}`);
      resolve(false);
    });
    req.write(body);
    req.end();
  });
}

module.exports = { sendDiscordAlert };
