// -------------------------------------------------------------------------
// DebugMate AI — frontend logic
// Consumes SSE streams from the backend via fetch() + ReadableStream (since
// EventSource can't send POST bodies), and progressively renders the
// diagnosis into four sections by parsing markdown-style headers as text
// arrives.
// -------------------------------------------------------------------------

const els = {
  input: document.getElementById('input-text'),
  diagnoseBtn: document.getElementById('diagnose-btn'),
  btnLabel: document.querySelector('#diagnose-btn .btn-label'),
  btnSpinner: document.querySelector('#diagnose-btn .btn-spinner'),
  errorBanner: document.getElementById('error-banner'),
  outputEmpty: document.getElementById('output-empty'),
  outputSections: document.getElementById('output-sections'),
  bodyError: document.getElementById('body-error'),
  bodyCause: document.getElementById('body-cause'),
  bodyFix: document.getElementById('body-fix'),
  bodyConfidence: document.getElementById('body-confidence'),
  followupControls: document.getElementById('followup-controls'),
  btnFix: document.getElementById('btn-generate-fix'),
  btnExplain: document.getElementById('btn-explain-why'),
  followupOutput: document.getElementById('followup-output'),
  followupHead: document.getElementById('followup-head'),
  followupBody: document.getElementById('followup-body'),
};

let lastRawDiagnosis = '';   // full diagnosis text, sent back on follow-up calls
let lastOriginalInput = '';
let streamingNow = false;

// The four headers Claude is instructed (in prompts.py) to always use, in order.
const SECTION_MAP = [
  { header: '## Detected Error', el: els.bodyError },
  { header: '## Possible Cause', el: els.bodyCause },
  { header: '## Suggested Fix', el: els.bodyFix },
  { header: '## Confidence', el: els.bodyConfidence },
];

// -------------------------------------------------------------------------
// Minimal SSE-over-fetch parser
// -------------------------------------------------------------------------
async function streamSSE(url, body, { onDelta, onDone, onError }) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const text = await response.text().catch(() => '');
    onError(`Request failed (${response.status}). ${text}`);
    return;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    // SSE frames are separated by a blank line ("\n\n")
    let frameEnd;
    while ((frameEnd = buffer.indexOf('\n\n')) !== -1) {
      const frame = buffer.slice(0, frameEnd);
      buffer = buffer.slice(frameEnd + 2);
      handleFrame(frame, { onDelta, onDone, onError });
    }
  }
}

function handleFrame(frame, { onDelta, onDone, onError }) {
  let eventType = 'message';
  let dataLine = '';

  for (const line of frame.split('\n')) {
    if (line.startsWith('event:')) eventType = line.slice(6).trim();
    if (line.startsWith('data:')) dataLine = line.slice(5).trim();
  }

  if (!dataLine) return;
  let payload;
  try {
    payload = JSON.parse(dataLine);
  } catch {
    return;
  }

  if (eventType === 'delta') onDelta(payload.text || '');
  else if (eventType === 'done') onDone();
  else if (eventType === 'error') onError(payload.message || 'Unknown error');
}

// -------------------------------------------------------------------------
// Diagnosis flow
// -------------------------------------------------------------------------
function splitIntoSections(rawText) {
  // Finds each "## Header" and slices the text between headers.
  const result = {};
  for (let i = 0; i < SECTION_MAP.length; i++) {
    const { header } = SECTION_MAP[i];
    const start = rawText.indexOf(header);
    if (start === -1) continue;
    const contentStart = start + header.length;
    const nextHeader = SECTION_MAP[i + 1];
    const end = nextHeader ? rawText.indexOf(nextHeader.header, contentStart) : -1;
    const chunk = end === -1 ? rawText.slice(contentStart) : rawText.slice(contentStart, end);
    result[header] = chunk.trim();
  }
  return result;
}

function renderSections(rawText, { withCursor = false } = {}) {
  const sections = splitIntoSections(rawText);
  SECTION_MAP.forEach(({ header, el }) => {
    const content = sections[header] || '';
    el.textContent = content;
  });
  if (withCursor) {
    // Attach a blinking cursor to whichever section currently has the most
    // recent content (i.e. the one actively being streamed into).
    let target = els.bodyError;
    for (const { header, el } of SECTION_MAP) {
      if (sections[header]) target = el;
    }
    const cursor = document.createElement('span');
    cursor.className = 'cursor-blink';
    target.appendChild(cursor);
  }
}

