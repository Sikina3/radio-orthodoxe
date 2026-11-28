// Local smoke test using an isolated headless Chrome and a synthetic microphone.
// Run against the production server: node tools/radio-browser.test.cjs http://localhost:3107
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

const origin = process.argv[2] || 'http://localhost:3107';
if (!['localhost', '127.0.0.1'].includes(new URL(origin).hostname)) throw new Error('Local test server required');
const executable = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'rto-audio-test-'));
const microphone = path.join(profile, 'test-mic.wav');
const samples = 48000 * 10;
const wav = Buffer.alloc(44 + samples * 2);
wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
wav.writeUInt32LE(48000, 24); wav.writeUInt32LE(96000, 28); wav.writeUInt16LE(2, 32);
wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(samples * 2, 40);
for (let i = 0; i < samples; i++) wav.writeInt16LE(Math.round(0.2 * 32767 * Math.sin(2 * Math.PI * 440 * i / 48000)), 44 + i * 2);
fs.writeFileSync(microphone, wav);
const chrome = spawn(executable, ['--headless=new', '--remote-debugging-pipe', `--user-data-dir=${profile}`,
  '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${microphone}`,
  '--no-first-run', '--no-default-browser-check', '--autoplay-policy=document-user-activation-required'],
{ windowsHide: true, stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] });
let id = 0;
let buffer = '';
const pending = new Map();
const errors = [];
chrome.stdio[4].on('data', chunk => {
  buffer += chunk.toString();
  let index;
  while ((index = buffer.indexOf('\0')) !== -1) {
    const message = JSON.parse(buffer.slice(0, index)); buffer = buffer.slice(index + 1);
    if (message.id) {
      const request = pending.get(message.id);
      if (request) { clearTimeout(request.timer); pending.delete(message.id); message.error ? request.reject(new Error(JSON.stringify(message.error))) : request.resolve(message.result); }
    }
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails);
  }
});
chrome.on('error', error => { for (const request of pending.values()) request.reject(error); });
function send(method, params = {}, sessionId) {
  return new Promise((resolve, reject) => {
    const requestId = ++id;
    const timer = setTimeout(() => { pending.delete(requestId); reject(new Error(`Timeout ${method}`)); }, 20000);
    pending.set(requestId, { resolve, reject, timer });
    chrome.stdio[3].write(JSON.stringify({ id: requestId, method, params, sessionId }) + '\0');
  });
}
async function evaluate(session, expression) {
  const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true }, session);
  if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
  return result.result.value;
}
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(session, expression) {
  for (let i = 0; i < 80; i++) { if (await evaluate(session, expression)) return; await delay(100); }
  throw new Error(`Condition failed: ${expression}\n${await evaluate(session, 'document.body.innerText')}`);
}
const instrumentation = `
  window.__contexts = []; window.__analysers = []; window.__sockets = []; window.__audioStates = [];
  const NativeContext = window.AudioContext;
  window.AudioContext = class extends NativeContext { constructor(options) { super(options); window.__contexts.push(this); } };
  const connect = AudioNode.prototype.connect;
  AudioNode.prototype.connect = function(destination, ...args) {
    const result = connect.call(this, destination, ...args);
    if (destination === this.context.destination) {
      const analyser = this.context.createAnalyser(); analyser.fftSize = 2048;
      connect.call(this, analyser); window.__analysers.push(analyser);
    }
    return result;
  };
  const NativeSocket = window.WebSocket;
  window.WebSocket = class extends NativeSocket { constructor(...args) { super(...args); window.__sockets.push(this); } };
  const NativeWorklet = window.AudioWorkletNode;
  window.AudioWorkletNode = class extends NativeWorklet { constructor(...args) {
    super(...args);
    if (args[1] === 'radio-playback') {
      this.port.addEventListener('message', event => __audioStates.push({ time: performance.now(), ...event.data }));
      this.port.start();
    }
  } };
  const getUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  // Chrome supplies the WAV device. Disable speech filtering of this pure test tone.
  navigator.mediaDevices.getUserMedia = constraints => getUserMedia({ ...constraints,
    audio: { ...constraints.audio, echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
  window.__rms = () => Math.max(0, ...window.__analysers.filter(a => a.context.state === 'running').map(a => {
    const data = new Float32Array(a.fftSize); a.getFloatTimeDomainData(data);
    return Math.sqrt(data.reduce((sum, value) => sum + value * value, 0) / data.length);
  }));
`;

