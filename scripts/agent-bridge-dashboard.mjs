import http from 'node:http';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.argv[2] ?? process.env.AGENT_BRIDGE_DASHBOARD_PORT ?? 4317);
const host = '127.0.0.1';
const statePath = path.join(root, 'docs/automation/CURRENT.json');
const logPath = path.join(root, '.tmp/agent-bridge/bridge.log');

function git(args) {
  const result = spawnSync('git', ['-C', root, ...args], {
    encoding: 'utf8',
    windowsHide: true,
  });
  return {
    ok: result.status === 0,
    text: (result.stdout ?? '').trim(),
    error: (result.stderr ?? '').trim(),
  };
}

async function readState() {
  return JSON.parse(await readFile(statePath, 'utf8'));
}

async function readLogTail(limit = 36) {
  try {
    const text = await readFile(logPath, 'utf8');
    return text.split(/\r?\n/).filter(Boolean).slice(-limit);
  } catch {
    return [];
  }
}

function statusWarnings(state, taskCommits, ageMinutes) {
  const warnings = [];

  if (state.status === 'trae_working' && taskCommits.length === 0) {
    warnings.push(
      ageMinutes === null
        ? 'Trae 工作状态中尚未发现包含当前 taskId 的提交，且更新时间无法解析。'
        : `Trae 已等待 ${ageMinutes} 分钟，仍未发现包含当前 taskId 的提交；请确认任务已在 Trae 中发送。`,
    );
  }
  if (state.status === 'codex_reviewing' && ageMinutes !== null) {
    warnings.push(`Codex 复审已运行约 ${ageMinutes} 分钟。`);
  }
  if (state.status === 'passed' && !state.nextTask) {
    warnings.push('当前任务已通过，但没有 nextTask；等待人工发卡。');
  }
  if (state.status === 'blocked') {
    warnings.push('自动化已阻塞，需要人工处理。');
  }
  return warnings;
}

async function snapshot() {
  const state = await readState();
  const status = git(['status', '--short', '--branch']);
  const head = git(['rev-parse', '--short', 'HEAD']).text;
  const taskCommitText = state.baseCommit
    ? git([
        'log',
        `${state.baseCommit}..HEAD`,
        '--fixed-strings',
        `--grep=${state.taskId}`,
        '--format=%H',
      ]).text
    : '';
  const taskCommits = taskCommitText ? taskCommitText.split(/\r?\n/).filter(Boolean) : [];
  const updated = Date.parse(state.updatedAt ?? '');
  const ageMinutes = Number.isFinite(updated) ? Math.floor((Date.now() - updated) / 60_000) : null;
  const logTail = await readLogTail();

  return {
    generatedAt: new Date().toISOString(),
    state,
    head,
    git: {
      status: status.text.split(/\r?\n/).filter(Boolean),
      taskCommits,
      cleanExceptTmp:
        status.text
          .split(/\r?\n/)
          .filter(Boolean)
          .filter((line) => !line.startsWith('##'))
          .filter((line) => line !== ' M docs/automation/CURRENT.json')
          .filter((line) => line !== '?? .tmp/').length === 0,
    },
    warnings: statusWarnings(state, taskCommits, ageMinutes),
    logTail,
  };
}

