// Allowlisted bridge tasks, re-imported for every job (edit without restarting the bridge).
// Nothing from a job is interpolated into a shell: executables are spawned directly with argv arrays.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HOME = os.homedir();
const IDE_DATA = path.join(HOME, '.gemini/antigravity-ide');

export function createTasks(root) {
  const node = process.execPath;
  const run = task => ({ cmd: node, args: [path.join(root, 'scripts/run.mjs'), task] });
  const which = name => {
    const r = spawnSync('where.exe', [name], { encoding: 'utf8' });
    return r.status === 0 ? r.stdout.split(/\r?\n/).filter(Boolean) : [];
  };
  const claudeExe = () => {
    const installed = path.join(HOME, 'AppData/Local/Microsoft/WinGet/Packages',
      'Anthropic.ClaudeCode_Microsoft.Winget.Source_8wekyb3d8bbwe/claude.exe');
    const exe = which('claude.exe')[0] || which('claude')[0] || (fs.existsSync(installed) ? installed : undefined);
    if (!exe || !exe.toLowerCase().endsWith('.exe')) {
      throw new Error('claude.exe not found; install Claude Code with winget and ensure it is on PATH');
    }
    return exe;
  };
  const codexExe = () => {
    const exe = which('codex.exe')[0] || which('codex')[0];
    if (!exe || !exe.toLowerCase().endsWith('.exe')) {
      throw new Error('codex.exe not found; install the Codex CLI and ensure codex is on PATH');
    }
    return exe;
  };

  // Antigravity IDE agent API: the IDE ships `language_server agentapi`, which talks to the running
  // IDE language server. Its loopback session token is read from that process at call time and only
  // passed through the child environment (never written to results or logs).
  function agentApiExe() {
    for (const dir of [path.join(IDE_DATA, 'bin'), path.join(HOME, '.gemini/antigravity/bin')]) {
      const bat = path.join(dir, 'agentapi.bat');
      if (!fs.existsSync(bat)) continue;
      const m = fs.readFileSync(bat, 'utf8').match(/"([^"]+language_server[^"]*\.exe)"\s+agentapi/i);
      if (m && fs.existsSync(m[1])) return m[1];
    }
    throw new Error('agentapi client not found (is Antigravity IDE installed?)');
  }
  function lsSession() {
    const ps = spawnSync('powershell.exe', ['-NoProfile', '-Command',
      "$p = Get-CimInstance Win32_Process | Where-Object { $_.Name -like 'language_server*' -and $_.CommandLine -match 'subclient_type ide' } | Select-Object -First 1; " +
      "if ($p) { @{ cmd = $p.CommandLine; ports = @(Get-NetTCPConnection -State Listen -OwningProcess $p.ProcessId | Where-Object LocalAddress -eq '127.0.0.1' | ForEach-Object LocalPort | Sort-Object -Unique) } | ConvertTo-Json -Compress }"],
      { encoding: 'utf8', timeout: 60000, windowsHide: true });
    if (!ps.stdout.trim()) throw new Error('Antigravity IDE language server is not running (open Antigravity IDE)');
    let info;
    try { info = JSON.parse(ps.stdout); } catch { throw new Error('could not parse Antigravity language server session details'); }
    const token = (info.cmd.match(/--csrf_token\s+(\S+)/) || [])[1];
    if (!token) throw new Error('could not read the language server session token');
    return { token, ports: [].concat(info.ports || []).map(String) };
  }
  const redactAgentOutput = (value, token) => String(value || '')
    .replaceAll(token, '[REDACTED]')
    .replace(/--csrf_token\s+\S+/gi, '--csrf_token [REDACTED]')
    .replace(/ANTIGRAVITY_CSRF_TOKEN=\S+/gi, 'ANTIGRAVITY_CSRF_TOKEN=[REDACTED]');
  function agentApi(args) {
    const { token, ports } = lsSession();
    const exe = agentApiExe();
    const call = (port, callArgs) => spawnSync(exe, ['agentapi', ...callArgs], { encoding: 'utf8', timeout: 120000,
      windowsHide: true, env: { ...process.env, ANTIGRAVITY_LS_ADDRESS: `127.0.0.1:${port}`, ANTIGRAVITY_CSRF_TOKEN: token } });
    let last;
    for (const port of ports) {
      // Probe with a read-only call before a send, so a misleading transport error cannot duplicate a message.
      const probeArgs = args[0] === 'send-message' ? ['get-conversation-metadata', args[1]] : args;
      last = call(port, probeArgs);
      if (last.status === 0) {
        const result = args[0] === 'send-message' ? call(port, args) : last;
        result.stdout = redactAgentOutput(result.stdout, token);
        result.stderr = redactAgentOutput(result.stderr, token);
        return result;
      }
    }
    const result = last || { status: -1, stdout: '', stderr: 'no language server ports' };
    result.stdout = redactAgentOutput(result.stdout, token);
    result.stderr = redactAgentOutput(result.stderr, token);
    return result;
  }
  function latestConversation() {
    const brain = path.join(IDE_DATA, 'brain');
    const dirs = fs.readdirSync(brain).filter(d => /^[0-9a-f-]{36}$/i.test(d))
      .map(d => ({ d, t: fs.statSync(path.join(brain, d)).birthtimeMs })).sort((x, y) => y.t - x.t);
    if (!dirs.length) throw new Error('no Antigravity conversations found');
    return dirs[0].d;
  }

  return {
    quality: () => run('quality'),
    lint: () => run('lint'),
    unit: () => run('unit'),
    build: () => run('build'),
    electron: () => run('electron'),
    'skills:check': () => run('skills'),
    'skills:sync': () => ({ cmd: node, args: [path.join(root, 'scripts/skills-bootstrap.mjs')] }),
    probe: () => ({ internal: () => JSON.stringify({ bridgeNode: process.version, platform: process.platform, root,
      found: Object.fromEntries(['git', 'node', 'python', 'claude', 'codex', 'gemini'].map(n => [n, which(n)])) }, null, 2) }),

    // Prompt the Antigravity agent (model = the one selected in its panel) in an existing conversation.
    // `new-conversation` needs an Agent Manager project id, so the target is an existing conversation:
    // job.conversationId, or the most recently created one. The task returns once delivered; the agent
    // is instructed to write its reply to .agent-bridge/antigravity/<job id>.md, which submit.mjs awaits.
    'antigravity:ask': job => ({ internal: async () => {
      if (typeof job.prompt !== 'string' || !job.prompt.trim()) throw new Error('antigravity:ask needs a non-empty "prompt"');
      const conv = job.conversationId || latestConversation();
      if (!/^[0-9a-f-]{36}$/i.test(conv)) throw new Error('invalid conversation id');
      const outRel = `.agent-bridge/antigravity/${job.id}.md`;
      const outAbs = path.join(root, outRel);
      fs.mkdirSync(path.dirname(outAbs), { recursive: true });
      fs.rmSync(outAbs, { force: true });
      const full = `${job.prompt.trim()}\n\n---\nBRIDGE PROTOCOL (required): When finished, write your COMPLETE final answer as Markdown to \`${outRel}\` in this workspace, in one write, as your last action. Do not modify any other file unless the request above explicitly asks you to.`;
      if (full.length > 24000) throw new Error('antigravity:ask prompt is too long for the Windows agentapi command line (max 24000 characters)');
      const r = agentApi(['send-message', conv, full]);
      if (r.status !== 0) throw new Error(`send-message failed (exit ${r.status}): ${r.stdout}${r.stderr}`);
      // Return immediately so the bridge stays free; the client waits for the answer file.
      return JSON.stringify({ delivered: true, conversation: conv, answerFile: outRel });
    } }),
    // Live discovery check: ask headless Claude Code (fixed prompt, one turn, no tools) which skills it sees.
    'claude:skills': () => {
      return { cmd: claudeExe(), args: ['-p', 'List the names of every skill available to you in this session, one per line, nothing else. Do not use any tools.', '--max-turns', '1', '--disallowedTools', 'Bash,Edit,Write,Read,Glob,Grep,WebFetch,WebSearch'] };
    },
    // Read-only Claude Code review/answer. The untrusted prompt is stdin, never argv or a shell command.
    'claude:ask': job => {
      if (typeof job.prompt !== 'string' || !job.prompt.trim()) throw new Error('claude:ask needs a non-empty "prompt"');
      const models = { sonnet: 'claude-sonnet-5', 'claude-sonnet-5': 'claude-sonnet-5',
        opus: 'claude-opus-5', 'claude-opus-5': 'claude-opus-5' };
      const model = models[job.model || 'sonnet'];
      if (!model) throw new Error('claude:ask model must be sonnet, opus, claude-sonnet-5, or claude-opus-5');
      return { cmd: claudeExe(), args: ['-p', '--model', model, '--effort', 'high',
        '--no-session-persistence', '--permission-mode', 'plan',
        '--strict-mcp-config', '--tools', 'Read,Glob,Grep', '--max-turns', '12',
        '--disallowedTools', 'Bash,Edit,Write,NotebookEdit,Task,WebFetch,WebSearch'],
        stdin: job.prompt.trim(), captureStdout: true };
    },
    // Codex is constrained to this repository's workspace-write sandbox. Prompt travels only on stdin.
    'codex:ask': job => {
      if (typeof job.prompt !== 'string' || !job.prompt.trim()) throw new Error('codex:ask needs a non-empty "prompt"');
      const answerFile = path.join(root, '.agent-bridge/codex', `${job.id}.md`);
      fs.mkdirSync(path.dirname(answerFile), { recursive: true });
      fs.rmSync(answerFile, { force: true });
      return { cmd: codexExe(), args: ['exec', '--model', 'gpt-5.6-sol', '-c', 'model_reasoning_effort="medium"',
        '--sandbox', 'workspace-write', '--ephemeral', '--skip-git-repo-check', '--color', 'never',
        '--output-last-message', answerFile, '-'], stdin: job.prompt.trim(), answerFile };
    },
    // Release helpers (explicitly requested by the user; fixed argv, no shell).
    // Build the renderer, then the NSIS/portable installers (run.mjs selects a supported Node).
    'package:win': () => run('dist:win'),
    'git:status': () => ({ cmd: 'git', args: ['status', '--short', '--branch'] }),
    // Commit everything not ignored, message read from .agent-bridge/commit-message.txt (-F).
    'git:commit': () => ({ internal: () => {
      const msg = path.join(root, '.agent-bridge/commit-message.txt');
      if (!fs.existsSync(msg)) throw new Error('missing .agent-bridge/commit-message.txt');
      const add = spawnSync('git', ['add', '-A'], { cwd: root, encoding: 'utf8' });
      if (add.status !== 0) throw new Error(add.stderr);
      const c = spawnSync('git', ['commit', '-F', msg], { cwd: root, encoding: 'utf8' });
      if (c.status !== 0) throw new Error(`${c.stdout}${c.stderr}`);
      return c.stdout;
    } }),
    // Like git:commit, but stages ONLY the repo-relative paths listed (one per line) in
    // .agent-bridge/commit-paths.txt, so unrelated working-tree changes are never swept in.
    // Refuses to run if the index already has staged changes (they would be mixed into the commit).
    'git:commit-paths': () => ({ internal: () => {
      const list = path.join(root, '.agent-bridge/commit-paths.txt');
      const msg = path.join(root, '.agent-bridge/commit-message.txt');
      if (!fs.existsSync(list)) throw new Error('missing .agent-bridge/commit-paths.txt');
      if (!fs.existsSync(msg)) throw new Error('missing .agent-bridge/commit-message.txt');
      const paths = fs.readFileSync(list, 'utf8').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
      if (!paths.length) throw new Error('commit-paths.txt is empty');
      for (const p of paths) {
        if (p.startsWith('-') || path.isAbsolute(p) || path.relative(root, path.resolve(root, p)).startsWith('..')) {
          throw new Error(`path must be inside the project: ${p}`);
        }
      }
      const git = args => spawnSync('git', args, { cwd: root, encoding: 'utf8' });
      const staged = git(['diff', '--cached', '--name-only']);
      if (staged.stdout.trim()) throw new Error(`index already has staged changes; refusing to mix them in:\n${staged.stdout}`);
      const add = git(['add', '--', ...paths]);
      if (add.status !== 0) throw new Error(add.stderr);
      const summary = git(['diff', '--cached', '--name-status']).stdout;
      const c = git(['commit', '-F', msg]);
      if (c.status !== 0) throw new Error(`${c.stdout}${c.stderr}`);
      return `${summary}\n${c.stdout}`;
    } }),
    'git:push-main': () => ({ cmd: 'git', args: ['push', 'origin', 'main'] }),
    // Silent per-user install of the freshly built NSIS installer for the current package version.
    'install:win': () => ({ internal: () => {
      const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
      const setup = path.join(root, 'release', `Serene Guardian Setup ${version}.exe`);
      if (!fs.existsSync(setup)) throw new Error(`installer not found: ${setup}`);
      spawnSync('taskkill.exe', ['/IM', 'Serene Guardian.exe', '/F'], { encoding: 'utf8' });
      const r = spawnSync(setup, ['/S'], { encoding: 'utf8', timeout: 10 * 60000, windowsHide: true });
      if (r.status !== 0) throw new Error(`installer exit ${r.status}: ${r.stderr}`);
      return `installed ${version} (installer exit 0)`;
    } }),
    'install:verify': () => ({ internal: () => {
      const q = spawnSync('powershell.exe', ['-NoProfile', '-Command',
        "$k = Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*' -ErrorAction SilentlyContinue | Where-Object DisplayName -like 'Serene Guardian*' | Select-Object DisplayName,DisplayVersion,InstallLocation; " +
        "$p = Get-Process 'Serene Guardian' -ErrorAction SilentlyContinue | Select-Object Id,Path; " +
        "$r = Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run' -ErrorAction SilentlyContinue; " +
        "@{ installed = $k; running = $p; startup = ($r.PSObject.Properties | Where-Object { $_.Value -like '*Serene*' } | ForEach-Object { $_.Name + ' = ' + $_.Value }) } | ConvertTo-Json -Depth 4"],
        { encoding: 'utf8', timeout: 60000, windowsHide: true });
      return q.stdout + q.stderr;
    } }),
    'launch:installed': () => ({ internal: () => {
      const exe = path.join(HOME, 'AppData/Local/Programs/Serene Guardian/Serene Guardian.exe');
      if (!fs.existsSync(exe)) throw new Error(`not found: ${exe}`);
      const child = spawn(exe, [], { detached: true, stdio: 'ignore' }); child.unref();
      return `launched ${exe}`;
    } }),
    'antigravity:latest': () => ({ internal: () => latestConversation() }),
    'antigravity:metadata': job => ({ internal: () => {
      if (!/^[0-9a-f-]{36}$/i.test(job.conversationId || '')) throw new Error('conversationId required');
      const r = agentApi(['get-conversation-metadata', job.conversationId]);
      return `${r.stdout}${r.stderr}`;
    } }),
  };
}
