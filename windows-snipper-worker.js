/**
 * A persistent Windows snipper worker.
 *
 * The first capture starts a PowerShell process that loads WinForms and the
 * native helpers once, then waits for file-based requests. Every later capture
 * reuses that warm process, so the selection layer can appear without paying
 * PowerShell startup and Add-Type cost on every hotkey press.
 */
import { spawn } from 'node:child_process'
import { access, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { encodeWindowsScript } from './windows-script.js'

const READY_TIMEOUT_MS = 10000
const RESULT_TIMEOUT_MS = 130000
const POLL_MS = 15

const delay = (ms) => new Promise((resolve) => {
  const timer = setTimeout(resolve, ms)
  timer.unref?.()
})

const messageOf = (error) => (error instanceof Error ? error.message : String(error))

async function exists(path) {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

function failure(code, message) {
  const error = new Error(message)
  error.code = code
  return error
}

function escapeSingleQuotes(value) {
  return value.replaceAll("'", "''")
}

/**
 * Build the PowerShell worker script.
 * @param ipcDir - directory for request/result/ready files.
 * @param ownerPid - the DSH Host process that owns this worker.
 * @returns PowerShell script text.
 */
export function windowsWorkerScript(ipcDir, ownerPid) {
  const directory = escapeSingleQuotes(ipcDir)
  return [
    "$ErrorActionPreference = 'Stop'",
    "$ProgressPreference = 'SilentlyContinue'",
    'Add-Type -AssemblyName System.Windows.Forms',
    'Add-Type -AssemblyName System.Drawing',
    "Add-Type -TypeDefinition @'",
    'using System;',
    'using System.Diagnostics;',
    'using System.Runtime.InteropServices;',
    'using System.Text;',
    'public static class DshShotNative {',
    '  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);',
    '  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);',
    '  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);',
    '  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);',
    '  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);',
    '  [DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr hWnd);',
    '  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);',
    '  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);',
    '  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);',
    '  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);',
    '  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();',
    '  private static int Score(IntPtr hWnd) {',
    '    int length = GetWindowTextLength(hWnd);',
    '    string title = "";',
    '    if (length > 0) {',
    '      StringBuilder builder = new StringBuilder(length + 1);',
    '      GetWindowText(hWnd, builder, builder.Capacity);',
    '      title = builder.ToString();',
    '    }',
    '    if (title.Length == 0 && !IsWindowVisible(hWnd)) return -1;',
    '    int score = title.Length > 0 ? 1 : 0;',
    '    if (title.IndexOf("DeepSeek Harness", StringComparison.OrdinalIgnoreCase) >= 0) score += 8;',
    '    if (IsWindowVisible(hWnd)) score += 2;',
    '    if (IsIconic(hWnd)) score += 1;',
    '    return score;',
    '  }',
    '  public static IntPtr FindMainWindow(int processId) {',
    '    IntPtr best = IntPtr.Zero;',
    '    int bestScore = -1;',
    '    EnumWindows((hWnd, lParam) => {',
    '      uint owner;',
    '      GetWindowThreadProcessId(hWnd, out owner);',
    '      if ((int)owner != processId) return true;',
    '      int score = Score(hWnd);',
    '      if (score > bestScore) { bestScore = score; best = hWnd; }',
    '      return true;',
    '    }, IntPtr.Zero);',
    '    return bestScore >= 0 ? best : IntPtr.Zero;',
    '  }',
    '  public static string State(IntPtr hWnd) {',
    '    if (hWnd == IntPtr.Zero) return "none";',
    '    if (!IsWindowVisible(hWnd)) return "hidden";',
    '    if (IsIconic(hWnd)) return "minimized";',
    '    return "normal";',
    '  }',
    '  public static bool OwnerAlive(int processId) {',
    '    try {',
    '      using (Process process = Process.GetProcessById(processId)) {',
    '        return !process.HasExited;',
    '      }',
    '    } catch {',
    '      return false;',
    '    }',
    '  }',
    '}',
    "'@",
    'try { [DshShotNative]::SetProcessDPIAware() | Out-Null } catch { }',
    '',
    `$script:ipc = '${directory}'`,
    "$script:requestFile = Join-Path $script:ipc 'request.json'",
    "$script:resultFile = Join-Path $script:ipc 'result.json'",
    "$script:readyFile = Join-Path $script:ipc 'ready'",
    `$script:ownerPid = ${Math.trunc(ownerPid)}`,
    '$script:screen = $null',
    '$script:area = $null',
    '$script:dragging = $false',
    '$script:origin = New-Object System.Drawing.Point -ArgumentList 0, 0',
    '$script:current = New-Object System.Drawing.Point -ArgumentList 0, 0',
    '$script:deadline = Get-Date',
    '$script:expired = $false',
    '$script:form = $null',
    '$script:timer = $null',
    '$script:hole = $null',
    '$script:fullRect = $null',
    '',
    'function Write-Result([string]$status, [string]$message, [string]$id) {',
    '  $payload = [ordered]@{ id = $id; status = $status; message = $message } | ConvertTo-Json -Compress',
    "  $tmp = $script:resultFile + '.tmp'",
    '  [System.IO.File]::WriteAllText($tmp, $payload, (New-Object System.Text.UTF8Encoding($false)))',
    '  if (Test-Path -LiteralPath $script:resultFile) { Remove-Item -LiteralPath $script:resultFile -Force }',
    '  [System.IO.File]::Move($tmp, $script:resultFile)',
    '}',
    '',
    'function Update-Hole([int]$left, [int]$top, [int]$width, [int]$height) {',
    '  $region = New-Object System.Drawing.Region -ArgumentList $script:fullRect',
    '  if ($width -ge 2 -and $height -ge 2) {',
    '    $cut = New-Object System.Drawing.Rectangle -ArgumentList $left, $top, $width, $height',
    '    $region.Exclude($cut)',
    '  }',
    '  if ($null -ne $script:hole) { $script:hole.Dispose() }',
    '  $script:hole = $region',
    '  $script:form.Region = $region',
    '}',
    '',
    'function Invoke-Snip($request) {',
    '  $destination = [string]$request.image',
    '  $hide = [bool]$request.hide',
    '  $parentPid = [int]$request.parentPid',
    '  $deadlineSeconds = [int]$request.deadlineSeconds',
    '  $windowValue = 0',
    "  $windowState = 'none'",
    '  $hid = $false',
    "  $status = 'error'",
    "  $message = ''",
    '  $form = $null',
    '  try {',
    '    $window = [DshShotNative]::FindMainWindow($parentPid)',
    '    $windowValue = $window.ToInt64()',
    '    if ($windowValue -ne 0) {',
    '      $windowState = [DshShotNative]::State($window)',
    "      if ($hide -and $windowState -eq 'normal') {",
    '        [DshShotNative]::ShowWindow($window, 0) | Out-Null',
    '        $hid = $true',
    '        Start-Sleep -Milliseconds 30',
    '      }',
    '    }',
    '    $script:screen = [System.Windows.Forms.SystemInformation]::VirtualScreen',
    '    $script:area = $null',
    '    $script:dragging = $false',
    '    $script:origin = New-Object System.Drawing.Point -ArgumentList 0, 0',
    '    $script:current = New-Object System.Drawing.Point -ArgumentList 0, 0',
    '    $script:deadline = (Get-Date).AddSeconds([Math]::Max(5, $deadlineSeconds))',
    '    $script:expired = $false',
    '    $script:hole = $null',
    '    $script:fullRect = New-Object System.Drawing.Rectangle -ArgumentList $script:screen.X, $script:screen.Y, $script:screen.Width, $script:screen.Height',
    '',
    '    $form = New-Object System.Windows.Forms.Form',
    '    $form.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::None',
    '    $form.StartPosition = [System.Windows.Forms.FormStartPosition]::Manual',
    '    $form.Bounds = $script:screen',
    '    $form.TopMost = $true',
    '    $form.ShowInTaskbar = $false',
    '    $form.BackColor = [System.Drawing.Color]::Black',
    '    $form.Opacity = 0.35',
    '    $form.Cursor = [System.Windows.Forms.Cursors]::Cross',
    '    $form.KeyPreview = $true',
    '    $script:form = $form',
    '',
    '    $form.Add_Paint({',
    '      if (-not $script:dragging) { return }',
    '      $graphics = $_.Graphics',
    '      $left = [Math]::Min($script:origin.X, $script:current.X)',
    '      $top = [Math]::Min($script:origin.Y, $script:current.Y)',
    '      $width = [Math]::Abs($script:current.X - $script:origin.X)',
    '      $height = [Math]::Abs($script:current.Y - $script:origin.Y)',
    '      if ($width -lt 2 -or $height -lt 2) { return }',
    '      $pen = New-Object System.Drawing.Pen -ArgumentList ([System.Drawing.Color]::FromArgb(61, 90, 254)), 2',
    '      $graphics.DrawRectangle($pen, ($left - 2), ($top - 2), ($width + 4), ($height + 4))',
    '      $pen.Dispose()',
    "      $label = ('{0} x {1}' -f $width, $height)",
    "      $font = New-Object System.Drawing.Font -ArgumentList 'Segoe UI', 11",
    '      $textSize = $graphics.MeasureString($label, $font)',
    '      $badge = New-Object System.Drawing.SolidBrush -ArgumentList ([System.Drawing.Color]::FromArgb(61, 90, 254))',
    '      $badgeY = if ($top -ge 32) { $top - 30 } else { $top + $height + 8 }',
    '      $graphics.FillRectangle($badge, $left, $badgeY, ($textSize.Width + 10), ($textSize.Height + 4))',
    '      $graphics.DrawString($label, $font, [System.Drawing.Brushes]::White, ($left + 5), ($badgeY + 2))',
    '      $badge.Dispose()',
    '      $font.Dispose()',
    '    })',
    '',
    '    $form.Add_MouseDown({',
    '      if ($_.Button -eq [System.Windows.Forms.MouseButtons]::Right) { $script:area = $null; $script:form.Close(); return }',
    '      if ($_.Button -ne [System.Windows.Forms.MouseButtons]::Left) { return }',
    '      $script:dragging = $true',
    '      $script:origin = $_.Location',
    '      $script:current = $_.Location',
    '      Update-Hole 0 0 0 0',
    '    })',
    '',
    '    $form.Add_MouseMove({',
    '      if (-not $script:dragging) { return }',
    '      $script:current = $_.Location',
    '      $left = [Math]::Min($script:origin.X, $script:current.X)',
    '      $top = [Math]::Min($script:origin.Y, $script:current.Y)',
    '      $width = [Math]::Abs($script:current.X - $script:origin.X)',
    '      $height = [Math]::Abs($script:current.Y - $script:origin.Y)',
    '      Update-Hole $left $top $width $height',
    '      $script:form.Invalidate()',
    '    })',
    '',
    '    $form.Add_MouseUp({',
    '      if (-not $script:dragging) { return }',
    '      $script:dragging = $false',
    '      $script:current = $_.Location',
    '      $left = [Math]::Min($script:origin.X, $script:current.X)',
    '      $top = [Math]::Min($script:origin.Y, $script:current.Y)',
    '      $width = [Math]::Abs($script:current.X - $script:origin.X)',
    '      $height = [Math]::Abs($script:current.Y - $script:origin.Y)',
    '      if ($width -lt 4 -or $height -lt 4) { Update-Hole 0 0 0 0; $script:form.Invalidate(); return }',
    '      $script:area = New-Object System.Drawing.Rectangle -ArgumentList ($left + $script:screen.X), ($top + $script:screen.Y), $width, $height',
    '      $script:form.Close()',
    '    })',
    '',
    '    $form.Add_KeyDown({',
    '      if ($_.KeyCode -eq [System.Windows.Forms.Keys]::Escape) { $script:area = $null; $script:form.Close() }',
    '    })',
    '',
    '    $timer = New-Object System.Windows.Forms.Timer',
    '    $timer.Interval = 1000',
    '    $script:timer = $timer',
    '    $timer.Add_Tick({',
    '      if (-not [DshShotNative]::OwnerAlive($script:ownerPid)) { $script:expired = $true; $script:timer.Stop(); $script:area = $null; $script:form.Close(); return }',
    '      if ((Get-Date) -lt $script:deadline) { return }',
    '      $script:expired = $true',
    '      $script:timer.Stop()',
    '      $script:area = $null',
    '      $script:form.Close()',
    '    })',
    '    $timer.Start()',
    '',
    '    [System.Windows.Forms.Application]::Run($form)',
    '    if ($null -ne $script:timer) { $script:timer.Stop() }',
    '',
    '    if ($null -eq $script:area) {',
    "      if ($script:expired) { $status = 'expired' } else { $status = 'cancelled' }",
    '    } else {',
    '      Start-Sleep -Milliseconds 200',
    '      $bitmap = New-Object System.Drawing.Bitmap -ArgumentList $script:area.Width, $script:area.Height',
    '      $graphics = [System.Drawing.Graphics]::FromImage($bitmap)',
    '      $graphics.CopyFromScreen($script:area.X, $script:area.Y, 0, 0, $bitmap.Size)',
    '      $graphics.Dispose()',
    '      $bitmap.Save($destination, [System.Drawing.Imaging.ImageFormat]::Png)',
    '      $bitmap.Dispose()',
    "      $status = 'captured'",
    '    }',
    '  } catch {',
    "    $status = 'error'",
    '    $message = $_.Exception.Message',
    '  } finally {',
    "    if ($windowValue -ne 0 -and ($hid -or $windowState -ne 'normal')) {",
    '      [DshShotNative]::ShowWindow([IntPtr]$windowValue, 9) | Out-Null',
    '      [DshShotNative]::ShowWindow([IntPtr]$windowValue, 5) | Out-Null',
    '      [DshShotNative]::BringWindowToTop([IntPtr]$windowValue) | Out-Null',
    '      [DshShotNative]::SetForegroundWindow([IntPtr]$windowValue) | Out-Null',
    '    }',
    '    if ($null -ne $script:timer) { try { $script:timer.Dispose() } catch { } }',
    '    if ($null -ne $form) { try { $form.Dispose() } catch { } }',
    '    if ($null -ne $script:hole) { try { $script:hole.Dispose() } catch { } }',
    '  }',
    '  Write-Result $status $message ([string]$request.id)',
    '}',
    '',
    "[System.IO.File]::WriteAllText($script:readyFile, 'ready', (New-Object System.Text.UTF8Encoding($false)))",
    '$script:checkCount = 0',
    '$script:ownerAlive = $true',
    '',
    'while ($script:ownerAlive) {',
    '  if (Test-Path -LiteralPath $script:requestFile) {',
    '    $request = $null',
    '    try {',
    '      $raw = [System.IO.File]::ReadAllText($script:requestFile, [System.Text.Encoding]::UTF8)',
    '      Remove-Item -LiteralPath $script:requestFile -Force',
    '      $request = $raw | ConvertFrom-Json',
    '    } catch {',
    "      Write-Result 'error' ('bad request: ' + $_.Exception.Message) ''",
    '      Start-Sleep -Milliseconds 50',
    '      continue',
    '    }',
    '    Invoke-Snip $request',
    '    $script:checkCount = 0',
    '  } else {',
    '    if (($script:checkCount % 50) -eq 0) {',
    '      $script:ownerAlive = [DshShotNative]::OwnerAlive($script:ownerPid)',
    '    }',
    '    $script:checkCount += 1',
    '    Start-Sleep -Milliseconds 20',
    '  }',
    '}',
  ].join('\n')
}

/**
 * Manage the persistent snipper worker for one Host process.
 * @param options - owner Host PID and the Electron main PID that owns the main window.
 * @returns request, prewarm, and disposal operations.
 */
export function createWindowsSnipper({ ownerPid, parentPid }) {
  const supported = process.platform === 'win32'
  let worker = null
  let starting = null
  let disposed = false
  let queue = Promise.resolve()

  async function startWorker() {
    if (disposed) throw failure('WORKER_DISPOSED', 'snipper has been disposed')
    if (worker !== null) {
      const old = worker
      worker = null
      try { old.child.kill() } catch (error) { /* already gone */ }
      await rm(old.dir, { recursive: true, force: true }).catch(() => {})
    }
    const dir = await mkdtemp(join(tmpdir(), 'dsh-shot-worker-'))
    const readyPath = join(dir, 'ready')
    const requestPath = join(dir, 'request.json')
    const resultPath = join(dir, 'result.json')
    let child
    try {
      child = spawn('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-STA',
        '-EncodedCommand', encodeWindowsScript(windowsWorkerScript(dir, ownerPid)),
      ], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (error) {
      await rm(dir, { recursive: true, force: true }).catch(() => {})
      throw failure('WORKER_UNAVAILABLE', messageOf(error))
    }
    const entry = {
      dir, child, readyPath, requestPath, resultPath,
      ready: false, exited: false, stderr: '',
    }
    worker = entry
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk) => {
      if (entry.stderr.length < 8192) entry.stderr += chunk
    })
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', () => { /* the worker is file-based */ })
    child.on('error', (error) => {
      entry.exited = true
      if (entry.stderr.length < 8192) entry.stderr += `\n[spawn] ${messageOf(error)}`
    })
    child.on('exit', (code, signal) => {
      entry.exited = true
      entry.exitCode = code
      entry.signal = signal
    })
    const deadline = Date.now() + READY_TIMEOUT_MS
    while (!entry.ready) {
      if (entry.exited) {
        await cleanupWorker(entry)
        throw failure('WORKER_UNAVAILABLE', `snipper helper exited before it was ready${entry.stderr ? `: ${entry.stderr.trim().slice(0, 2000)}` : ''}`)
      }
      if (Date.now() > deadline) {
        try { child.kill() } catch (error) { /* already gone */ }
        await cleanupWorker(entry)
        throw failure('WORKER_UNAVAILABLE', `snipper helper did not become ready${entry.stderr ? `: ${entry.stderr.trim().slice(0, 2000)}` : ''}`)
      }
      if (await exists(readyPath)) {
        entry.ready = true
        break
      }
      await delay(POLL_MS)
    }
    return entry
  }

  async function cleanupWorker(entry) {
    if (worker === entry) worker = null
    try { entry.child.kill() } catch (error) { /* already gone */ }
    await rm(entry.dir, { recursive: true, force: true }).catch(() => {})
  }

  function ensureStarted() {
    if (disposed) return Promise.reject(failure('WORKER_DISPOSED', 'snipper has been disposed'))
    if (starting !== null) return starting
    if (worker !== null && worker.ready && !worker.exited) return Promise.resolve(worker)
    if (worker !== null) {
      const old = worker
      worker = null
      void (async () => {
        try { old.child.kill() } catch (error) { /* already gone */ }
        await rm(old.dir, { recursive: true, force: true }).catch(() => {})
      })()
    }
    starting = startWorker().finally(() => { starting = null })
    return starting
  }

  async function waitForResult(entry, id) {
    const deadline = Date.now() + RESULT_TIMEOUT_MS
    while (true) {
      if (await exists(entry.resultPath)) {
        try {
          const raw = await readFile(entry.resultPath, 'utf8')
          const result = JSON.parse(raw)
          if (result !== null && typeof result === 'object' && String(result.id) === id) {
            await rm(entry.resultPath, { force: true }).catch(() => {})
            return result
          }
          await rm(entry.resultPath, { force: true }).catch(() => {})
        } catch (error) {
          /* The worker replaces the file atomically; retry a partial read. */
        }
      }
      if (entry.exited) {
        throw failure('WORKER_CRASHED', `snipper helper exited before answering${entry.stderr ? `: ${entry.stderr.trim().slice(0, 2000)}` : ''}`)
      }
      if (Date.now() > deadline) {
        try { entry.child.kill() } catch (error) { /* already gone */ }
        if (worker === entry) worker = null
        void rm(entry.dir, { recursive: true, force: true }).catch(() => {})
        throw failure('WORKER_TIMEOUT', 'snipper helper timed out')
      }
      await delay(POLL_MS)
    }
  }

  async function performSnip(destination, hide) {
    const entry = await ensureStarted()
    const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`
    const request = JSON.stringify({
      id,
      image: destination,
      hide: hide === true,
      parentPid: Number.isInteger(parentPid) ? parentPid : process.ppid,
      deadlineSeconds: 90,
    })
    await rm(entry.requestPath, { force: true }).catch(() => {})
    const temporary = `${entry.requestPath}.tmp`
    await writeFile(temporary, request, 'utf8')
    await rename(temporary, entry.requestPath)
    const result = await waitForResult(entry, id)
    if (result.status === 'captured') return
    if (result.status === 'cancelled') throw new Error('the screen snip was cancelled')
    if (result.status === 'expired') throw new Error('no screen snip arrived')
    throw new Error(typeof result.message === 'string' && result.message !== '' ? result.message : 'the screen snip failed')
  }

  return {
    supported,
    snip(destination, options = {}) {
      if (!supported) return Promise.reject(failure('WORKER_UNAVAILABLE', 'the snipper helper is Windows-only'))
      if (disposed) return Promise.reject(failure('WORKER_DISPOSED', 'snipper has been disposed'))
      const task = queue.then(() => performSnip(destination, options.hide === true))
      queue = task.catch(() => {})
      return task
    },
    prime() {
      if (!supported || disposed) return Promise.resolve()
      return ensureStarted().then(() => undefined, () => undefined)
    },
    dispose() {
      disposed = true
      if (worker !== null) {
        const entry = worker
        worker = null
        entry.exited = true
        try { entry.child.kill() } catch (error) { /* already gone */ }
        void rm(entry.dir, { recursive: true, force: true }).catch(() => {})
      }
    },
  }
}
