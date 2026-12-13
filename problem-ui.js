// "Generate a problem": Claude looks at what is on screen plus the measured numbers and writes one
// physics problem about it. The student types a number; the app checks it, gives hints one at a
// time, and shows the worked solution. Used by Throw it, Imagine it and Crash lab.
//
// createProblemPanel({ mode, context, quiz }) returns { el, setReady(on), clear() }.
// context() -> { facts: {label: value}, image?: base64 jpeg, checks?: {key: {label, value, unit}} } or null.
//   checks are what the video itself measured; Claude names the one that matches its answer, and once
//   the student solves it the panel shows "you calculated X, the video measured Y".
// quiz(on, problem) is called when a problem opens (on) and when it is solved, revealed or cleared (off):
//   the page hides its numbers and jumps to problem.moment while on. body gets the class "quiz".

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/** Grab a canvas, image or video as a small base64 JPEG for Claude (null if the browser refuses). */
export function snapshot(src, w = 640) {
  try {
    const sw = src.videoWidth || src.width, sh = src.videoHeight || src.height; if (!sw || !sh) return null;
    const c = document.createElement('canvas'); c.width = w; c.height = Math.round(sh * w / sw);
    c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.75).split(',')[1];
  } catch { return null; }
}
/** A video frame with an overlay canvas drawn on top, as the student sees it. */
export function snapshotStack(video, overlay, w = 640) {
  try {
    const sw = video.videoWidth, sh = video.videoHeight; if (!sw || !sh) return snapshot(overlay, w);
    const c = document.createElement('canvas'); c.width = w; c.height = Math.round(sh * w / sw);
    const g = c.getContext('2d'); g.drawImage(video, 0, 0, c.width, c.height);
    if (overlay) g.drawImage(overlay, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.75).split(',')[1];
  } catch { return null; }
}

