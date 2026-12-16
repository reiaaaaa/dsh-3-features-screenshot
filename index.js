/**
 * dsh-shot · Host half.
 *
 * Answers one question for the browser: the rectangle the user just picked on
 * screen, as PNG bytes. Picking is done here rather than in the page: this is a
 * plain Node process with neither Electron's desktopCapturer nor a renderer's
 * getDisplayMedia, and a page cannot draw a selection frame outside its own
 * window. Windows gets a selection layer of our own (windows-script.js) so it
 * can span every monitor; macOS and Linux use the platform's snipper.
 *
 * The browser half owns everything else: the composer attachment, the prompt
 * shortcuts, and the shortcut command. This half also keeps a system-wide
 * Windows hotkey and a small notification channel so the same shortcut works
 * while the desktop window is minimized.
 */
import { execFile } from 'node:child_process'
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { encodeWindowsScript, windowsScript } from './windows-script.js'
import { encodeWindowScript, prepareWindowScript, restoreWindowScript } from './window-control.js'
import { createWindowsHotkey } from './windows-hotkey.js'
import { createWindowsSnipper } from './windows-snipper-worker.js'
import { clipboardScript } from './clipboard.js'

/** Exactly one snip route, absolute below /api; only the owner Peer may call it. */
const ROUTE_PATH = '/api/dsh-shot.snip'
/** Long-poll channel that carries global-hotkey presses to the open page. */
const EVENTS_PATH = '/api/dsh-shot.events'
/** Receives the effective shortcut binding so the global hotkey can follow it. */
const HOTKEY_PATH = '/api/dsh-shot.hotkey'
/** Places a captured PNG on the Windows clipboard for other applications. */
const COPY_PATH = '/api/dsh-shot.copy'
/** How long the user may take in the selection UI. */
const SNIP_TIMEOUT_MS = 120_000
/** How long one events long-poll may wait before the page asks again. */
const EVENT_WAIT_MS = 25_000
/** How many recent events stay available to a reconnecting page. */
const EVENT_HISTORY = 50

export const name = 'dsh-shot'
export const inject = ['connection']

/**
 * Register the snip, event, and hotkey routes for this Host.
 * @param ctx - Host context carrying the Connection service.
 */
export function apply(ctx) {
  let sequence = 0
  const events = []
  const waiters = new Set()
  let hotkeyStatus = { supported: process.platform === 'win32', active: false, error: null }

  const jsonResponse = (value, status = 200) => new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })

  const pushEvent = (type) => {
    sequence += 1
    events.push({ seq: sequence, type })
    if (events.length > EVENT_HISTORY) events.shift()
    for (const notify of [...waiters]) notify()
  }

  const waitForChange = (since, signal) => {
    if (sequence > since) return Promise.resolve()
    return new Promise((resolve) => {
      let timer = null
      const finish = () => {
        waiters.delete(finish)
        if (timer !== null) clearTimeout(timer)
        signal.removeEventListener('abort', finish)
        resolve()
      }
      waiters.add(finish)
      timer = setTimeout(finish, EVENT_WAIT_MS)
      signal.addEventListener('abort', finish, { once: true })
      if (signal.aborted) finish()
    })
  }

  const hotkey = createWindowsHotkey({
    ownerPid: process.pid,
    onTrigger: () => pushEvent('hotkey'),
    onStatus: (next) => {
      hotkeyStatus = { ...next }
      for (const notify of [...waiters]) notify()
    },
  })

  const snipper = process.platform === 'win32'
    ? createWindowsSnipper({ ownerPid: process.pid, parentPid: process.ppid })
    : null
  if (snipper !== null) void snipper.prime()

  ctx.effect(() => () => {
    hotkey.dispose()
    snipper?.dispose()
    for (const notify of [...waiters]) notify()
    waiters.clear()
  }, 'dsh-shot: hotkey and event waiters')

  ctx.effect(() => ctx.connection.fetch.register({
    path: ROUTE_PATH,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async (request) => {
      const hide = new URL(request.url).searchParams.get('hide') === '1'
      try {
        const png = await snip({ hide, snipper })
        return new Response(png, {
          status: 200,
          headers: {
            'content-type': 'image/png',
            'content-length': String(png.length),
            'cache-control': 'no-store',
          },
        })
      } catch (error) {
        return jsonResponse({ error: messageOf(error) }, 500)
      }
    },
  }), 'dsh-shot: snip route')

  ctx.effect(() => ctx.connection.fetch.register({
    path: EVENTS_PATH,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async (request) => {
      const url = new URL(request.url)
      const parsed = Number(url.searchParams.get('since'))
      const since = Number.isFinite(parsed) && parsed >= 0 ? Math.trunc(parsed) : 0
      if (sequence <= since) await waitForChange(since, request.signal)
      return jsonResponse({
        seq: sequence,
        events: events.filter((event) => event.seq > since),
        hotkey: hotkey.status(),
      })
    },
  }), 'dsh-shot: events route')

  ctx.effect(() => ctx.connection.fetch.register({
    path: HOTKEY_PATH,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      let body
      try { body = await request.json() } catch { return jsonResponse({ ok: false, error: 'invalid JSON body' }, 400) }
      const binding = body !== null && typeof body === 'object' && 'binding' in body ? body.binding : null
      const status = hotkey.setBinding(binding)
      return jsonResponse({ ok: true, hotkey: status })
    },
  }), 'dsh-shot: hotkey route')

  ctx.effect(() => ctx.connection.fetch.register({
    path: COPY_PATH,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      try {
        if (process.platform !== 'win32') {
          return jsonResponse({ error: 'clipboard copy is only available on Windows' }, 501)
        }
        const bytes = Buffer.from(await request.arrayBuffer())
        if (bytes.length === 0) return jsonResponse({ error: 'empty image' }, 400)
        await copyToClipboard(bytes)
        return jsonResponse({ ok: true })
      } catch (error) {
        return jsonResponse({ error: messageOf(error) }, 500)
      }
    },
  }), 'dsh-shot: copy route')
}

