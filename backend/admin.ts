/**
 * CLI administration helper:
 *   npm run access:admin -- grant <username>
 *   npm run access:admin -- password <username> <password> [Display Name]
 */
import './env.ts'
import { PASSWORD_LOGIN_LIMITS } from '#shared/session.ts'
import { readConfig } from './config.ts'
import { createDatabase, migrate, transaction } from './db.ts'
import { ADMINISTRATOR, bindSystemRole, writeSystemRoles } from './access/roles.ts'
import { createAccounts } from './auth/accounts.ts'

const [command, username, arg3, arg4] = process.argv.slice(2)
if (!command || !username) {
  console.error('Usage:\n  npm run access:admin -- grant <username>\n  npm run access:admin -- password <username> <password> [name]')
  process.exit(1)
}

const config = readConfig()
const db = createDatabase(config.databaseUrl)
try {
  await migrate(db)
  await writeSystemRoles(db)
  const accounts = createAccounts(db)

  if (command === 'password') {
    if (!arg3 || arg3.length < PASSWORD_LOGIN_LIMITS.passwordMin) {
      console.error(`Password must be at least ${PASSWORD_LOGIN_LIMITS.passwordMin} characters.`)
      process.exit(1)
    }
    const res = await accounts.setPassword({ username, password: arg3, ...(arg4 && { name: arg4 }) })
    console.log(`Password updated for ${res.loginUsername} (userId=${res.id}, created=${res.created})`)
  } else if (command === 'grant') {
    await transaction(db, async client => {
      const { rows: [user] } = await client.query<{ id: string }>('SELECT id FROM users WHERE lower(username) = lower($1)', [username])
      if (!user) throw new Error(`User "${username}" not found`)
      for (const grant of ADMINISTRATOR) {
        await bindSystemRole(client, { type: 'user', id: user.id }, grant.role, grant.place)
      }
      console.log(`Granted full administrator bindings to ${username} (${user.id})`)
    })
  } else {
    console.error(`Unknown command: ${command}`)
    process.exit(1)
  }
} finally {
  await db.end()
}
