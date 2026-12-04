import { runner } from 'node-pg-migrate'
import { fileURLToPath } from 'node:url'

if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required')
await runner({
  databaseUrl: process.env.DATABASE_URL,
  dir: fileURLToPath(new URL('../db/migrations/', import.meta.url)),
  migrationsTable: 'app_migrations',
  direction: 'up',
  verbose: false,
})
