const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function worklets(rate = 48000) {
  const classes = {};
  const scope = {
    sampleRate: rate, currentTime: 0, ArrayBuffer, Int16Array, Float32Array,
    AudioWorkletProcessor: class {
      constructor() { this.messages = []; this.port = { postMessage: data => this.messages.push(data) }; }
    },
    registerProcessor: (name, implementation) => { classes[name] = implementation; },
  };
  vm.runInNewContext(fs.readFileSync('public/audio/radio-worklet.js', 'utf8'), scope);
  return { capture: new classes['radio-capture'](), player: new classes['radio-playback']() };
}

function push(player, size = 480, value = 16384) {
  player.port.onmessage({ data: new Int16Array(size).fill(value).buffer });
}
function render(player, size = 128) {
  const output = new Float32Array(size);
  player.process([], [[output]]);
  return output;
}

for (const rate of [12000, 44100, 48000]) {
  test(`capture preserves 2 seconds and pitch at ${rate} Hz`, () => {
    const { capture } = worklets(rate);
    for (let start = 0; start < rate * 2; start += 128) {
      const input = Float32Array.from({ length: Math.min(128, rate * 2 - start) }, (_, i) =>
        0.6 * Math.sin(2 * Math.PI * 440 * (start + i) / rate));
      capture.process([[input]]);
    }
    assert.equal(capture.messages.length, 50);
    const samples = capture.messages.flatMap(message => Array.from(new Int16Array(message.pcm)));
    assert.equal(samples.length, 24000);
    let crossings = 0;
    for (let i = 1; i < samples.length; i++) if (samples[i - 1] <= 0 && samples[i] > 0) crossings++;
    assert.ok(Math.abs(crossings - 880) <= 1, `${crossings} crossings`);
  });
}

test('steady stream stays continuous across packet boundaries and 120 ms delivery jitter', () => {
  const { player } = worklets();
  // Start at 320 ms; simulated network delivers three 40 ms packets at once.
  for (let i = 0; i < 8; i++) push(player);
  let minimum = 1;
  for (let quantum = 0; quantum < 3750; quantum++) {
    if (quantum > 0 && quantum % 45 === 0) for (let j = 0; j < 3; j++) push(player);
    const samples = render(player);
    if (quantum > 2) for (const value of samples) minimum = Math.min(minimum, value);
  }
  assert.ok(minimum > 0.49, `unexpected hole: ${minimum}`);
  assert.equal(player.messages.filter(m => !m.buffering).length, 1);
});

test('an underrun waits for a fresh reserve before resuming', () => {
  const { player } = worklets();
  push(player, 3840);
  for (let i = 0; i < 150; i++) render(player);
  assert.equal(player.playing, false);
  push(player);
  assert.ok(render(player).every(value => value === 0));
  for (let i = 0; i < 12; i++) push(player);
  assert.ok(render(player).some(value => value > 0));
  assert.equal(player.playing, true);
});

test('backlog is bounded and reset discards old audio', () => {
  const { player } = worklets();
  for (let i = 0; i < 200; i++) push(player);
  assert.ok(player.write - player.read <= 18000);
  player.port.onmessage({ data: 'reset' });
  assert.equal(player.write - player.read, 0);
  assert.ok(render(player).every(value => value === 0));
  push(player, 3840, -16384);
  assert.ok(render(player).every(value => value <= 0));
});

test('playback preserves duration at common hardware sample rates', () => {
  for (const rate of [12000, 44100, 48000]) {
    const { player } = worklets(rate);
    push(player, 12000);
    render(player, rate / 2);
    assert.ok(Math.abs(player.read - 6000) < 0.01);
  }
});
