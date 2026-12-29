import { VimWasm, checkBrowserCompatibility } from '../vendor/vimwasm.js'

// Settings for every session, read after the file opens (vim -S). Writes go back through :export, which
// hands the written file to onFileExport. Pages come from other people, so their modelines are ignored.
const SESSION = `set nomodeline
set guifont=JetBrains\\ Mono:h15
colorscheme onedark
autocmd BufWritePost * silent export
`

/** Why Vim can't run in this browser, or null when it can. */
export function vimUnavailable() {
  if (!self.crossOriginIsolated) return 'Vim needs a cross-origin isolated page, which this browser does not offer here.'
  return checkBrowserCompatibility() ?? null
}

// Vim's worker loads vim.wasm and vim.data by name; point both at the plugin's copies.
async function workerScript(assets) {
  const urls = { 'vim.wasm': assets.url('vendor/vim/vim.wasm'), 'vim.data': assets.url('vendor/vim/vim.data') }
  const source = await (await fetch(assets.url('vendor/vim/vim.js'))).text()
  const prelude = `self.Module = { locateFile: name => (${JSON.stringify(urls)})[name] ?? name };\n`
  return URL.createObjectURL(new Blob([prelude, source], { type: 'text/javascript' }))
}

/**
 * Vim, full screen over `root`, editing `text` as /folio/<name>. Each :w calls `save(text)`; whatever it
 * returns is shown in Vim's message line, and a thrown error as an error. Resolves when Vim quits.
 */
export async function editInVim({ root, assets, name, text, readonly, save }) {
  const overlay = document.createElement('div')
  overlay.className = 'lt-vim'
  const canvas = document.createElement('canvas')
  canvas.className = 'lt-vim__screen'
  const input = document.createElement('input')
  input.className = 'lt-vim__input'
  input.autocomplete = 'off'
  input.setAttribute('aria-label', `Vim editing ${name}`)
  overlay.append(canvas, input)
  // Clicks stay in Vim; the terminal underneath would take the keyboard back.
  for (const type of ['click', 'pointerdown', 'mousedown']) overlay.addEventListener(type, event => event.stopPropagation())
  root.append(overlay)

  const script = await workerScript(assets)
  const path = `/folio/${name}`
  try {
    await new Promise((resolve, reject) => {
      const vim = new VimWasm({ canvas, input, workerScriptPath: script })
      const decoder = new TextDecoder()
      // Messages go through Vim's own :echo, so they stay on its message line after the write.
      const say = (message, highlight = 'None') =>
        vim.cmdline(`echohl ${highlight} | echo ${JSON.stringify(message)} | echohl None`).catch(() => undefined)
      vim.onFileExport = async (fullpath, contents) => {
        if (fullpath !== path) return say(`Only ${name} saves back. Other files stay in this Vim session.`, 'WarningMsg')
        try {
          const message = await save(decoder.decode(contents))
          if (message) await say(message)
        } catch (error) {
          await say(error.message, 'ErrorMsg')
        }
      }
      vim.readClipboard = () => navigator.clipboard.readText()
      vim.onWriteClipboard = text => navigator.clipboard.writeText(text).catch(() => undefined)
      vim.onVimInit = () => input.focus()
      vim.onVimExit = resolve
      vim.onError = reject
      vim.start({
        dirs: ['/folio'],
        files: { [path]: text, '/folio/.session.vim': SESSION },
        cmdArgs: [...(readonly ? ['-R'] : []), '-S', '/folio/.session.vim', path],
      })
    })
  } finally {
    overlay.remove()
    URL.revokeObjectURL(script)
  }
}