function html() {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Agent Bridge 看板</title>
  <style>
    :root{color-scheme:light dark;--bg:#0b1020;--panel:#151c31;--muted:#91a0bd;--line:#2b3858;--ok:#38d39f;--warn:#ffb020;--bad:#ff6577;--accent:#6da8ff}
    *{box-sizing:border-box}body{margin:0;background:radial-gradient(circle at 15% 0,#182a4d,var(--bg) 45%);color:#edf3ff;font:14px/1.55 ui-sans-serif,system-ui,"Microsoft YaHei",sans-serif}
    main{max-width:1180px;margin:auto;padding:28px}.top{display:flex;justify-content:space-between;gap:20px;align-items:flex-start}
    h1{margin:0;font-size:24px}.sub{color:var(--muted);margin-top:4px}.pill{display:inline-flex;align-items:center;gap:8px;border-radius:999px;padding:6px 12px;background:#1c2945;border:1px solid var(--line);font-weight:650}
    .dot{width:9px;height:9px;border-radius:50%;background:var(--accent)}.grid{display:grid;grid-template-columns:1.1fr .9fr;gap:18px;margin-top:20px}.panel{background:color-mix(in srgb,var(--panel) 93%,transparent);border:1px solid var(--line);border-radius:16px;padding:18px;box-shadow:0 18px 50px #0004}
    .task{font-size:20px;font-weight:750}.meta{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;margin-top:14px}.kv{background:#0f172b;border:1px solid #24314f;border-radius:10px;padding:10px}.k{color:var(--muted);font-size:12px}.v{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;overflow-wrap:anywhere}
    .timeline{display:grid;grid-template-columns:repeat(5,1fr);gap:8px;margin:20px 0 8px}.step{text-align:center;color:var(--muted);font-size:12px}.step .bar{height:7px;border-radius:9px;background:#25324f;margin-bottom:7px}.step.done .bar{background:var(--ok)}.step.current .bar{background:var(--accent);box-shadow:0 0 14px #6da8ff88}.step.current{color:#fff;font-weight:700}
    .warn{border-left:3px solid var(--warn);background:#3a2a0e;padding:10px 12px;border-radius:8px;margin:10px 0;color:#ffe5a4}.ok{border-left-color:var(--ok);background:#123128;color:#b7f6df}
    pre{margin:0;white-space:pre-wrap;overflow-wrap:anywhere;font:12px/1.55 ui-monospace,SFMono-Regular,Consolas,monospace;color:#b8c7e4}.log{max-height:420px;overflow:auto}.muted{color:var(--muted)}.footer{margin-top:12px;color:var(--muted);font-size:12px}
    @media(max-width:800px){.grid{grid-template-columns:1fr}.meta{grid-template-columns:1fr}.timeline{grid-template-columns:1fr}.step{display:grid;grid-template-columns:80px 1fr;text-align:left}.step .bar{margin:6px 0}}
  </style>
</head>
<body>
<main>
  <div class="top">
    <div><h1>Agent Bridge 看板</h1><div class="sub">Codex 复审 / Trae 执行 / 自动推进</div></div>
    <div class="pill"><span class="dot" id="dot"></span><span id="status">读取中…</span></div>
  </div>
  <section class="grid">
    <div class="panel">
      <div class="task" id="task">—</div>
      <div class="muted" id="card">—</div>
      <div class="timeline" id="timeline"></div>
      <div id="warnings"></div>
      <div class="meta" id="meta"></div>
    </div>
    <div class="panel">
      <strong>仓库状态</strong>
      <div class="meta" id="gitMeta"></div>
      <div class="footer">每 3 秒自动刷新；看板只读，不修改状态。</div>
    </div>
  </section>
  <section class="panel" style="margin-top:18px">
    <strong>最近事件</strong>
    <pre class="log" id="log"></pre>
  </section>
  <div class="footer" id="generated"></div>
</main>
<script>
const labels={ready_for_trae:'等待 Trae',trae_working:'Trae 执行中',ready_for_review:'等待 Codex',codex_reviewing:'Codex 复审中',changes_requested:'需要修复',passed:'已通过',blocked:'已阻塞'};
const order=['ready_for_trae','trae_working','ready_for_review','codex_reviewing','passed'];
const esc=s=>String(s??'—').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function kv(k,v){return '<div class="kv"><div class="k">'+esc(k)+'</div><div class="v">'+esc(v)+'</div></div>'}
async function refresh(){
  try{
    const r=await fetch('/api/status',{cache:'no-store'}); if(!r.ok) throw new Error('HTTP '+r.status);
    const d=await r.json(), s=d.state;
    document.getElementById('status').textContent=labels[s.status]||s.status;
    document.getElementById('task').textContent=s.taskId||'—';
    document.getElementById('card').textContent=s.card||'—';
    const idx=order.indexOf(s.status);
    document.getElementById('timeline').innerHTML=order.map((x,i)=>'<div class="step '+(i<idx?'done':i===idx?'current':'')+'"><div class="bar"></div>'+esc(labels[x])+'</div>').join('');
    document.getElementById('warnings').innerHTML=(d.warnings.length?d.warnings.map(x=>'<div class="warn">'+esc(x)+'</div>').join(''):'<div class="warn ok">状态正常</div>');
    document.getElementById('meta').innerHTML=[['Attempt',s.attempt],['Baseline',s.baseCommit],['Trae commit',s.traeCommit],['Review commit',s.reviewCommit],['Next task',s.nextTask],['Updated',s.updatedAt]].map(([k,v])=>kv(k,v)).join('');
    document.getElementById('gitMeta').innerHTML=[['HEAD',d.head],['任务提交',d.git.taskCommits.length?d.git.taskCommits.join(', '):'未发现'],['工作区',d.git.cleanExceptTmp?'干净（忽略 .tmp / CURRENT）':'有其它改动']].map(([k,v])=>kv(k,v)).join('')+'<div class="kv"><div class="k">git status</div><div class="v">'+d.git.status.map(esc).join('<br>')+'</div></div>';
    document.getElementById('log').textContent=d.logTail.join('\\n')||'暂无日志';
    document.getElementById('generated').textContent='生成于 '+new Date(d.generatedAt).toLocaleString();
    dot.style.background=s.status==='blocked'||s.status==='changes_requested'?'var(--bad)':s.status==='passed'?'var(--ok)':'var(--accent)';
  }catch(e){
    document.getElementById('status').textContent='看板连接失败';
    document.getElementById('warnings').innerHTML='<div class="warn">'+esc(e.message)+'</div>';
  }
}
refresh(); setInterval(refresh,3000);
</script>
</body>
</html>`;
}

const server = http.createServer(async (request, response) => {
  try {
    if (request.url === '/healthz') {
      response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      response.end(JSON.stringify({ ok: true }));
      return;
    }
    if (request.url === '/api/status') {
      response.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      });
      response.end(JSON.stringify(await snapshot()));
      return;
    }
    if (request.url === '/' || request.url?.startsWith('/?')) {
      response.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
      });
      response.end(html());
      return;
    }
    response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    response.end('Not found');
  } catch (error) {
    response.writeHead(500, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    });
    response.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
  }
});

server.listen(port, host, () => {
  console.log(`Agent Bridge dashboard: http://${host}:${port}`);
});