async function page(url, admin = false) {
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  await send('Runtime.enable', {}, sessionId);
  await send('Page.enable', {}, sessionId);
  await send('Page.addScriptToEvaluateOnNewDocument', {
    source: instrumentation + (admin ? "localStorage.setItem('admin_auth', 'true');" : ''),
  }, sessionId);
  await send('Page.navigate', { url }, sessionId);
  await until(sessionId, 'document.readyState === "complete"');
  return sessionId;
}
async function clickText(session, text) {
  await evaluate(session, `(() => { const button = [...document.querySelectorAll('button')].find(b => b.textContent.includes(${JSON.stringify(text)})); if (!button) throw new Error('Button not found: ' + ${JSON.stringify(text)}); button.click(); })()`);
}

(async () => {
  try {
    await send('Browser.getVersion');
    const admin = await page(`${origin}/admin`, true);
    const listener = await page(origin);
    await until(admin, 'window.__sockets.some(s => s.readyState === 1)');
    console.log('Admin buttons:', await evaluate(admin, "[...document.querySelectorAll('button')].map(b => b.textContent.trim()).filter(Boolean)"));
    await clickText(admin, 'Lancer');
    await until(admin, 'document.body.innerText.includes("Vous êtes en direct")');
    await until(listener, 'document.querySelector("[role=status]")?.textContent.includes("En Direct")');
    await evaluate(listener, `document.querySelector('button[aria-label="Écouter le direct"]').click()`);
    await until(listener, 'window.__rms() > 0.01');
    const levels = [];
    for (let i = 0; i < 20; i++) { levels.push(await evaluate(listener, '__rms()')); await delay(100); }
    assert.ok(levels.every(level => level > 0.01), `Audio gaps: ${levels}; states: ${JSON.stringify(await evaluate(listener, '__audioStates'))}`);
    console.log('PASS: browser microphone → capture worklet → server → playback, continuous nonzero audio');
    await evaluate(listener, `document.querySelector('button[aria-label="Mettre en pause"]').click()`);
    await until(listener, '__contexts.every(c => c.state === "closed")');
    await delay(400);
    await evaluate(listener, `document.querySelector('button[aria-label="Écouter le direct"]').click()`);
    await until(listener, '__rms() > 0.01');
    console.log('PASS: pause closes audio, resume starts fresh');
    await evaluate(listener, '__sockets.forEach(socket => socket.close())');
    await until(listener, 'document.querySelector("[role=status]")?.textContent.includes("Hors Ligne")');
    await until(listener, 'document.querySelector("[role=status]")?.textContent.includes("En Direct") && __rms() > 0.01');
    console.log('PASS: listener reconnects and resumes audio');
    await evaluate(admin, '__sockets.forEach(socket => socket.close())');
    await until(listener, 'document.querySelector("[role=status]")?.textContent.includes("Hors Ligne")');
    await until(listener, 'document.querySelector("[role=status]")?.textContent.includes("En Direct") && __rms() > 0.01');
    console.log('PASS: broadcaster reconnects and restores audio');
    assert.deepEqual(errors, []);
    console.log('PASS: no uncaught browser exceptions');
  } finally {
    await send('Browser.close').catch(() => {});
    chrome.kill();
    for (const request of pending.values()) clearTimeout(request.timer);
    // Only our unique, freshly-created temporary profile is removed.
    try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 3 }); } catch { /* Windows may retain locks briefly. */ }
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
