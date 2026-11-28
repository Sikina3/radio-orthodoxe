const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const http = require('node:http');
const { Server } = require('socket.io');
const { io } = require('socket.io-client');

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
function event(socket, name, predicate = () => true) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => { socket.off(name, receive); reject(new Error(`Timeout: ${name}`)); }, 3000);
    function receive(data) {
      if (!predicate(data)) return;
      clearTimeout(timeout); socket.off(name, receive); resolve(data);
    }
    socket.on(name, receive);
  });
}

async function fixture(t) {
  let transport;
  let ready;
  const listening = new Promise(resolve => { ready = resolve; });
  // Run the real server handlers with a stub Next HTTP renderer, on an ephemeral port.
  vm.runInNewContext(fs.readFileSync('server.js', 'utf8'), {
    require(name) {
      if (name === 'next') return () => ({ prepare: () => Promise.resolve(), getRequestHandler: () => (_req, res) => res.end('test') });
      if (name === 'http') return { createServer(handler) {
        const server = http.createServer(handler);
        server.on('listening', () => ready(server));
        return server;
      } };
      if (name === 'socket.io') return { Server: class extends Server { constructor(...args) { super(...args); transport = this; } } };
      return require(name);
    },
    Buffer, process: { env: { PORT: '0', NODE_ENV: 'test' } }, console: { log() {} },
  });
  const server = await listening;
  const clients = [];
  t.after(async () => { clients.forEach(socket => socket.disconnect()); await new Promise(resolve => transport.close(resolve)); });
  return async (mode = 'websocket') => {
    const socket = io(`http://localhost:${server.address().port}`, { transports: [mode], forceNew: true, reconnection: false, autoConnect: false });
    clients.push(socket);
    const connected = event(socket, 'connect'); socket.connect(); await connected;
    return socket;
  };
}

for (const mode of ['websocket', 'polling']) {
  test(`real relay delivers ordered PCM without holes over ${mode}`, async t => {
    const connect = await fixture(t);
    const admin = await connect(mode);
    const listener = await connect(mode);
    const live = event(listener, 'live-status', Boolean);
    const ack = await admin.timeout(3000).emitWithAck('start-stream', 'Test audio');
    assert.equal(ack.ok, true); await live;
    const received = [];
    listener.on('audio-stream', data => received.push(Buffer.from(data)));
    for (let i = 0; i < 30; i++) {
      admin.emit('audio-data', Buffer.alloc(960, i));
      await delay(10);
    }
    for (let i = 0; i < 100 && received.length < 30; i++) await delay(10);
    assert.equal(received.length, 30);
    received.forEach((bytes, i) => assert.deepEqual(bytes, Buffer.alloc(960, i)));
  });
}

test('late audio cannot restart a stopped stream and another client cannot interrupt it', async t => {
  const connect = await fixture(t);
  const admin = await connect(); const stranger = await connect(); const listener = await connect();
  await admin.timeout(3000).emitWithAck('start-stream', 'Original');
  const rejected = await stranger.timeout(3000).emitWithAck('start-stream', 'Other');
  assert.equal(rejected.ok, false);
  stranger.emit('stop-stream');
  const packet = event(listener, 'audio-stream');
  admin.emit('audio-data', Buffer.alloc(960)); await packet;
  const stopped = event(listener, 'live-status', live => !live);
  admin.emit('stop-stream'); await stopped;
  let restarted = false; let audio = 0;
  listener.on('live-status', live => { if (live) restarted = true; });
  listener.on('audio-stream', () => audio++);
  admin.emit('audio-data', Buffer.alloc(960));
  stranger.emit('audio-data', Buffer.alloc(960));
  await delay(100);
  assert.equal(restarted, false); assert.equal(audio, 0);
});

test('a reconnected broadcaster can restore its title and audio', async t => {
  const connect = await fixture(t);
  const admin = await connect(); const listener = await connect();
  await admin.timeout(3000).emitWithAck('start-stream', 'Matines');
  const offline = event(listener, 'live-status', live => !live);
  admin.disconnect(); await offline;
  const replacement = await connect();
  const title = event(listener, 'current-show', name => name === 'Matines');
  await replacement.timeout(3000).emitWithAck('start-stream', 'Matines'); await title;
  const packet = event(listener, 'audio-stream');
  replacement.emit('audio-data', Buffer.alloc(960, 42));
  assert.deepEqual(Buffer.from(await packet), Buffer.alloc(960, 42));
});

test('guest audio is relayed only during the accepted session', async t => {
  const connect = await fixture(t);
  const admin = await connect(); const guest = await connect();
  await admin.timeout(3000).emitWithAck('start-stream', 'Matines');
  const request = event(admin, 'pending-requests-update', requests => requests.length === 1);
  guest.emit('request-to-speak', { name: 'Test' }); await request;
  const accepted = event(guest, 'speak-request-accepted');
  admin.emit('accept-speak-request', { socketId: guest.id }); await accepted;
  const audio = event(admin, 'listener-audio-stream');
  guest.emit('listener-audio', Buffer.alloc(960, 15));
  assert.deepEqual(Buffer.from(await audio), Buffer.alloc(960, 15));
  const ended = event(admin, 'speaker-off-air');
  guest.emit('listener-hang-up'); await ended;
  let count = 0;
  admin.on('listener-audio-stream', () => count++);
  guest.emit('listener-audio', Buffer.alloc(960)); await delay(100);
  assert.equal(count, 0);
});