export function createProblemPanel({ mode, context, quiz }) {
  const el = document.createElement('section');
  el.className = 'sec probPanel';
  el.innerHTML = `
    <h3>Problem <span class="aux">written by Claude</span></h3>
    <button class="probGo" disabled>📝 Generate a problem</button>
    <div class="probMsg note"></div>
    <div class="probQuiz note" hidden>🙈 Numbers on screen are hidden until you solve it.</div>
    <div class="probCard" hidden>
      <div class="probTitle"></div>
      <div class="probQ"></div>
      <ul class="probGiven mono"></ul>
      <form class="probForm">
        <input type="text" inputmode="decimal" placeholder="Your answer" autocomplete="off" aria-label="Your answer">
        <span class="probUnit mono"></span>
        <button type="submit">Check</button>
      </form>
      <div class="probFb"></div>
      <div class="probHints"></div>
      <div class="probBtns">
        <button type="button" data-a="hint">💡 Hint</button>
        <button type="button" data-a="sol">Show solution</button>
      </div>
      <div class="probSol" hidden></div>
    </div>`;
  const $ = (s) => el.querySelector(s);
  let P = null, hintN = 0, tries = 0, busy = false, seq = 0, ready = false, checks = {}, quizOn = false, mine = null;
  const previous = [];

  function setReady(on) {
    ready = !!on;
    $('.probGo').disabled = !ready || busy;
    if (!ready && !P) $('.probMsg').textContent = '';
  }
  function setQuiz(on) {
    if (on === quizOn) return;
    quizOn = on;
    document.body.classList.toggle('quiz', on);
    $('.probQuiz').hidden = !on;
    try { quiz?.(on, P); } catch (e) { console.warn('[problem] quiz hook', e); }
  }
  const sig = (v) => (Math.abs(v) >= 100 ? Math.round(v) : +v.toPrecision(3));
  function videoLine() { // compare with what the video measured, if Claude matched one and it is in the same ballpark
    const c = checks[P.check_key]; if (!c || !Number.isFinite(c.value)) return '';
    if (Math.abs(c.value - P.answer) > Math.max(0.25 * Math.abs(P.answer), 0.05)) return '';
    return `<div class="probVideo">${mine != null ? `You calculated <b>${sig(mine)} ${esc(P.unit)}</b>. ` : ''}The video measured <b>${sig(c.value)} ${esc(c.unit)}</b>${c.label ? ` <span>(${esc(c.label)})</span>` : ''}.</div>`;
  }
  function clear() {
    setQuiz(false);
    seq++; P = null; busy = false; hintN = 0; tries = 0;
    $('.probCard').hidden = true; $('.probMsg').textContent = '';
    $('.probGo').textContent = '📝 Generate a problem'; $('.probGo').disabled = !ready;
  }
  function showSolution(solved) {
    $('.probSol').hidden = false;
    $('.probSol').innerHTML = videoLine() + `<b>${solved ? 'How it works' : 'Solution'}</b><pre>${esc(P.solution)}</pre><div class="probTake">${esc(P.takeaway)}</div>`;
    $('[data-a="sol"]').hidden = true; $('[data-a="hint"]').hidden = true;
    setQuiz(false); // the numbers come back
  }
  async function generate() {
    if (busy || !ready) return;
    const ctx = context(); if (!ctx) { $('.probMsg').textContent = 'Nothing to ask about yet.'; return; }
    setQuiz(false);
    const my = ++seq; busy = true;
    $('.probGo').disabled = true; $('.probGo').textContent = 'Claude is looking at your screen…';
    $('.probMsg').textContent = ''; $('.probCard').hidden = true;
    let j = null;
    try {
      const r = await fetch('/api/problem', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ mode, facts: ctx.facts, image: ctx.image || null, previous,
          checks: Object.entries(ctx.checks || {}).map(([key, c]) => ({ key, label: c.label, unit: c.unit })) }) });
      j = await r.json();
      if (!r.ok && !j.error) j.error = `server said ${r.status}`;
    } catch (e) { j = { error: 'Could not reach the server' }; }
    if (my !== seq) return; // cleared meanwhile (new throw, closed video)
    busy = false;
    $('.probGo').disabled = !ready;
    if (!j?.problem) { $('.probGo').textContent = '📝 Generate a problem'; $('.probMsg').textContent = j?.error || 'Something went wrong. Try again.'; return; }
    P = j.problem; previous.push(P.question); hintN = 0; tries = 0; checks = ctx.checks || {}; mine = null;
    $('.probGo').textContent = '📝 New problem';
    $('.probTitle').textContent = P.title;
    $('.probQ').textContent = P.question;
    $('.probGiven').innerHTML = (P.given || []).map((g) => `<li>${esc(g)}</li>`).join('');
    $('.probUnit').textContent = P.unit || '';
    $('.probForm input').value = ''; $('.probFb').textContent = ''; $('.probFb').className = 'probFb';
    $('.probHints').innerHTML = ''; $('.probSol').hidden = true;
    $('[data-a="hint"]').hidden = false; $('[data-a="sol"]').hidden = false; $('[data-a="hint"]').disabled = !(P.hints || []).length;
    $('.probCard').hidden = false;
    setQuiz(true);
    $('.probForm input').focus({ preventScroll: true });
  }
  function check(e) {
    e.preventDefault(); if (!P) return;
    const raw = $('.probForm input').value.trim().replace(',', '.').replace(/[^0-9.eE+\-]/g, '');
    const x = parseFloat(raw);
    const fb = $('.probFb');
    if (!Number.isFinite(x)) { fb.className = 'probFb'; fb.textContent = 'Type a number.'; return; }
    tries++;
    const tol = Math.max(Math.abs(P.answer) * (P.tolerance_pct || 3) / 100, 0.01);
    if (Math.abs(x - P.answer) <= tol) {
      fb.className = 'probFb ok';
      fb.textContent = `Correct: ${P.answer} ${P.unit}${tries === 1 ? ', first try!' : '.'}`;
      mine = x;
      showSolution(true);
      return;
    }
    fb.className = 'probFb bad';
    const sameMag = Math.abs(x) > 0 && Math.abs(Math.log10(Math.abs(x / P.answer))) < 0.15;
    const sign = Math.sign(x) !== Math.sign(P.answer) && Math.abs(Math.abs(x) - Math.abs(P.answer)) <= tol;
    fb.textContent = sign ? 'Right size, wrong sign. Which way is it going?'
      : sameMag ? 'Close, but not quite. Check your rounding and each step.'
      : 'Not yet. ' + (hintN < (P.hints || []).length ? 'Try a hint.' : 'Look at the hints again.');
    if (tries >= 2 && hintN === 0) addHint();
  }
  function addHint() {
    if (!P || hintN >= (P.hints || []).length) return;
    const d = document.createElement('div'); d.className = 'probHint';
    d.innerHTML = `<b>Hint ${hintN + 1}</b> ${esc(P.hints[hintN])}`;
    $('.probHints').append(d); hintN++;
    if (hintN >= P.hints.length) $('[data-a="hint"]').disabled = true;
  }
  $('.probGo').onclick = generate;
  $('.probForm').addEventListener('submit', check);
  $('[data-a="hint"]').onclick = addHint;
  $('[data-a="sol"]').onclick = () => P && showSolution(false);
  // keep app shortcuts (space, letters) from firing while typing an answer
  $('.probForm input').addEventListener('keydown', (e) => e.stopPropagation());
  return { el, setReady, clear, get busy() { return busy; } };
}
