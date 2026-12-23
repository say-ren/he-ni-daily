// 浏览器验证脚本共用：Windows 下 Edge 子进程会脱离父进程并占住调试端口，
// 必须按本次独立的 user-data-dir 清理整组进程，否则下一次运行会误连旧浏览器。
const cp = require('node:child_process');
const crypto = require('node:crypto');

function debugPort() {
  return crypto.randomInt(20000, 60000);
}
function killTree(proc) {
  if (!proc || !proc.pid) return;
  const profile = (proc.spawnargs || []).find(a => a.startsWith('--user-data-dir='))?.slice('--user-data-dir='.length);
  if (process.platform === 'win32' && profile) {
    const safe = profile.replace(/'/g, "''");
    try {
      cp.spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command',
        `$p=Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" | Where-Object { $_.CommandLine -like '*${safe}*' }; $p | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`],
      { stdio: 'ignore', timeout: 15000 });
    } catch {}
  }
  try { cp.spawnSync('taskkill', ['/T', '/F', '/PID', String(proc.pid)], { stdio: 'ignore' }); }
  catch { try { proc.kill(); } catch {} }
}
function waitForExit(proc) {
  return new Promise(resolve => {
    if (!proc || proc.exitCode !== null || proc.signalCode !== null) return resolve();
    const timer = setTimeout(resolve, 6000);
    proc.once('exit', () => { clearTimeout(timer); resolve(); });
  });
}
module.exports = { debugPort, killTree, waitForExit };
