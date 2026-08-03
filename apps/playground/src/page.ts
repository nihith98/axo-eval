import { LOW_CONFIDENCE_GRADED } from '@axo/core';

/**
 * The playground page, inlined so the Hono app stays Workers-portable
 * (no fs reads in request handlers). Self-contained: no external assets.
 *
 * LOW_CONFIDENCE_GRADED is imported (not re-declared) and baked into the
 * inlined client script below at build time, so the client-side threshold
 * can never drift from the one used by the markdown/HTML/badge renderers.
 */
export const PAGE_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>axo-eval — Agent Answer Accuracy</title>
<style>
  :root {
    --bg:#0a0e14; --panel:#10151d; --panel2:#151b25; --line:#232b38;
    --text:#dfe7f1; --muted:#77839a; --accent:#2dd4bf; --accent-dim:#155e56;
    --ok:#3fb950; --warn:#d29922; --bad:#f85149;
    --mono:ui-monospace,'Cascadia Code',Consolas,'SF Mono',monospace;
  }
  * { box-sizing:border-box; margin:0; }
  body {
    background:var(--bg); color:var(--text);
    font:16px/1.6 -apple-system,'Segoe UI',Roboto,Helvetica,sans-serif;
    min-height:100vh;
    background-image:
      linear-gradient(var(--line) 1px, transparent 1px),
      linear-gradient(90deg, var(--line) 1px, transparent 1px);
    background-size:56px 56px;
    background-position:-1px -1px;
  }
  body::before {
    content:''; position:fixed; inset:0; pointer-events:none;
    background:radial-gradient(ellipse 70% 50% at 50% -10%, rgba(45,212,191,.09), transparent);
  }
  main { max-width:820px; margin:0 auto; padding:56px 20px 100px; position:relative; }
  .brand { font-family:var(--mono); font-size:13px; color:var(--accent); letter-spacing:.14em; }
  h1 { font-size:clamp(26px,5vw,38px); line-height:1.15; margin:10px 0 8px; font-weight:800; }
  h1 em { font-style:normal; color:var(--accent); }
  .tagline { color:var(--muted); max-width:60ch; margin-bottom:36px; }
  form { display:flex; gap:10px; flex-wrap:wrap; }
  input[type=url] {
    flex:1; min-width:260px; background:var(--panel); color:var(--text);
    border:1px solid var(--line); border-radius:8px; padding:13px 16px;
    font:15px var(--mono); outline:none; transition:border-color .15s;
  }
  input[type=url]:focus { border-color:var(--accent); }
  button {
    background:var(--accent); color:#04211d; font-weight:700; font-size:15px;
    border:0; border-radius:8px; padding:13px 26px; cursor:pointer;
    transition:transform .1s, filter .15s;
  }
  button:hover:not(:disabled) { filter:brightness(1.12); transform:translateY(-1px); }
  button:disabled { background:var(--accent-dim); color:#9fb4b0; cursor:wait; }
  label.mock {
    display:flex; align-items:center; gap:8px; width:100%;
    color:var(--muted); font-size:13px; font-family:var(--mono); margin-top:2px;
  }
  /* advanced settings */
  details.adv { margin-top:16px; border:1px solid var(--line); border-radius:10px;
                background:var(--panel); }
  details.adv summary { cursor:pointer; padding:11px 16px; font:13px var(--mono);
                        color:var(--muted); letter-spacing:.04em; }
  details.adv[open] summary { border-bottom:1px dashed var(--line); }
  .advgrid { display:grid; grid-template-columns:repeat(auto-fill,minmax(180px,1fr));
             gap:12px; padding:14px 16px 18px; }
  .advsec { grid-column:1/-1; font:11px var(--mono); color:var(--accent);
            text-transform:uppercase; letter-spacing:.1em; margin-top:4px; }
  .advgrid label { display:flex; flex-direction:column; gap:5px;
                   font:11px var(--mono); color:var(--muted);
                   text-transform:uppercase; letter-spacing:.05em; }
  .advgrid input { background:var(--bg); color:var(--text); border:1px solid var(--line);
                   border-radius:6px; padding:8px 10px; font:13px var(--mono);
                   outline:none; transition:border-color .15s; }
  .advgrid input:focus { border-color:var(--accent); }
  /* progress checklist */
  #progress { margin-top:38px; display:none; }
  .step { display:flex; align-items:baseline; gap:12px; font-family:var(--mono); font-size:14px;
          padding:7px 0; color:var(--muted); border-bottom:1px dashed var(--line); }
  .step .dot { width:9px; height:9px; border-radius:50%; background:var(--line); flex:none;
               position:relative; top:-1px; }
  .step.active { color:var(--text); }
  .step.active .dot { background:var(--accent); animation:pulse 1.1s infinite; }
  .step.done { color:var(--muted); }
  .step.done .dot { background:var(--ok); animation:none; }
  .step .detail { margin-left:auto; font-size:12px; color:var(--muted); max-width:46%;
                  overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  @keyframes pulse { 50% { box-shadow:0 0 0 5px rgba(45,212,191,.18); } }
  /* results */
  #result { margin-top:44px; display:none; animation:rise .5s ease both; }
  @keyframes rise { from { opacity:0; transform:translateY(14px); } }
  .scores { display:flex; gap:14px; flex-wrap:wrap; }
  .tile { flex:1; min-width:190px; background:var(--panel); border:1px solid var(--line);
          border-radius:12px; padding:20px 22px; }
  .tile .big { font:700 44px/1.05 var(--mono); }
  .tile .sub { color:var(--muted); font-size:13px; margin-top:8px; }
  .deltabox { display:flex; flex-direction:column; align-items:center; justify-content:center;
              min-width:120px; background:var(--panel); border:1px solid var(--accent);
              border-radius:12px; color:var(--accent); }
  .deltabox .big { font:700 26px var(--mono); }
  .deltabox .sub { font-size:11px; letter-spacing:.1em; color:var(--muted); }
  h2 { font-size:17px; color:var(--accent); margin:42px 0 14px; font-family:var(--mono);
       letter-spacing:.04em; }
  .card { background:var(--panel); border:1px solid var(--line); border-radius:10px;
          padding:16px 18px; margin-bottom:12px; }
  .card .q { font-weight:600; margin-bottom:10px; }
  .lbl { display:block; font:11px var(--mono); text-transform:uppercase; letter-spacing:.08em;
         color:var(--muted); margin:10px 0 4px; }
  .ans { background:var(--bg); border-left:3px solid var(--line); border-radius:4px;
         padding:9px 12px; font-size:14px; white-space:pre-wrap; }
  .ans.bad { border-left-color:var(--bad); }
  .ans.good { border-left-color:var(--ok); }
  .src a { color:var(--accent); font-size:12px; font-family:var(--mono); }
  .tag { font:600 11px/1 var(--mono); padding:3px 7px; border-radius:20px; }
  .tag.ok { background:rgba(63,185,80,.15); color:var(--ok); }
  .tag.warn { background:rgba(210,153,34,.15); color:var(--warn); }
  .tag.bad, .tag.err { background:rgba(248,81,73,.15); color:var(--bad); }
  .tag.hall { background:rgba(248,81,73,.3); color:#ffb3ae; }
  .tag.cat { background:rgba(45,212,191,.15); color:var(--accent); }
  .cat-table { width:100%; border-collapse:collapse; font-size:14px; margin-bottom:10px; }
  .cat-table th, .cat-table td { text-align:left; padding:8px 12px; border-bottom:1px solid var(--line); }
  .cat-table th { color:var(--muted); font-weight:600; font-size:12px; text-transform:uppercase; letter-spacing:.06em; }
  details.qa { background:var(--panel); border:1px solid var(--line); border-radius:10px;
               padding:12px 16px; margin-bottom:10px; }
  details.qa summary { cursor:pointer; font-weight:600; font-size:14px; }
  details.qa .num { color:var(--muted); font-family:var(--mono); margin-right:6px; }
  .actions { display:flex; gap:10px; margin-top:26px; flex-wrap:wrap; }
  .actions a, .actions button.secondary {
    background:var(--panel2); color:var(--text); border:1px solid var(--line);
    border-radius:8px; padding:10px 18px; font-size:14px; text-decoration:none; cursor:pointer;
    font-weight:600;
  }
  #error { display:none; margin-top:30px; border:1px solid var(--bad); background:rgba(248,81,73,.08);
           color:#ffb3ae; border-radius:8px; padding:14px 18px; font-family:var(--mono); font-size:14px; }
  #mockNote { display:none; margin-bottom:18px; border:1px solid var(--warn);
              background:rgba(210,153,34,.1); color:#e3b341; border-radius:8px;
              padding:12px 16px; font-size:14px; }
  #lowConfNote { display:none; margin-top:14px; border:1px solid var(--warn);
                 background:rgba(210,153,34,.1); color:#e3b341; border-radius:8px;
                 padding:12px 16px; font-size:14px; }
  footer { margin-top:70px; color:var(--muted); font-size:12px; font-family:var(--mono); }
  footer a { color:var(--accent); }
</style>
</head>
<body>
<main>
  <div class="brand">AXO-EVAL // AGENT ANSWER ACCURACY</div>
  <h1>What do AI models get <em>wrong</em> about your docs?</h1>
  <p class="tagline">Paste a docs URL. We derive real developer questions, ask a model cold vs. grounded in your <code>llms.txt</code>, grade every answer against your own docs, and show you the damage.</p>

  <form id="form">
    <input id="url" type="url" required placeholder="https://docs.yourproduct.dev" />
    <button id="go" type="submit">Run eval</button>
    <label class="mock"><input type="checkbox" id="mock" checked> mock mode (no API cost — demo the pipeline)</label>
  </form>

  <details class="adv">
    <summary>advanced settings — models, run size, chunking (blank = default)</summary>
    <div class="advgrid">
      <div class="advsec">models — ignored in mock mode</div>
      <label>target model<input id="cfgTarget" type="text" placeholder="env default"></label>
      <label>question model<input id="cfgQuestionModel" type="text" placeholder="env default"></label>
      <label>judge model<input id="cfgJudge" type="text" placeholder="env default"></label>
      <div class="advsec">run size</div>
      <label>questions (1–24)<input id="cfgQuestions" type="number" min="1" max="24" placeholder="12"></label>
      <label>pages crawled (1–50)<input id="cfgPages" type="number" min="1" max="50" placeholder="25"></label>
      <label>grounding chars (1k–200k)<input id="cfgGrounding" type="number" min="1000" max="200000" step="1000" placeholder="60000"></label>
      <div class="advsec">chunking</div>
      <label>chunk size (400–8000)<input id="cfgChunkSize" type="number" min="400" max="8000" step="100" placeholder="2400"></label>
      <label>max chunks (4–48)<input id="cfgMaxChunks" type="number" min="4" max="48" placeholder="24"></label>
      <label>chunks per page (1–8)<input id="cfgPerPage" type="number" min="1" max="8" placeholder="3"></label>
      <label>min quote chars (10–200)<input id="cfgMinQuote" type="number" min="10" max="200" placeholder="40"></label>
    </div>
  </details>

  <div id="progress">
    <div class="step" data-stage="fetch"><span class="dot"></span> fetch docs + llms.txt <span class="detail"></span></div>
    <div class="step" data-stage="questions"><span class="dot"></span> derive developer questions <span class="detail"></span></div>
    <div class="step" data-stage="answers"><span class="dot"></span> ask model — cold & grounded <span class="detail"></span></div>
    <div class="step" data-stage="judging"><span class="dot"></span> judge answers vs. source passages <span class="detail"></span></div>
    <div class="step" data-stage="scoring"><span class="dot"></span> score & build report <span class="detail"></span></div>
  </div>

  <div id="error"></div>

  <section id="result">
    <div id="mockNote"><strong>Demo run — mock models.</strong> Answers and verdicts are canned by the deterministic mock client; nothing was evaluated. Uncheck “mock mode” to run against a real model.</div>
    <div class="scores">
      <div class="tile"><div class="big" id="coldPct">–</div><div class="sub" id="coldSub">Cold — no context</div></div>
      <div class="deltabox"><div class="big" id="delta">–</div><div class="sub">GROUNDING Δ</div></div>
      <div class="tile"><div class="big" id="groundPct">–</div><div class="sub" id="groundSub">Grounded — llms.txt</div></div>
    </div>
    <div id="lowConfNote"></div>
    <div id="categoryBreakdown" style="display:none">
      <h2># accuracy by question category</h2>
      <table class="cat-table">
        <thead><tr><th>Category</th><th>Cold</th><th>Grounded</th><th>Graded</th></tr></thead>
        <tbody id="categoryRows"></tbody>
      </table>
    </div>
    <h2 id="qHead"># all questions</h2>
    <div id="questions"></div>
    <div class="actions">
      <button class="secondary" id="download">Download report.html</button>
      <button class="secondary" id="downloadJson">Download report.json</button>
    </div>
  </section>

  <footer>axo-eval · cold vs. grounded answer-accuracy eval · <a href="https://github.com">CLI &amp; GitHub Action</a></footer>
</main>
<script>
(function () {
  var form = document.getElementById('form');
  var running = false;
  var lastReport = null;
  // Baked in at build time from @axo/core's exported const — see the import
  // at the top of page.ts. Never hardcode this number here.
  var LOW_CONFIDENCE_GRADED = ${LOW_CONFIDENCE_GRADED};

  function pct(x) { var p = x * 100; return p >= 10 ? Math.round(p) + '%' : p.toFixed(1) + '%'; }
  function esc(s) { var d = document.createElement('div'); d.textContent = s; return d.innerHTML; }

  var CATEGORY_LABEL = {
    direct: 'Direct', 'semantic-stress': 'Semantic stress', ambiguous: 'Ambiguous', 'edge-case': 'Edge case'
  };
  var CATEGORY_ORDER = ['direct', 'semantic-stress', 'ambiguous', 'edge-case'];
  function categoryTag(c) {
    return c && c !== 'direct' ? ' <span class="tag cat">' + esc(CATEGORY_LABEL[c]) + '</span>' : '';
  }

  function verdictTag(a) {
    if (a.error) return '<span class="tag err">error</span>';
    var v = a.verdict || 'ungraded';
    var cls = v === 'correct' ? 'ok' : v === 'partial' ? 'warn' : 'bad';
    var hall = a.hallucinated ? ' <span class="tag hall">hallucination</span>' : '';
    return '<span class="tag ' + cls + '">' + v + '</span>' + hall;
  }
  function ansClass(a) {
    if (a.verdict === 'incorrect') return ' bad';
    if (a.verdict === 'correct') return ' good';
    return '';
  }

  function setStage(stage, message, current, total) {
    var steps = document.querySelectorAll('.step');
    var order = ['fetch', 'questions', 'answers', 'judging', 'scoring'];
    var idx = order.indexOf(stage);
    steps.forEach(function (el, i) {
      el.classList.toggle('done', i < idx);
      el.classList.toggle('active', i === idx);
      if (i === idx) {
        var d = message || '';
        if (current && total) d = '[' + current + '/' + total + '] ' + d;
        el.querySelector('.detail').textContent = d;
      }
    });
  }

  form.addEventListener('submit', async function (ev) {
    ev.preventDefault();
    if (running) return; // guard double-submits
    running = true;
    var btn = document.getElementById('go');
    btn.disabled = true; btn.textContent = 'Running…';
    document.getElementById('result').style.display = 'none';
    document.getElementById('error').style.display = 'none';
    document.getElementById('progress').style.display = 'block';
    setStage('fetch', 'starting');

    try {
      var cfgVal = function (id) {
        var v = document.getElementById(id).value.trim();
        return v || undefined;
      };
      var res = await fetch('/api/run', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          url: document.getElementById('url').value,
          mock: document.getElementById('mock').checked,
          config: {
            targetModel: cfgVal('cfgTarget'),
            questionModel: cfgVal('cfgQuestionModel'),
            judgeModel: cfgVal('cfgJudge'),
            maxQuestions: cfgVal('cfgQuestions'),
            maxPages: cfgVal('cfgPages'),
            maxGroundingChars: cfgVal('cfgGrounding'),
            chunkSize: cfgVal('cfgChunkSize'),
            maxChunks: cfgVal('cfgMaxChunks'),
            maxChunksPerPage: cfgVal('cfgPerPage'),
            minQuoteChars: cfgVal('cfgMinQuote'),
          },
        }),
      });
      if (!res.ok || !res.body) throw new Error(await res.text() || ('HTTP ' + res.status));

      var reader = res.body.getReader();
      var decoder = new TextDecoder();
      var buf = '';
      while (true) {
        var chunk = await reader.read();
        if (chunk.done) break;
        buf += decoder.decode(chunk.value, { stream: true });
        var events = buf.split('\\n\\n');
        buf = events.pop();
        for (var i = 0; i < events.length; i++) handleEvent(events[i]);
      }
    } catch (err) {
      showError(err.message || String(err));
    } finally {
      running = false;
      btn.disabled = false; btn.textContent = 'Run eval';
    }
  });

  function handleEvent(raw) {
    var type = (raw.match(/^event: (.+)$/m) || [])[1];
    var dataLine = (raw.match(/^data: (.+)$/m) || [])[1];
    if (!type || !dataLine) return;
    var data = JSON.parse(dataLine);
    if (type === 'progress') setStage(data.stage, data.message, data.current, data.total);
    else if (type === 'report') showReport(data);
    else if (type === 'error') showError(data.message);
  }

  function showError(message) {
    document.getElementById('progress').style.display = 'none';
    var el = document.getElementById('error');
    el.textContent = 'error: ' + message;
    el.style.display = 'block';
  }

  function showReport(report) {
    lastReport = report;
    setStage('scoring', 'done');
    document.querySelectorAll('.step').forEach(function (el) {
      el.classList.remove('active'); el.classList.add('done');
    });
    document.getElementById('mockNote').style.display =
      report.target.model.indexOf('mock:') === 0 ? 'block' : 'none';
    var s = report.scores;
    document.getElementById('coldPct').textContent = pct(s.cold.accuracy);
    document.getElementById('groundPct').textContent = pct(s.grounded.accuracy);
    document.getElementById('coldSub').textContent =
      'Cold — no context (' + s.cold.correct + '\\u2713 ' + s.cold.partial + '~ ' + s.cold.incorrect + '\\u2717)';
    document.getElementById('groundSub').textContent =
      'Grounded — ' + report.groundingSource + ' (' + s.grounded.correct + '\\u2713 ' + s.grounded.partial + '~ ' + s.grounded.incorrect + '\\u2717)';
    var d = Math.round(s.delta * 100);
    document.getElementById('delta').textContent = (d >= 0 ? '+' : '') + d + '%';

    // Client-side mirror of core's isLowConfidence: the weaker condition
    // governs, because a grounding delta is only as trustworthy as the
    // thinner of the two samples it subtracts.
    var lowConfNote = document.getElementById('lowConfNote');
    var minGraded = Math.min(s.cold.graded, s.grounded.graded);
    if (minGraded < LOW_CONFIDENCE_GRADED) {
      lowConfNote.innerHTML = '<strong>Low confidence:</strong> only ' + minGraded + ' of ' +
        report.config.maxQuestions + ' requested questions were graded. Treat the ' +
        (d >= 0 ? '+' : '') + d + '% delta as indicative, not measured.';
      lowConfNote.style.display = 'block';
    } else {
      lowConfNote.style.display = 'none';
    }

    // Read scores.*.byCategory as-is — no client-side reshaping (matches
    // report.html's category table; both read the same field).
    var catBox = document.getElementById('categoryBreakdown');
    var cats = CATEGORY_ORDER.filter(function (c) {
      return (s.cold.byCategory && s.cold.byCategory[c]) || (s.grounded.byCategory && s.grounded.byCategory[c]);
    });
    if (cats.length > 0) {
      document.getElementById('categoryRows').innerHTML = cats.map(function (c) {
        var cd = s.cold.byCategory && s.cold.byCategory[c];
        var gr = s.grounded.byCategory && s.grounded.byCategory[c];
        return '<tr><td>' + esc(CATEGORY_LABEL[c]) + '</td>' +
          '<td>' + (cd ? pct(cd.accuracy) : '\\u2014') + '</td>' +
          '<td>' + (gr ? pct(gr.accuracy) : '\\u2014') + '</td>' +
          '<td>' + (gr ? gr.graded : (cd ? cd.graded : 0)) + '</td></tr>';
      }).join('');
      catBox.style.display = 'block';
    } else {
      catBox.style.display = 'none';
    }

    var wrong = report.questions.filter(function (q) {
      return q.answers.cold.verdict === 'incorrect' || q.answers.grounded.verdict === 'incorrect';
    }).length;
    document.getElementById('qHead').textContent =
      '# all questions (' + report.questions.length + ' \\u00b7 ' + wrong + ' with an incorrect answer)';
    document.getElementById('questions').innerHTML = report.questions.map(function (q, i) {
      var open = q.answers.cold.verdict === 'incorrect' || q.answers.grounded.verdict === 'incorrect';
      return '<details class="qa"' + (open ? ' open' : '') + '>' +
        '<summary><span class="num">' + (i + 1) + '</span> ' + esc(q.question) + categoryTag(q.category) +
        ' \\u2014 cold: ' + verdictTag(q.answers.cold) + ' \\u00b7 grounded: ' + verdictTag(q.answers.grounded) + '</summary>' +
        '<span class="lbl">cold answer</span><div class="ans' + ansClass(q.answers.cold) + '">' +
          esc(q.answers.cold.text || q.answers.cold.error || '') + '</div>' +
        '<span class="lbl">grounded answer</span><div class="ans' + ansClass(q.answers.grounded) + '">' +
          esc(q.answers.grounded.text || q.answers.grounded.error || '') + '</div>' +
        '<span class="lbl">docs actually say</span><div class="ans good">' + esc(q.sourcePassage) +
        '<div class="src"><a href="' + esc(q.sourceUrl) + '" target="_blank" rel="noopener">' + esc(q.sourceUrl) + '</a></div></div>' +
        '</details>';
    }).join('') || '<p style="color:var(--muted)">No questions graded.</p>';

    document.getElementById('result').style.display = 'block';
  }

  function download(name, content, type) {
    var a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([content], { type: type }));
    a.download = name;
    a.click();
    URL.revokeObjectURL(a.href);
  }
  document.getElementById('downloadJson').addEventListener('click', function () {
    if (lastReport) download('report.json', JSON.stringify(lastReport, null, 2), 'application/json');
  });
  document.getElementById('download').addEventListener('click', async function () {
    if (!lastReport) return;
    var res = await fetch('/api/render-html', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(lastReport),
    });
    download('report.html', await res.text(), 'text/html');
  });
})();
</script>
</body>
</html>`;
