// Small, safe process helpers. Commands are always run with an argument
// array (never through a shell), so nothing from logs or the UI can be
// interpreted as shell syntax.
const { execFile, spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

function run(cmd, args = [], { timeout = 10 * 60 * 1000, env } = {}) {
  return new Promise((resolve) => {
    execFile(
      cmd,
      args,
      { timeout, maxBuffer: 64 * 1024 * 1024, windowsHide: true, env: env || process.env },
      (err, stdout, stderr) => {
        let code = 0;
        if (err) code = typeof err.code === 'number' ? err.code : -1;
        resolve({ code, stdout: String(stdout || ''), stderr: String(stderr || (err && code === -1 ? err.message : '')) });
      }
    );
  });
}

async function exists(cmd) {
  if (process.platform === 'win32') {
    const r = await run('where.exe', [cmd]);
    return r.code === 0;
  }
  const r = await run('sh', ['-c', 'command -v "$1"', 'sh', cmd]);
  return r.code === 0 && r.stdout.trim().length > 0;
}

// ---------- Windows PowerShell ----------

const PS_ARGS = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass'];

// Runs a PowerShell script as the current user and returns its output.
function ps(script, opts) {
  const wrapped =
    "$ProgressPreference='SilentlyContinue';" +
    '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8;' +
    script;
  return run('powershell.exe', [...PS_ARGS, '-Command', wrapped], opts);
}

async function psJson(script, opts) {
  const r = await ps(script, opts);
  const text = r.stdout.trim();
  if (!text) return [];
  try {
    const v = JSON.parse(text);
    return Array.isArray(v) ? v : [v];
  } catch {
    throw new Error('Could not read PowerShell output: ' + (r.stderr || text).slice(0, 400));
  }
}

// Runs a PowerShell script as administrator (one UAC prompt). The script
// output and exit code are written to temp files that we read back.
async function psElevated(script, opts = {}) {
  const id = crypto.randomBytes(6).toString('hex');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fjordwatch-'));
  const scriptFile = path.join(dir, `task-${id}.ps1`);
  const outFile = path.join(dir, `out-${id}.txt`);
  const codeFile = path.join(dir, `code-${id}.txt`);
  const body = `
$ProgressPreference='SilentlyContinue'
$ErrorActionPreference='Continue'
$code = 0
try {
  & {
${script}
  } *>&1 | Out-File -FilePath '${outFile}' -Encoding utf8 -Append
  if ($LASTEXITCODE) { $code = $LASTEXITCODE }
} catch {
  $_ | Out-File -FilePath '${outFile}' -Encoding utf8 -Append
  $code = 1
}
Set-Content -Path '${codeFile}' -Value $code
`;
  fs.writeFileSync(scriptFile, '﻿' + body, 'utf8');
  const launcher =
    `$p = Start-Process powershell.exe -Verb RunAs -Wait -PassThru -WindowStyle Hidden ` +
    `-ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File','"${scriptFile}"'; exit $p.ExitCode`;
  const r = await run('powershell.exe', [...PS_ARGS, '-Command', launcher], opts);
  let output = '';
  let code = r.code;
  try { output = fs.readFileSync(outFile, 'utf8'); } catch {}
  try { code = parseInt(fs.readFileSync(codeFile, 'utf8').trim(), 10); } catch {
    // No code file means the UAC prompt was declined.
    if (!output) return { code: 1223, stdout: '', stderr: 'Administrator permission was not granted.' };
  }
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  return { code, stdout: output, stderr: r.stderr };
}

// ---------- Linux ----------

// Runs a command as root through polkit (a password dialog appears).
function pkexec(cmd, args = [], opts) {
  return run('pkexec', [cmd, ...args], opts);
}

// Like run(), but calls onLine for every output line while the command runs
// (used for live progress during long updates). Keeps the last 200 lines.
function runLines(cmd, args = [], { timeout = 2 * 60 * 60 * 1000, onLine = () => {}, env } = {}) {
  return new Promise((resolve) => {
    const tail = [];
    let child;
    try { child = spawn(cmd, args, { windowsHide: true, env: env || { ...process.env, LC_ALL: 'C' } }); } catch (e) { return resolve({ code: -1, stdout: '', stderr: e.message }); }
    const timer = setTimeout(() => { try { child.kill('SIGTERM'); } catch {} }, timeout);
    const feed = (stream) => {
      let buf = '';
      stream.on('data', (d) => {
        buf += d.toString();
        const parts = buf.split(/\r?\n|\r/);
        buf = parts.pop();
        for (const line of parts) { if (!line.trim()) continue; tail.push(line); if (tail.length > 200) tail.shift(); try { onLine(line); } catch {} }
      });
      stream.on('end', () => { if (buf.trim()) { tail.push(buf); try { onLine(buf); } catch {} } });
    };
    feed(child.stdout); feed(child.stderr);
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, stdout: tail.join('\n'), stderr: e.message }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code: code == null ? -1 : code, stdout: tail.join('\n'), stderr: '' }); });
  });
}

function pkexecLines(cmd, args = [], opts) {
  return runLines('pkexec', [cmd, ...args], opts);
}

module.exports = { run, exists, ps, psJson, psElevated, pkexec, runLines, pkexecLines };
