export function createFakeTelegram() {
  if (process.env.NODE_ENV !== 'test')
    throw new Error('Fake Telegram is allowed only in tests')
  return {
    kind: 'FAKE_TELEGRAM_TEST_ONLY',
    async send() {
      return { delivered: false }
    },
  }
}
