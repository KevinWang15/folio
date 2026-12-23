import { existsSync } from 'node:fs'

// Load .env from the working directory when present; existing environment variables take precedence.
if (existsSync('.env')) process.loadEnvFile()
