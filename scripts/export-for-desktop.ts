// Writes what the desktop app (desktop/) reads of the site's definitions. Run `npm run desktop:export` after
// changing them; tests/desktop-exports.test.ts fails while a copy is stale.
// - desktop/{native,shell}/src/site-paths.json: which paths of the host are Folio's pages and files
//   (shared/sitePaths.ts), and where signing in starts.
// - desktop/native/src/ask/spec.json: Ask AI's system prompt and read tools (shared/askSpec.ts), for the
//   search box's native engine. The schemas are the JSON Schema the site's engine sends its model.
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { zodSchema } from 'ai'
import { ASK_READ_TOOLS, askSystemPrompt, type AskToolSpec } from '../shared/askSpec.ts'
import { SIGN_IN_PATH } from '../shared/session.ts'
import { FILE_SEGMENTS, PAGE_SEGMENTS } from '../shared/sitePaths.ts'

const root = new URL('..', import.meta.url).pathname

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`

/** Each copy's path under the repository, and the text it should hold. */
export async function desktopExports(): Promise<Record<string, string>> {
  const sitePaths = json({ pages: PAGE_SEGMENTS, files: FILE_SEGMENTS, signIn: SIGN_IN_PATH })
  const tools = await Promise.all(ASK_READ_TOOLS.map(async (spec: AskToolSpec) => ({
    name: spec.name,
    description: spec.description,
    inputSchema: await zodSchema(spec.input).jsonSchema,
  })))
  return {
    'desktop/native/src/site-paths.json': sitePaths,
    'desktop/shell/src/site-paths.json': sitePaths,
    'desktop/native/src/ask/spec.json': json({ systemPrompt: askSystemPrompt('desktop'), tools }),
  }
}

if (import.meta.main) {
  for (const [path, text] of Object.entries(await desktopExports())) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
    console.log(path)
  }
}
