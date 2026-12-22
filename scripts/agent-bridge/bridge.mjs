// Local agent bridge: lets another agent (e.g. Claude via a shared folder) run a fixed
// allowlist of project tasks on this Windows host without driving any GUI.
// Jobs:    .agent-bridge/jobs/<id>.json    {"id","task","prompt?","conversationId?","timeoutMs?"}
// Results: .agent-bridge/results/<id>.json {"id","task","status","exitCode","startedAt","finishedAt","log","tail"}
// Security: tasks are an allowlist (tasks.mjs); nothing from a job reaches a shell command line.
// Bound to this repository only. Start on Windows with: npm run bridge
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { executeTask, safeJobId } from './execute.mjs';

const defaultRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const rootIndex = process.argv.indexOf('--root');
const root = rootIndex >= 0 ? path.resolve(process.argv[rootIndex + 1] || '') : defaultRoot;
if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) throw new Error(`project root not found: ${root}`);
const base = path.join(root, '.agent-bridge');
const dirs = Object.fromEntries(['jobs', 'running', 'results', 'logs'].map(d => [d, path.join(base, d)]));
for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });

// Task allowlist lives in tasks.mjs and is re-imported per job, so adding a task never needs a restart.
const loadTasks = async () => (await import(`./tasks.mjs?v=${Date.now()}`)).createTasks(root);
const write = (file, data) => { const tmp = `${file}.tmp`; fs.writeFileSync(tmp, JSON.stringify(data, null, 2)); fs.renameSync(tmp, file); };
let busy = false;

async function poll() {
  write(path.join(base, 'heartbeat.json'), { pid: process.pid, node: process.version, at: new Date().toISOString(), busy });
  if (busy) return;
  const next = fs.readdirSync(dirs.jobs).filter(f => f.endsWith('.json')).sort()[0];
  if (!next) return;
  busy = true;
  const claimed = path.join(dirs.running, next);
  try {
    fs.renameSync(path.join(dirs.jobs, next), claimed);
    let job;
    try { job = JSON.parse(fs.readFileSync(claimed, 'utf8')); } catch { job = {}; }
    // Safe file stem: no separators, and never a Windows reserved device name (CON, NUL, COM1, ...).
    job.id = safeJobId(job.id) ? job.id : `job-${Date.now()}`;
    console.log(`[bridge] ${new Date().toLocaleTimeString()} start ${job.id} (${job.task})`);
    const running = { id: job.id, task: job.task, status: 'running', startedAt: new Date().toISOString(),
      log: path.relative(root, path.join(dirs.logs, `${job.id}.log`)) };
    write(path.join(dirs.results, `${job.id}.json`), running);
    const res = await executeTask(root, job, await loadTasks());
    write(path.join(dirs.results, `${job.id}.json`), res);
    console.log(`[bridge] ${job.id} -> ${res.status} (${res.exitCode})`);
  } finally { fs.rmSync(claimed, { force: true }); busy = false; }
}
console.log(`[bridge] watching ${dirs.jobs} (node ${process.version}). Ctrl+C to stop.`);
setInterval(() => poll().catch(e => console.error('[bridge]', e)), 1000);
