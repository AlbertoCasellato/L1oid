// Voice in the chats: a microphone in the message box (dictation) and "Read aloud" on the replies. Both work only
// when the Voice extra (extras/voice) is installed and its models are downloaded; otherwise nothing shows.
import { S } from './state.js';
import { h, icon, api, apiBlob, toast, showError } from './dom.js';

let info = null, asked = 0, asking = null;
export const voiceInstalled = () => (S.extras || []).some((x) => x.id === 'voice');
/** What Voice can do now ({stt, tts, settings}), asked at most once a minute. */
export function voiceInfo(force = false) {
  if (!voiceInstalled()) return Promise.resolve(null);
  if (!force && info && Date.now() - asked < 60000) return Promise.resolve(info);
  if (!asking) {
    asking = api('GET', '/api/x/voice').then((d) => { info = d; asked = Date.now(); return d; }).catch(() => null).finally(() => { asking = null; });
  }
  return asking;
}
export const canDictate = () => !!(info && info.stt);
export const canSpeak = () => !!(info && info.tts);
export const autoRead = () => !!(info && info.tts && info.settings && info.settings.auto_read);

// ---------------------------------------------------------------- reading aloud
let playing = null; // { audio, btn, url }
function stopPlaying() {
  if (!playing) return;
  const was = playing;
  if (was.audio) was.audio.pause();
  if (was.done) was.done(); // the loop of speak() waiting for this piece to end goes on, and stops
  if (was.url) URL.revokeObjectURL(was.url);
  if (was.btn) was.btn.classList.remove('is-speaking', 'is-loading');
  playing = null;
  if (was.onEnd) was.onEnd();
}
/** A text in pieces to say one after the other: the first one short (a sentence), so the voice starts at once. */
function pieces(text) {
  const sents = text.replace(/\s*\n+\s*/g, '\n').split(/(?<=[。！？])|(?<=[.!?…])\s+|\n/).map((x) => x.trim()).filter(Boolean);
  const out = [];
  for (const x of sents) {
    const last = out[out.length - 1];
    if (last != null && out.length > 1 && last.length + x.length < 260) out[out.length - 1] = `${last} ${x}`;
    else if (last != null && out.length === 1 && last.length < 40) out[0] = `${last} ${x}`; // a first piece of one word: one more
    else out.push(x);
  }
  return out.length ? out : [text];
}
/** Kokoro warmed up in the background (when the mouse reaches a speaker), so the first sentence does not wait for it. */
let warmed = 0;
export function warmVoice() {
  if (!voiceInstalled() || Date.now() - warmed < 300000) return;
  warmed = Date.now();
  api('GET', '/api/x/voice?warm=1').catch(() => {});
}
/** Read a text aloud; pressing the same button again stops it. `opts` goes with the request (lang, voice, speed, mix:
 *  the voice designer), but onAudio(audio), called as each piece starts playing, and onEnd(). It is said a sentence or
 *  two at a time, the next piece made while this one plays: the voice starts after the first sentence, not the whole. */
