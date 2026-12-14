// Which program had the screen when a screenshot landed. Win+PrtScn saves the
// whole screen with nothing in the file to say what was on it, so the app asks
// Windows for the foreground window's process as soon as it sees a new picture.
// During a guided test only shots of the game count (The owner, 2026-12-12: shots
// of Altiora's own window were filed as evidence and woke the lead).
//
// The app looks every 2 s, so a shot taken just before he switched windows can be
// read as the next program. Null when it can't tell (not Windows, or PowerShell
// failed); such a shot is kept, as before.

import { execFile } from 'node:child_process';

const SCRIPT = `Add-Type -Namespace A -Name W -MemberDefinition '[DllImport("user32.dll")] public static extern System.IntPtr GetForegroundWindow(); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(System.IntPtr h, out uint p);'
$p = 0; [void][A.W]::GetWindowThreadProcessId([A.W]::GetForegroundWindow(), [ref]$p); (Get-Process -Id $p).ProcessName`;

/** @returns {Promise<string | null>} */
export function foregroundApp() {
  if (process.env.ALTIORA_FOREGROUND !== undefined) return Promise.resolve(process.env.ALTIORA_FOREGROUND || null);
  if (process.platform !== 'win32') return Promise.resolve(null);
  return new Promise(done => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', SCRIPT], { windowsHide: true, timeout: 10000 }, (err, stdout) => {
      done(err ? null : String(stdout).trim() || null);
    });
  });
}

// settings.json "gameApps": process names that count as the game. Enshrouded runs as enshrouded.exe.
export function isGame(app, names = ['enshrouded']) {
  if (!app) return true;
  const own = String(app).toLowerCase().replace(/\.exe$/, '');
  return names.some(n => own === String(n).toLowerCase().replace(/\.exe$/, ''));
}
