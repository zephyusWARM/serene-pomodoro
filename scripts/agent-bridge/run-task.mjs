// Direct client: execute one allowlisted task in this process, without the job queue.
// Usage: node scripts/agent-bridge/run-task.mjs <task> [--root dir] [--prompt-file f] [--conversation id] [--model m] [--timeout ms] [--id id]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTasks } from './tasks.mjs';
import { executeTask, safeJobId } from './execute.mjs';

const defaultRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const [task, ...rest] = process.argv.slice(2);
if (!task) {
  console.error('usage: run-task.mjs <task> [--root dir] [--prompt-file f] [--conversation id] [--model m] [--timeout ms] [--id id]');
  process.exit(2);
}
const option = name => {
  const index = rest.indexOf(name);
  return index >= 0 ? rest[index + 1] : undefined;
};
const root = option('--root') ? path.resolve(option('--root')) : defaultRoot;
if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
  console.error(`project root not found: ${root}`);
  process.exit(2);
}
const generatedId = `${new Date().toISOString().replace(/[:.]/g, '-')}-${task.replace(/[^\w-]/g, '_')}`.slice(0, 80);
const requestedId = option('--id');
if (requestedId && !safeJobId(requestedId)) {
  console.error('invalid job id: use 1-80 letters, digits, underscores, dots or hyphens; Windows device names are forbidden');
  process.exit(2);
}
const job = { id: requestedId || generatedId, task };
if (option('--prompt-file')) job.prompt = fs.readFileSync(path.resolve(option('--prompt-file')), 'utf8');
if (option('--conversation')) job.conversationId = option('--conversation');
if (option('--model')) job.model = option('--model');
if (option('--timeout')) job.timeoutMs = Math.max(1000, Number(option('--timeout')) || 0);

let result = await executeTask(root, job, createTasks(root));
if (task === 'antigravity:ask' && result.status === 'passed') {
  const delivery = JSON.parse(result.tail);
  const answerPath = path.join(root, delivery.answerFile);
  const deadline = Date.now() + (job.timeoutMs || 20 * 60000);
  let lastSize = -1;
  let stableSince = 0;
  while (Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 3000));
    if (!fs.existsSync(answerPath)) continue;
    const size = fs.statSync(answerPath).size;
    if (size > 0 && size === lastSize) {
      if (Date.now() - stableSince > 6000) {
        result = { ...result, tail: fs.readFileSync(answerPath, 'utf8'), finishedAt: new Date().toISOString() };
        break;
      }
    } else {
      lastSize = size;
      stableSince = Date.now();
    }
  }
  if (result.tail === JSON.stringify(delivery)) {
    result = { ...result, status: 'error', exitCode: -1,
      tail: `no answer yet; it will appear at ${delivery.answerFile}`, finishedAt: new Date().toISOString() };
  }
}
console.log(JSON.stringify(result, null, 2));
process.exit(result.status === 'passed' ? 0 : 1);
