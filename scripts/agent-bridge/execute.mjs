// Shared executor for queued bridge jobs and direct run-task invocations.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';

const tail = (value, length = 6000) => value.length > length ? value.slice(-length) : value;

export const safeJobId = value => /^[A-Za-z0-9][\w.-]{0,79}$/.test(value || '')
  && !/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(value);

export async function executeTask(root, job, tasks) {
  const base = path.join(root, '.agent-bridge');
  const logs = path.join(base, 'logs');
  fs.mkdirSync(logs, { recursive: true });
  const startedAt = new Date().toISOString();
  const logFile = path.join(logs, `${job.id}.log`);
  const result = { id: job.id, task: job.task, status: 'running', startedAt, log: path.relative(root, logFile) };

  try {
    const factory = Object.hasOwn(tasks, job.task) ? tasks[job.task] : undefined;
    if (!factory) throw new Error(`Task not allowlisted: ${job.task}. Allowed: ${Object.keys(tasks).join(', ')}`);
    const spec = factory(job);
    if (spec.internal) {
      const output = String(await spec.internal());
      fs.writeFileSync(logFile, output);
      return { ...result, status: 'passed', exitCode: 0, tail: output, finishedAt: new Date().toISOString() };
    }

    const output = fs.createWriteStream(logFile);
    let logWritable = true;
    output.on('error', () => { logWritable = false; });
    let text = '';
    let stdoutText = '';
    const exitCode = await new Promise(resolve => {
      let settled = false;
      let timedOut = false;
      const stdoutDecoder = new StringDecoder('utf8');
      const stderrDecoder = new StringDecoder('utf8');
      const finish = code => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const stdoutRemainder = stdoutDecoder.end();
        const stderrRemainder = stderrDecoder.end();
        stdoutText += stdoutRemainder;
        text = tail(text + stdoutRemainder + stderrRemainder, 200000);
        resolve(code);
      };
      const child = spawn(spec.cmd, spec.args, { cwd: root, env: process.env, windowsHide: true });
      const timeout = Math.max(1000, Math.min(Number(job.timeoutMs) || 20 * 60000, 60 * 60000));
      const timer = setTimeout(() => {
        timedOut = true;
        text += `\n[bridge] timeout after ${timeout}ms\n`;
        if (process.platform === 'win32' && child.pid) {
          const killer = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
          killer.on('error', () => { child.kill(); });
        } else {
          child.kill();
        }
      }, timeout);
      child.stdout.on('data', bytes => {
        if (logWritable) output.write(bytes);
        const decoded = stdoutDecoder.write(bytes);
        stdoutText += decoded;
        text = tail(text + decoded, 200000);
      });
      child.stderr.on('data', bytes => {
        if (logWritable) output.write(bytes);
        text = tail(text + stderrDecoder.write(bytes), 200000);
      });
      child.on('error', error => {
        text += `\n[bridge] ${error.message}\n`;
        finish(-1);
      });
      child.on('close', code => finish(timedOut ? -1 : (code ?? -1)));
      child.stdin.on('error', error => {
        text += `\n[bridge] stdin: ${error.message}\n`;
      });
      child.stdin.end(spec.stdin ?? '');
    });
    output.end();
    const finalText = exitCode === 0 && spec.answerFile && fs.existsSync(spec.answerFile)
      ? fs.readFileSync(spec.answerFile, 'utf8')
      : (exitCode === 0 && spec.captureStdout ? stdoutText : tail(text));
    return { ...result, status: exitCode === 0 ? 'passed' : 'failed', exitCode, tail: finalText, finishedAt: new Date().toISOString() };
  } catch (error) {
    fs.writeFileSync(logFile, String(error.stack || error));
    return { ...result, status: 'error', exitCode: -1, tail: String(error.message), finishedAt: new Date().toISOString() };
  }
}