function resetForNewDiagnosis() {
  els.errorBanner.hidden = true;
  els.outputEmpty.hidden = true;
  els.outputSections.hidden = false;
  els.followupControls.hidden = true;
  els.followupOutput.hidden = true;
  els.followupBody.textContent = '';
  SECTION_MAP.forEach(({ el }) => (el.textContent = ''));
}

function setDiagnosing(isRunning) {
  streamingNow = isRunning;
  els.diagnoseBtn.disabled = isRunning;
  els.btnSpinner.hidden = !isRunning;
  els.btnLabel.textContent = isRunning ? 'Diagnosing…' : 'Diagnose';
}

async function runDiagnosis() {
  const text = els.input.value.trim();
  if (!text || streamingNow) return;

  lastOriginalInput = text;
  lastRawDiagnosis = '';
  resetForNewDiagnosis();
  setDiagnosing(true);

  try {
    await streamSSE(
      '/api/diagnose',
      { input: text },
      {
        onDelta: (chunk) => {
          lastRawDiagnosis += chunk;
          renderSections(lastRawDiagnosis, { withCursor: true });
        },
        onDone: () => {
          renderSections(lastRawDiagnosis, { withCursor: false });
          setDiagnosing(false);
          els.followupControls.hidden = false;
        },
        onError: (msg) => showError(msg),
      }
    );
  } catch (err) {
    showError(err.message || 'Network error while contacting the backend.');
  }
}

function showError(msg) {
  setDiagnosing(false);
  els.errorBanner.textContent = `⚠ ${msg}`;
  els.errorBanner.hidden = false;
}

// -------------------------------------------------------------------------
// Follow-up flow (Generate Fixed Code / Explain Why)
// -------------------------------------------------------------------------
function renderFollowupText(rawText, { withCursor = false } = {}) {
  // Turns fenced ```code``` blocks into <pre> for readability; everything
  // else stays as plain wrapped text. Re-parses on every delta, which is
  // cheap at this text size and keeps the render always in sync.
  const parts = rawText.split(/```(\w*)\n?/);
  els.followupBody.innerHTML = '';

  for (let i = 0; i < parts.length; i++) {
    if (i % 3 === 0) {
      if (parts[i]) {
        const span = document.createElement('span');
        span.textContent = parts[i];
        els.followupBody.appendChild(span);
      }
    } else if (i % 3 === 2) {
      const pre = document.createElement('pre');
      const code = document.createElement('code');
      code.textContent = parts[i];
      pre.appendChild(code);
      els.followupBody.appendChild(pre);
    }
    // i % 3 === 1 is the captured language tag — not rendered directly
  }

  if (withCursor) {
    const cursor = document.createElement('span');
    cursor.className = 'cursor-blink';
    els.followupBody.appendChild(cursor);
  }
}

async function runFollowup(action) {
  if (!lastRawDiagnosis || streamingNow) return;

  streamingNow = true;
  els.btnFix.disabled = true;
  els.btnExplain.disabled = true;
  els.followupOutput.hidden = false;
  els.followupBody.textContent = '';
  els.followupHead.innerHTML =
    action === 'fix'
      ? '<span class="dot dot-fix"></span>Fixed Code'
      : '<span class="dot dot-confidence"></span>Explanation';

  let raw = '';
  try {
    await streamSSE(
      '/api/followup',
      { original_input: lastOriginalInput, diagnosis: lastRawDiagnosis, action },
      {
        onDelta: (chunk) => {
          raw += chunk;
          renderFollowupText(raw, { withCursor: true });
        },
        onDone: () => {
          renderFollowupText(raw, { withCursor: false });
          streamingNow = false;
          els.btnFix.disabled = false;
          els.btnExplain.disabled = false;
        },
        onError: (msg) => {
          streamingNow = false;
          els.btnFix.disabled = false;
          els.btnExplain.disabled = false;
          showError(msg);
        },
      }
    );
  } catch (err) {
    streamingNow = false;
    els.btnFix.disabled = false;
    els.btnExplain.disabled = false;
    showError(err.message || 'Network error while contacting the backend.');
  }
}

// -------------------------------------------------------------------------
// Wire up events
// -------------------------------------------------------------------------
els.diagnoseBtn.addEventListener('click', runDiagnosis);
els.input.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') runDiagnosis();
});
els.btnFix.addEventListener('click', () => runFollowup('fix'));
els.btnExplain.addEventListener('click', () => runFollowup('explain'));