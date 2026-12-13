// Natural voice, fully in the browser: Kokoro-82M (Apache-2.0) via Transformers.js.
// Runs in a worker so generating speech never stalls the ball tracker.
import { KokoroTTS } from 'https://cdn.jsdelivr.net/npm/kokoro-js@1.2.1/+esm';

const MODEL = 'onnx-community/Kokoro-82M-v1.0-ONNX';
let tts = null, loading = null;

async function load() {
  if (tts) return tts;
  if (!loading) loading = (async () => {
    const webgpu = !!(self.navigator && navigator.gpu && (await navigator.gpu.requestAdapter().catch(() => null)));
    try {
      tts = await KokoroTTS.from_pretrained(MODEL, webgpu ? { dtype: 'fp32', device: 'webgpu' } : { dtype: 'q8', device: 'wasm' });
    } catch (e) {
      if (!webgpu) throw e;
      tts = await KokoroTTS.from_pretrained(MODEL, { dtype: 'q8', device: 'wasm' }); // WebGPU failed: CPU fallback
    }
    try { await tts.generate('Ready.', { voice: 'af_heart' }); } catch {} // warm up (GPU shaders) so the first real reply starts fast
    self.postMessage({ type: 'ready', device: webgpu ? 'webgpu' : 'wasm' });
    return tts;
  })();
  return loading;
}

// speak one sentence at a time so the first words play while the rest are generated
const sentences = (t) => t.match(/[^.!?]+[.!?]+["')\]]*|[^.!?]+$/g)?.map((s) => s.trim()).filter(Boolean) || [t];
let current = 0;

self.onmessage = async ({ data }) => {
  try {
    if (data.type === 'load') { await load(); return; }
    if (data.type === 'cancel') { current = data.id; return; }
    if (data.type === 'speak') {
      current = data.id;
      const m = await load();
      for (const s of sentences(data.text)) {
        if (current !== data.id) return; // a newer request replaced this one
        const a = await m.generate(s, { voice: data.voice || 'af_heart', speed: data.speed || 1 });
        if (current !== data.id) return;
        self.postMessage({ type: 'audio', id: data.id, audio: a.audio, sr: a.sampling_rate }, [a.audio.buffer]);
      }
      self.postMessage({ type: 'done', id: data.id });
    }
  } catch (e) {
    self.postMessage({ type: 'error', id: data.id, error: String(e?.message || e) });
  }
};
