import {
  createHash,
  createHmac,
  randomBytes,
  randomInt,
  timingSafeEqual,
} from 'node:crypto'
import argon2 from 'argon2'

const COMMON_PASSWORDS = new Set([
  'password123456789',
  'passwordpassword',
  'qwerty1234567890',
  '123456789012345',
  '1234567890123456',
  '12345678901234567890',
  'letmein123456789',
  'iloveyou12345678',
  'administrator123',
  'adminadminadmin',
  'welcome123456789',
  'password123456',
  'correcthorsebatterystaple',
])

export function normalizeLogin(value) {
  if (typeof value !== 'string' || !/^[a-z0-9_]{3,32}$/i.test(value))
    return null
  return value.toLowerCase()
}

export function validDisplayName(value) {
  if (typeof value !== 'string') return null
  const name = value.trim()
  const length = [...name].length
  return length >= 1 && length <= 80 ? name : null
}

export function validPassword(value) {
  if (typeof value !== 'string') return false
  const length = [...value].length
  return (
    length >= 15 && length <= 128 && !COMMON_PASSWORDS.has(value.toLowerCase())
  )
}

export function validTimeZone(value) {
  if (typeof value !== 'string' || value.length > 100) return false
  try {
    new Intl.DateTimeFormat('en', { timeZone: value })
    return true
  } catch {
    return false
  }
}

export async function hashPassword(value) {
  return argon2.hash(value, { type: argon2.argon2id })
}

export async function verifyPassword(hash, value) {
  return argon2.verify(hash, value)
}

export function randomToken(bytes = 32) {
  return randomBytes(bytes).toString('base64url')
}

export function tokenHash(value) {
  return createHash('sha256').update(value).digest()
}

export function secretMac(secret, purpose, value) {
  return createHmac('sha256', secret)
    .update(purpose)
    .update('\0')
    .update(value)
    .digest('base64url')
}

export function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}

export function newRecoveryCodes() {
  return Array.from({ length: 8 }, () => randomBytes(16).toString('hex'))
}

export function recoveryCodeHash(secret, code) {
  return tokenHash(`${secret}:${code.toLowerCase()}`)
}

export function newTelegramCode() {
  return String(randomInt(100_000_000)).padStart(8, '0')
}
