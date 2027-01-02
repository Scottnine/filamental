// Filamental MCP Server — newProject.ts
// A new project for the user, made by the app itself.
//
// Where projects go, the user's list of them, who owns one and the index are all the app's,
// so this server only asks: it leaves the name in the app's settings folder and opens
// Filamental, which looks there whenever it is opened, running already or not
// (`take_new_project_request` in src-tauri/src/cmd/vault.rs).

import { spawn } from 'child_process'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js'
import { appConfigDir } from './paths.js'

/** A path the app has left in its settings folder: the open project's, or its own. */
function readPath(configDir: string, file: string): string | null {
  try { return readFileSync(join(configDir, file), 'utf-8').trim() || null } catch { return null }
}

export function readActiveProject(configDir: string = appConfigDir()): string | null {
  return readPath(configDir, 'active-vault')
}

/** Opened by the system rather than by us, so it doesn't close when the AI app does. */
function openApp(app: string): void {
  const [command, ...args] =
    process.platform === 'win32'  ? ['explorer.exe', app] :
    process.platform === 'darwin' ? ['open', '-n', '-b', 'com.filamental.app'] : [app]
  spawn(command, args, { detached: true, stdio: 'ignore' })
    .on('error', () => { /* the wait below says whether it worked */ })
    .unref()
}

/** Asks Filamental for a project called `name`, and returns its folder once it is open there. */
export async function requestProject(
  name: string,
  { configDir = appConfigDir(), open = openApp, waitMs = 45_000 } = {},
): Promise<string> {
  const wanted = name.trim()
  if (!wanted || wanted.length > 80) throw new McpError(ErrorCode.InvalidParams, 'name must be 1 to 80 characters')

  // Filamental 0.5.28 is the first to leave its own path, and the first to look for a request.
  const app = readPath(configDir, 'app-path')
  if (!app) {
    throw new McpError(ErrorCode.InvalidRequest,
      'This needs Filamental 0.5.28 or newer, opened at least once. Ask the user to update it, or to make the project in Filamental themselves and leave it open.')
  }

  const before = readActiveProject(configDir)
  const request = join(configDir, 'new-project.json')
  try {
    writeFileSync(request, JSON.stringify({ name: wanted, at: Math.floor(Date.now() / 1000) }), 'utf-8')
    open(app)
    for (const end = Date.now() + waitMs; Date.now() < end;) {
      await new Promise((done) => setTimeout(done, 250))
      const now = readActiveProject(configDir)
      // Taken, and another project open: the one the app has just made.
      if (!existsSync(request) && now && now !== before) return now
    }
  } finally {
    rmSync(request, { force: true })
  }
  throw new McpError(ErrorCode.InternalError,
    'Filamental did not answer, so no project was confirmed. Ask the user whether Filamental is open and shows the new project before trying again.')
}
