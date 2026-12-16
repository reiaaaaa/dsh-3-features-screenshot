# 3 features screenshot — 三大功能截图

[![npm version](https://img.shields.io/npm/v/dsh-3-features-screenshot)](https://www.npmjs.com/package/dsh-3-features-screenshot)
[![license](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![DSH](https://img.shields.io/badge/DSH-%E2%89%A5%200.2.2--rc.5-4B32C3)](https://github.com/deepseek-ai/deepseek-harness)

![Overview: the screenshot button in the composer, the picker over every monitor, the attached picture, and the Read text / Translate / Describe card](docs/overview.png)

## 中文说明

在输入框左边点「截图」（或按 `Ctrl+Shift+S`），在屏幕上拖出一块区域。松手后先弹出预览卡片，点「插入输入框」后这张图才会作为附件进入输入框；也可以重新截图或取消。输入框正上方浮出的卡片可以一键填入「识别文字 / 翻译 / 描述内容」的提示词——只填提示词，不会自动发送。

- 覆盖所有显示器，选区之外屏幕只是变暗，不会冻结画面；`Esc` 或右键取消，90 秒不操作会自动关闭。
- 截图按钮旁的齿轮打开「截图选项」：可切换「截图后先确认再插入」和「截图时自动隐藏 DSH」。前者默认开启；后者在 Windows 下会在选区前隐藏 DSH，选完或取消后恢复。
- Windows 下，当前生效的截图快捷键同时注册为系统全局快捷键，所以 DSH 最小化或隐藏到托盘后也能截图；双键和弦仍只在 DSH 窗口内生效。
- 预览卡片和已插入输入框后的卡片都有「复制图片」按钮：会把截图放进系统剪贴板，可直接粘贴到其他软件。从预览复制后卡片关闭。
- 在设置页、插件页等没有输入框的页面也能按快捷键截图，不会切换当前页面；这时的预览只提供「复制图片 / 重新截图 / 取消」。
- Windows 下选区脚本会在插件加载时预热并常驻，后续截图复用同一个 PowerShell 进程，省去每次启动和编译脚本的延迟。
- 快捷键和其他 DSH 命令一样，在 **设置 → 快捷键** 里改。
- 截图时如果助手还在回复，会先显示「正在插入截图…」，回复结束自动放进输入框；两分钟内放不进去会提示并放弃，不会重复插入。
- 图片只用本机的临时文件转交，不会上传到任何第三方。
- 安装：`dsh plugin --profile web add dsh-3-features-screenshot`（profile 不是 `web` 就换成你自己的），然后完整退出并重开一次应用。

需要 DeepSeek Harness `0.2.2-rc.5` 或更新版本（见 `package.json` 里的 `engines.dsh`），更旧的宿主会在安装时被拒绝，而不是装上一半坏掉。

## English

**One screenshot, three answers — a screenshot plugin for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH).**

Drag any rectangle on any monitor and a preview card shows it. Click **Insert into composer** to attach it, or **Retake** / **Discard** it. Then ask the model to **read its text**, **translate it**, or **describe the picture** — the three things you usually want from a screenshot, one click each.

### Why this one

- **Any size, any monitor.** One borderless layer covers the whole virtual screen; the rectangle you drag is the only thing captured. The desktop keeps running behind a light veil — nothing is frozen, and nothing is grabbed behind your back when you click.
- **Preview before insert.** A preview card offers **Insert into composer**, **Copy image**, **Retake**, and **Discard**; nothing reaches the composer until you confirm. Turn confirmation off from the gear if you prefer the old one-step flow. Copying from the preview closes it.
- **Get DSH out of the way.** On Windows, the optional **Hide DSH while capturing** setting hides the main window before the selection layer opens and restores it afterwards.
- **Global capture hotkey.** On Windows, the effective shortcut is also registered system-wide, so it still works while DSH is minimized or hidden to the tray. It follows **Settings → Shortcuts**; unbound shortcuts, conflicts, and two-key chords remain page-only.
- **Capture from anywhere.** Pressing the shortcut on a page without a composer (for example settings or plugins) opens the selection layer without changing that page; the preview then offers **Copy image**, **Retake**, and **Discard** only. An attached screenshot's card also has **Copy image**.
- **A warm Windows picker.** The PowerShell selection helper starts when the plugin loads and is reused, so later captures skip PowerShell startup and type compilation.
- **Three actions, zero auto-send.** A small card offers **Read text**, **Translate**, and **Describe**; each one only fills in the prompt. Edit it, or ignore the card and type your own question.
- **Never duplicates, never drops.** If the composer refuses files while a reply is still streaming, the shot is held and retried until the composer accepts it (up to two minutes), then reported instead of pasted twice or silently lost.
- **No extra runtime.** The Host half keeps one pre-warmed PowerShell selection process on Windows and calls the platform's own snipper on macOS and Linux. The optional window-control, clipboard, and global-hotkey helpers are also PowerShell; no native module, no bundled binary, no screenshot service.
- **Your own shortcut.** `Ctrl+Shift+S` (`⌘⇧S`) by default, rebound like any other DSH command in **Settings → Shortcuts**; on Windows a single-chord binding also works while DSH is minimized.

### Install

Requires DeepSeek Harness `0.2.2-rc.5` or newer (`engines.dsh` in `package.json`). The 1.2.x line was built and verified against that release; anything older is refused at install time rather than loaded half-working.

**From npm (recommended)** — no build step, no folder to keep around, and updates come from the version number:

```sh
dsh plugin --profile web add dsh-3-features-screenshot
```

Replace `web` with your host's own profile name if it is not `web`. Then quit and reopen DeepSeek Harness once: the Host half is loaded when the app starts, so the very first install needs a full restart; after that, edits to `client.js` reload live.

**From this repository** — pick this up when you want to change the code:

1. Clone this repository somewhere stable:

   ```sh
   git clone https://github.com/reiaaaaa/dsh-3-features-screenshot.git
   ```

2. In DeepSeek Harness open **Plugins → Add plugin** and pick the cloned directory.
3. Restart the app once, as above.

### Quick start

| Step | What happens |
| --- | --- |
| Click the screenshot button in the composer tool row (labeled **截图** in Chinese), or press `Ctrl+Shift+S` | A borderless selection layer covers every monitor |
| Drag a rectangle and release | Only that rectangle is captured; a preview card opens |
| `Esc` or a right-click | Cancels; nothing is attached |
| After 90 seconds without a pick | The overlay closes by itself |
| **Insert into composer** | The image is attached, plus a card with **Read text / Translate / Describe** |
| **Retake** / **Discard** | Opens the selection layer again / discards the shot |
| **Copy image** | Puts the PNG on the system clipboard and closes the preview |

The gear beside the screenshot button toggles **Confirm before inserting** and **Hide DSH while capturing**; both are on by default. The three card actions only write a prompt; edit it and send when you like. If the composer already has a draft, the prompt is inserted at the cursor instead of replacing it.
On pages without a composer (settings, plugins), the shortcut still opens the selection layer without leaving the page; the preview then offers only **Copy image**, **Retake**, and **Discard**.

### Features

#### Capture

- One selection layer across the whole virtual screen, so the rectangle can reach any window on any display.
- The screen dims slightly but keeps updating while you drag; the selected area stays fully visible.
- Unless you press **Copy image**, the clipboard is never touched on Windows.
- The image only travels as a local temporary file and, if you send it, as part of your message — never to a third-party service.

#### Preview, options, and global hotkey

- **Confirm before inserting** (on by default): a preview card offers **Insert into composer**, **Retake**, and **Discard**; the image reaches the composer only after **Insert into composer**.
- **Copy image**: puts the PNG on the system clipboard and closes the preview, so it can be pasted into another application. The attached screenshot's card has the same button and keeps the attachment in the composer.
- **Capture without a composer**: on pages such as settings and plugins the shortcut opens the selection layer without changing the page. Its preview offers **Copy image**, **Retake**, and **Discard**; insertion is offered only when a composer is available.
- **Hide DSH while capturing** (on by default on Windows): the DSH main window is hidden before the selection layer opens and restored after the selection or cancel. Turn it off when you want to capture DSH itself.
- **Warm Windows picker**: the PowerShell selection helper is started when the plugin loads and reused for later captures, avoiding PowerShell startup and compilation on every screenshot.
- **Global shortcut on Windows**: the effective screenshot binding is also registered with `RegisterHotKey`, so it still works while DSH is minimized or hidden to the tray. It follows **Settings → Shortcuts**. Unbound shortcuts, conflicting bindings, and two-key chords stay page-only; macOS and Linux keep the in-window shortcut only.

#### Ask the model about it

| Action | What it writes into the composer |
| --- | --- |
| **Read text** | Asks for the text in the screenshot, in reading order, original line breaks, no translation |
| **Translate** | Asks for a two-column markdown table (original \\| translation), one row per original line |
| **Describe** | Asks for a description of what the screenshot shows |

None of them sends. The three words are also ordinary questions — you can ignore the card and type "翻译一下这张图" yourself.

#### Change the shortcut

The plugin registers one command instead of hard-coding a key, so the binding lives in Harness's own shortcut settings:

1. Open **Settings → Shortcuts** (中文界面：**设置 → 快捷键**).
2. Find **Take a screenshot** — the row this plugin ships (中文界面显示为 **截取屏幕区域**).
3. Click the keycaps on the right, press the new combination, and confirm. `Esc` cancels; clearing the binding falls back to the default.
4. It applies immediately: hover the composer button and the tooltip shows the keys now in effect.

The default is `Ctrl+Shift+S` (`⌘⇧S` on macOS), checked against every other command for conflicts. Desktop and web keep separate bindings — desktop writes them to `keybindings.json` in the app's user data, web to the `dsh.keybindings.v1` browser key. On Windows, a single-chord effective binding is also registered as a system-wide shortcut, so minimizing or hiding DSH does not stop it; changing the binding in **Settings → Shortcuts** updates both paths.

### Platforms

| Platform | How the rectangle is picked |
| --- | --- |
| Windows | One pre-warmed PowerShell process draws a topmost form across the virtual screen, cuts the drag rectangle out of the veil, and copies that rectangle into a PNG. Clipboard untouched unless **Copy image** is used. |
| macOS | `screencapture -i -x -t png` — grant Screen Recording permission the first time |
| Linux | `maim -s`, `scrot -s`, `gnome-screenshot -a`, `spectacle -r`, or `import`, whichever is installed first |

### How it works

Two halves, no bundled native module:

- **Host** (`index.js` + `windows-script.js` + `windows-snipper-worker.js` + `window-control.js` + `windows-hotkey.js`) registers four authenticated routes on the DSH connection fetch registry: `GET /api/dsh-shot.snip` runs the selection and answers with the PNG, `GET /api/dsh-shot.events` long-polls global-hotkey presses, `POST /api/dsh-shot.hotkey` updates the effective shortcut binding, and `POST /api/dsh-shot.copy` puts a PNG on the system clipboard as a browser Clipboard API fallback. On Windows a pre-warmed PowerShell helper draws the selection and hides/restores the DSH main window; the Host also runs the `RegisterHotKey` helper.
- **Browser** (`client.js`) registers the trigger in `conversation.input.left` and the cards in `shell.overlay`, previews the capture when confirmation is enabled, copies the image to the system clipboard on request, and then hands the PNG to the composer by dispatching the same file-intake path a real paste uses. The shortcut is a `ctx.shortcuts` command, which is why rebinding comes for free.

The image never leaves the machine except as part of a message you send.

### FAQ

**The market says the plugin is incompatible.** Your DSH is older than `engines.dsh` (`>=0.2.2-rc.5`). Upgrade DeepSeek Harness and install again.

**DSH was updated and the plugin is now refused.** Uninstall and reinstall it once. If it is still refused, allow `dsh-3-features-screenshot@1.2.4` with the DSH plugin manager's version exemption.

**Nothing happens when I press the shortcut.** Check **Settings → Shortcuts** for a conflict, and make sure the app was restarted after the first install — the Host half only loads at startup.

**macOS asks for Screen Recording.** Grant it to DeepSeek Harness on first use; the permission is remembered.

**Linux capture does nothing.** At least one helper must be installed: `maim`, `scrot`, `gnome-screenshot`, `spectacle`, or ImageMagick's `import`.

**The Web edition ignores my key combination.** Browsers only expose some key combinations to pages; keep at least two modifiers including the primary one.

### Changelog

The full history, with a Chinese entry per release, lives in [CHANGELOG.md](CHANGELOG.md). Recent releases:

#### 1.2.4

- README puts the Chinese description first; the English text follows below.
- `package.json` description now names DeepSeek Harness (DSH) explicitly, and the keywords cover screen capture and the three desktop platforms, so npm search can find it.

#### 1.2.3

- The Translate action writes one short line instead of a paragraph: `翻译这张图里的文字（原文 | 译文，两列并排）。` The bracket is deliberate — the layout can only be asked for through the prompt, so dropping it turns the answer back into two stacked blocks.
- The English dictionary carries the same shape: `Translate the text in this screenshot (original | translation, two columns side by side).`

#### 1.2.2

- Translate now asks for a two-column markdown table (original | translation), one row per original line, instead of stacking the original above the translation.

#### 1.2.1

- `engines.dsh` is now `>=0.2.2-rc.5` instead of `>=0.2.0`, the release this line is built and verified against. No code change.

#### 1.2.0

- First npm release; `package.json` fixed to drop the npm scope and the private flag.

### Development

- `client.js` is a `window.__ModuleLoader__` module; `index.js` is a plain ESM Cordis plugin. No build step, no dependencies.
- `docs/DETAIL.md` is the page shown in the plugin's detail view; `locale/en.json` and `locale/zh.json` hold the metadata.
- Editing `client.js` hot-reloads the running app within a few seconds. Editing `index.js`, `windows-snipper-worker.js`, `clipboard.js`, `window-control.js`, `windows-hotkey.js`, or `windows-script.js` needs an app restart.
- The Windows script is generated: `windowsScript()` returns the PowerShell text, so the script can be parsed and checked without opening a capture.

## License

MIT — see [LICENSE](LICENSE).

---

Built with [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness): I described the behaviour, DSH wrote the code, and I tested every feature above myself.
