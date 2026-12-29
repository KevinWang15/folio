export const HELP = `Folio Linux  ·  command reference

  ls /spaces             List your spaces
  cd /spaces/<space>     Enter a space; each page is a .md file
  less <page>.md         Read a page a screen at a time
  cat <page>.md          Print a page's Markdown
  open <page>            Read a page and go to its folder
  browse [filter]        Pick a page with the keyboard, Enter to read it
  recent                 Pages you opened lately
  search <words>         Search your pages
  vim <page>.md          Edit a page in Vim; :w saves it to Folio
  vim /tmp/notes.txt     Edit a temporary file
  star / unstar [page]   Add a page to your favorites, or take it out
  ls ~/favorites         Your favorite pages
  login / logout         Sign in or out
  account                Show who you are signed in as
  refresh                Read Folio again

  pwd   cd   ls   tree   find   cat   head   tail   less   more
  grep  sed  awk  sort   uniq   cut   wc     tr     jq     xargs
  echo  printf   touch   mkdir  cp    mv     rm     chmod  bash

  man <command>          Read help for a command
  history                List commands from this session
  keys                   Show keyboard shortcuts
  color <name>           default, green, amber or gray
  clear                  Clear the screen
  reboot                 Start over with a fresh filesystem

Try  grep -ril roadmap /spaces | less
     ls /spaces/*/ | wc -l
     less ~/README.md
`

export const ACCOUNT = `Folio  ·  account and favorites

  login                 Open Folio's sign-in page, coming back here after
  account               Show your name, username and email
  logout                Sign out
  star                  Add the page whose folder you are in to your favorites
  star welcome.md       Add a page by its file
  unstar PAGE           Take a page out of your favorites
  ls ~/favorites        List your favorites as links to their files

Type login, logout, star and unstar directly at the prompt; scripts cannot run them.
Never type a password into this terminal. Folio's sign-in page asks for it.
`

export const EDITOR = `vim, vi, view  ·  edit files in Vim

  vim welcome.md        Edit a page. :w saves it to Folio; :q quits
  vim ~/notes.txt       Edit a temporary file in ~ or /tmp
  view welcome.md       Read a file in Vim without changing it

A page's file starts with its title as a heading: change that line to rename
the page. If someone changes the page in Folio while you edit, :w refuses;
quit with :q! and open it again.

Other files are read-only; write a copy with :w /tmp/NAME.
Vim is vim.wasm (Vim 8.2) and needs a browser with SharedArrayBuffer, such
as Chrome, Edge or Firefox.
`

export const KEYS = `Line editing
  Tab             Complete command or path
  Up / Down       Browse history and restore your draft
  Ctrl+R          Search history, repeat for earlier matches
  Right / Enter   Edit / run a history match (Esc cancels)
  Ctrl+A / E      Beginning / end of line
  Ctrl+B / F      One character back / forward
  Ctrl+U / K      Delete to beginning / end
  Ctrl+W          Delete previous word
  Ctrl+L          Clear screen
  Ctrl+C          Cancel job or input if nothing is selected
  Ctrl+D          Delete character or end an empty session
  F1 / F2 / F3    Help / ls / browse
  F4 / F5         Recent pages / favorites
  F10             Search your pages

Clipboard
  Drag            Copy selected text on release
  Double / triple click    Copy word / line
  Ctrl+C          Copy selection (also Ctrl+Shift+C or Ctrl+Insert)
  Ctrl+V          Paste (also Ctrl+Shift+V or Shift+Insert)
  Cmd+C / Cmd+V   Copy / paste on macOS
  Middle click    Paste the Linux primary selection

browse
  Up / Down       Move                     Type to filter
  PgUp / PgDn     Page                     Enter to read
  Esc or :q       Return to the shell

less
  Space / b       Forward / back one page
  j / k           Next / previous line
  g / G           First / last page
  /word Enter     Find text
  n / N           Next / previous match
  q               Restore the previous screen
`

export const README = `# Folio Linux

This browser session uses just-bash and xterm.js. Shell commands run in
memory. No host shell, SSH session or external network tools are connected.

## Read your pages

  cd /spaces
  ls
  cd company-handbook
  less welcome-to-folio-quick-start-guide.md

Each space is a folder and each page a Markdown file. A page with subpages
also has a folder of the same name. "open" reads a page and "browse" finds
one with the keyboard. "cd" returns home.

## Edit a page

  vim welcome-to-folio-quick-start-guide.md

:w saves the page to Folio and :q goes back to the shell. The first line,
the title, renames the page when you change it.

## Copy and paste

Drag over terminal text to copy it. Double-click a word or triple-click
a line. If your browser blocks automatic copy, use Ctrl+C or Cmd+C.
Paste with Ctrl+V, Ctrl+Shift+V, Shift+Insert or Cmd+V.
Pasted lines join with spaces. Edit the command and press Enter to run.
In less or browse, press / or type before pasting a search.

## Other folders

  /recent      Pages you opened lately
  /favorites   Your favorites (star and unstar change them)

Folio's folders are read-only. Run refresh to read them again.

## Work with files

  grep -ril roadmap /spaces > /tmp/roadmap.txt
  less /tmp/roadmap.txt

Files in ~ and /tmp disappear when you reload or run reboot.

## Folio without the terminal

To use Folio's own pages, such as settings, or to turn this plugin off,
open /plugins?safeMode=1 in the browser.
`