/**
 * Open the selection UI and read the picked PNG back.
 * @param options - capture options.
 * @returns PNG bytes.
 */
async function snip({ hide = false, snipper = null } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-shot-'))
  const destination = join(directory, 'shot.png')
  let window = null
  let capturedByWorker = false
  try {
    if (process.platform === 'win32' && snipper !== null) {
      try {
        await snipper.snip(destination, { hide })
        capturedByWorker = true
      } catch (error) {
        if (error === null || typeof error !== 'object' || error.code !== 'WORKER_UNAVAILABLE') throw error
        console.warn('[dsh-shot] warm snipper unavailable, falling back:', messageOf(error))
      }
    }
    if (!capturedByWorker) {
      // Legacy path: hide the app before the selection layer opens, then restore
      // it after the picture has been taken so the confirmation card is visible.
      window = await prepareWindow(hide)
      await snipTo(destination)
    }
    const bytes = await readFile(destination).catch(() => undefined)
    if (bytes === undefined || bytes.length === 0) throw new Error('the screen snip was cancelled')
    return bytes
  } finally {
    if (window !== null) await restoreWindow(window)
    await rm(directory, { recursive: true, force: true }).catch(() => {})
  }
}

/**
 * Put one PNG on the Windows clipboard. Runs only when the browser Clipboard
 * API was unavailable, so this fallback may pay PowerShell startup cost.
 * @param bytes - PNG bytes to copy.
 */
async function copyToClipboard(bytes) {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-shot-copy-'))
  const image = join(directory, 'shot.png')
  try {
    await writeFile(image, bytes)
    await run('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-STA',
      '-EncodedCommand', encodeWindowsScript(clipboardScript(image)),
    ])
  } finally {
    await rm(directory, { recursive: true, force: true }).catch(() => {})
  }
}

/**
 * Find the parent window and optionally minimize it for the capture.
 * @param hide - whether the window should be minimized while selecting.
 * @returns window state to restore later, or null when unavailable.
 */
async function prepareWindow(hide) {
  if (process.platform !== 'win32') return null
  try {
    const script = prepareWindowScript(process.ppid, hide)
    const stdout = await run('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-STA',
      '-EncodedCommand', encodeWindowScript(script),
    ])
    const line = String(stdout).split(/\r?\n/).map((value) => value.trim()).filter((value) => value !== '').at(-1) ?? ''
    if (line === '' || line === 'NONE') return null
    const [handleText, state, hidText] = line.split('|')
    const handle = Number(handleText)
    if (!Number.isFinite(handle) || handle === 0) return null
    return { handle, state: state ?? 'normal', hid: hidText === 'True' || hidText === 'true' }
  } catch (error) {
    console.warn('[dsh-shot] could not hide the DSH window:', messageOf(error))
    return null
  }
}

/**
 * Restore a window that was minimized (or was already minimized/hidden).
 * @param window - state captured before the selection.
 */
async function restoreWindow(window) {
  if (window.state === 'normal' && window.hid !== true) return
  try {
    const script = restoreWindowScript(window.handle)
    await run('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-STA',
      '-EncodedCommand', encodeWindowScript(script),
    ])
  } catch (error) {
    console.warn('[dsh-shot] could not restore the DSH window:', messageOf(error))
  }
}

/**
 * Let the user pick a rectangle and write it to a path.
 * @param destination - absolute path of the PNG to create.
 */
async function snipTo(destination) {
  if (process.platform === 'win32') {
    await run('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-STA',
      '-EncodedCommand', encodeWindowsScript(windowsScript(destination)),
    ])
    return
  }
  if (process.platform === 'darwin') {
    await run('screencapture', ['-i', '-x', '-t', 'png', destination])
    await ensureFile(destination)
    return
  }
  await snipLinux(destination)
}

/**
 * The usual Linux snip tools, most specific first; the first one that is
 * installed and writes a file wins.
 * @param destination - absolute path of the PNG to write.
 */
async function snipLinux(destination) {
  const attempts = [
    ['maim', ['-s', destination]],
    ['scrot', ['-s', destination]],
    ['gnome-screenshot', ['-a', '-f', destination]],
    ['spectacle', ['-r', '-b', '-n', '-o', destination]],
    ['import', [destination]],
  ]
  const failures = []
  for (const [file, args] of attempts) {
    try {
      await run(file, args)
      const bytes = await readFile(destination).catch(() => undefined)
      if (bytes !== undefined && bytes.length > 0) return
      failures.push(`${file}: produced no image`)
    } catch (error) {
      failures.push(`${file}: ${messageOf(error)}`)
    }
  }
  throw new Error(`no usable screen snip command (${failures.join('; ')})`)
}

/**
 * Fail with the cancellation message when the helper never wrote its file.
 * @param path - the file the helper was asked to write.
 */
async function ensureFile(path) {
  try {
    await access(path)
  } catch {
    throw new Error('the screen snip was cancelled')
  }
}

/**
 * Run one platform helper to completion.
 * @param file - executable path or name.
 * @param args - arguments.
 * @returns stdout text.
 */
function run(file, args) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: SNIP_TIMEOUT_MS, windowsHide: true, maxBuffer: 8 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error === null) {
          resolve(stdout)
          return
        }
        const detail = String(stderr ?? '').trim()
        reject(new Error(detail === '' ? messageOf(error) : detail))
      })
  })
}

/**
 * @param error - any thrown value.
 * @returns a readable message.
 */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}
