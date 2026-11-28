export const AUDIO_SOCKET_OPTIONS = {
  transports: ['websocket', 'polling'],
  tryAllTransports: true,
};

const modules = new WeakMap();

export function createRadioContext() {
  const Context = window.AudioContext || window.webkitAudioContext;
  if (!Context) throw new Error('Audio non pris en charge par ce navigateur.');
  // Use the device rate; the worklet converts to/from the fixed wire rate.
  const context = new Context({ latencyHint: 'interactive' });
  return context;
}

export function loadRadioWorklet(context) {
  if (!context.audioWorklet) {
    return Promise.reject(new Error('Le direct nécessite HTTPS et un navigateur compatible AudioWorklet.'));
  }
  if (!modules.has(context)) {
    modules.set(context, context.audioWorklet.addModule('/audio/radio-worklet.js'));
  }
  return modules.get(context);
}

export async function createCapture(context, source, onPacket) {
  await loadRadioWorklet(context);
  const node = new AudioWorkletNode(context, 'radio-capture', {
    channelCount: 1, channelCountMode: 'explicit', outputChannelCount: [1],
  });
  node.port.onmessage = ({ data }) => {
    // A busy page must not flush old captured audio into the live stream.
    if (context.state === 'running' && context.currentTime - data.time < 0.5) onPacket(data.pcm);
  };
  source.connect(node);
  node.connect(context.destination);
  let stopped = false;
  return { stop() {
    if (stopped) return;
    stopped = true;
    node.port.onmessage = null; node.port.close(); node.disconnect(); source.disconnect(node);
  } };
}

export async function createPlayback(context, onBuffering = () => {}) {
  await loadRadioWorklet(context);
  const node = new AudioWorkletNode(context, 'radio-playback', {
    numberOfInputs: 0, outputChannelCount: [1],
  });
  const gain = context.createGain();
  node.connect(gain);
  gain.connect(context.destination);
  node.port.onmessage = ({ data }) => onBuffering(data.buffering);
  return {
    push(data) {
      if (context.state !== 'running') return;
      const bytes = data instanceof ArrayBuffer ? data :
        ArrayBuffer.isView(data) ? data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) : null;
      if (bytes && bytes.byteLength > 0 && bytes.byteLength <= 32768 && bytes.byteLength % 2 === 0) node.port.postMessage(bytes);
    },
    reset() { node.port.postMessage('reset'); },
    volume(value) { gain.gain.setTargetAtTime(value, context.currentTime, 0.01); },
    stop() { node.port.onmessage = null; node.port.close(); node.disconnect(); gain.disconnect(); },
  };
}

export function sendAudio(socket, event, pcm) {
  if (!socket?.connected) return;
  // Keep polling fallback reliable; volatile packets cause regular holes there.
  // Bound congestion rather than queueing unlimited obsolete live audio.
  if ((socket.io.engine?.writeBuffer.length ?? 0) > 24) return;
  socket.emit(event, pcm);
}

export async function announceBroadcast(socket, title) {
  if (!socket?.connected) throw new Error('Connexion au serveur interrompue.');
  const result = await socket.timeout(5000).emitWithAck('start-stream', title);
  if (!result?.ok) throw new Error(result?.error || 'Le serveur refuse le démarrage du direct.');
}
