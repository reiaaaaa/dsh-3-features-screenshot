/**
 * Minimal Windows clipboard helper for PNG screenshots.
 *
 * The browser tries the async Clipboard API first. This Host-side script is the
 * fallback for environments where that API is unavailable or refuses image
 * writes. It runs on an STA thread because Windows Forms clipboard access
 * requires one.
 */
const escapeSingleQuotes = (value) => value.replaceAll("'", "''")

/**
 * Build the PowerShell script that places one PNG file on the clipboard.
 * @param imagePath - absolute path of the PNG to copy.
 * @returns PowerShell script text.
 */
export function clipboardScript(imagePath) {
  return [
    "$ErrorActionPreference = 'Stop'",
    "$ProgressPreference = 'SilentlyContinue'",
    'Add-Type -AssemblyName System.Windows.Forms',
    'Add-Type -AssemblyName System.Drawing',
    `$image = [System.Drawing.Image]::FromFile('${escapeSingleQuotes(imagePath)}')`,
    'try { [System.Windows.Forms.Clipboard]::SetImage($image) } finally { $image.Dispose() }',
  ].join('\n')
}
