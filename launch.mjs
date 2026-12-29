// Open a dedicated, persistent browser profile with CDP enabled for the other scripts.
// Log in to WE Learn once in this window; the session stays in .state/browser-profile.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const STATE = path.resolve(process.env.WELEARN_STATE_DIR || path.join(ROOT, '.state'));
const profile = path.join(STATE, 'browser-profile');
const port = process.env.WELEARN_CDP_PORT || '9222';
const entry = process.env.WELEARN_URL || 'https://welearn.sflep.com/';
fs.mkdirSync(profile, { recursive: true });

const candidates = process.env.WELEARN_BROWSER ? [process.env.WELEARN_BROWSER] : process.platform === 'win32'
  ? [
      process.env['PROGRAMFILES(X86)'] && path.join(process.env['PROGRAMFILES(X86)'], 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      process.env['PROGRAMFILES'] && path.join(process.env['PROGRAMFILES'], 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      process.env['PROGRAMFILES'] && path.join(process.env['PROGRAMFILES'], 'Google', 'Chrome', 'Application', 'chrome.exe'),
      process.env['LOCALAPPDATA'] && path.join(process.env['LOCALAPPDATA'], 'Google', 'Chrome', 'Application', 'chrome.exe'),
    ]
  : process.platform === 'darwin'
    ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge']
    : ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge'];
const executable = candidates.filter(Boolean).find(p => fs.existsSync(p));
if (!executable) {
  console.error('No Chromium-based browser found. Set WELEARN_BROWSER to the executable path.');
  process.exit(1);
}
const args = [
  `--remote-debugging-port=${port}`,
  '--remote-allow-origins=*',
  `--user-data-dir=${profile}`,
  '--no-first-run',
  '--no-default-browser-check',
  entry,
];
const child = spawn(executable, args, { detached: true, stdio: 'ignore' });
child.unref();
console.log(`Started ${path.basename(executable)} with CDP on 127.0.0.1:${port}.`);
console.log('If a WE Learn login page appears, sign in in that window. Only use an account you are entitled to use.');