export async function speak(text, btn = null, opts = {}) {
  const { onAudio, onEnd, ...more } = opts || {};
  const again = playing && playing.btn === btn && btn;
  stopPlaying();
  if (again) return;
  if (btn) btn.classList.add('is-loading');
  const me = { btn, audio: null, url: '', onEnd };
  playing = me;
  const parts = pieces(String(text || ''));
  const make = (i) => apiBlob('POST', '/api/x/voice/tts', { text: parts[i], ...more }).then((r) => r.blob);
  try {
    let next = make(0);
    for (let i = 0; i < parts.length; i++) {
      const blob = await next;
      if (playing !== me) return; // stopped meanwhile
      next = i + 1 < parts.length ? make(i + 1) : null;
      if (next) next.catch(() => {});
      if (me.url) URL.revokeObjectURL(me.url);
      me.url = URL.createObjectURL(blob);
      me.audio = new Audio(me.url);
      if (btn) { btn.classList.remove('is-loading'); btn.classList.add('is-speaking'); }
      await new Promise((resolve, reject) => {
        me.audio.addEventListener('ended', resolve);
        me.audio.addEventListener('error', () => reject(Object.assign(new Error('The browser could not play the voice.'), { name: 'NotSupportedError' })));
        me.audio.play().then(() => { if (onAudio) onAudio(me.audio); }).catch(reject);
        me.done = resolve;
      });
      if (playing !== me) return;
      if (next && btn) btn.classList.add('is-loading');
    }
    if (playing === me) stopPlaying();
  } catch (e) {
    if (playing === me) {
      if (me.url) URL.revokeObjectURL(me.url);
      if (btn) btn.classList.remove('is-loading', 'is-speaking');
      playing = null;
      if (me.onEnd) me.onEnd();
    }
    if (e.name === 'NotSupportedError' || e.name === 'NotAllowedError') toast(e.name === 'NotAllowedError' ? 'The browser did not let the page play sound: click the speaker again.' : 'The browser could not play the voice. Restart the app after updating it.', 'error');
    else showError(e);
  }
}
export const stopSpeaking = stopPlaying;

// ---------------------------------------------------------------- dictation
/** The microphone button: click to talk, click again (or Enter) to stop; the words go where onText puts them. */
export function micButton(onText) {
  let rec = null, chunks = [], started = 0, timer = 0, stream = null, cancelled = false;
  const label = h('span.mic-time');
  const btn = h('button.mic-btn', { type: 'button', title: 'Dictate: click, talk, click again', 'aria-label': 'Dictate', hidden: !canDictate(), onclick: () => toggle() }, icon('mic', 18), label);
  const setState = (s) => { btn.dataset.state = s; btn.setAttribute('aria-pressed', String(s === 'rec')); };
  const tick = () => { const s = Math.floor((Date.now() - started) / 1000); label.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; if (s >= 180) stop(); };
  async function start() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      toast('The microphone works only on this computer, or over https (Settings > App).', 'error');
      return;
    }
    cancelled = false;
    setState('starting');
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } }); } catch (e) {
      setState('idle');
      toast(e.name === 'NotAllowedError' ? 'The browser was not allowed to use the microphone.' : `No microphone: ${e.message}`, 'error');
      return;
    }
    if (cancelled || !btn.isConnected) {
      if (stream) for (const t of stream.getTracks()) t.stop();
      stream = null;
      setState('idle');
      return;
    }
    const type = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/webm', 'audio/mp4'].find((t) => window.MediaRecorder && window.MediaRecorder.isTypeSupported(t)) || '';
    rec = new window.MediaRecorder(stream, type ? { mimeType: type } : undefined);
    chunks = []; cancelled = false;
    rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    rec.onstop = finish;
    rec.start(250);
    started = Date.now(); tick(); timer = setInterval(tick, 500);
    setState('rec');
    document.addEventListener('keydown', onKey, true);
  }
  function stop(cancel = false) {
    cancelled = cancel;
    clearInterval(timer);
    document.removeEventListener('keydown', onKey, true);
    if (rec && rec.state !== 'inactive') rec.stop();
    if (stream) for (const t of stream.getTracks()) t.stop();
  }
  function onKey(e) {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); stop(true); }
    else if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); e.stopPropagation(); stop(); }
  }
  async function finish() {
    label.textContent = '';
    if (cancelled || !chunks.length) { setState('idle'); return; }
    setState('busy');
    try {
      const blob = new Blob(chunks, { type: rec.mimeType || 'audio/webm' });
      const r = await api('POST', '/api/x/voice/stt', blob);
      if (r.text) onText(r.text); else toast('No words were heard.');
    } catch (e) { showError(e); }
    setState('idle');
  }
  const toggle = () => (btn.dataset.state === 'rec' ? stop() : (btn.dataset.state === 'busy' || btn.dataset.state === 'starting') ? null : start());
  setState('idle');
  btn.refresh = () => { btn.hidden = !canDictate(); };
  btn.cancel = () => { cancelled = true; if (btn.dataset.state === 'rec') stop(true); };
  return btn;
}
