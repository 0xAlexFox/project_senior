export function createFakeTelegram() {
  if (process.env.NODE_ENV !== 'test')
    throw new Error('Fake Telegram is allowed only in tests')
  return {
    kind: 'FAKE_TELEGRAM_TEST_ONLY',
    messages: [],
    async sendMessage(chatId, text, options = {}) {
      this.messages.push({ chatId, text, options })
      return { delivered: true }
    },
    async answerCallbackQuery() {
      return { delivered: true }
    },
  }
}

export function createTelegramBot(token) {
  if (!token || typeof token !== 'string')
    throw new Error('TELEGRAM_BOT_TOKEN is required')
  async function call(method, body) {
    const response = await fetch(
      `https://api.telegram.org/bot${token}/${method}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(5_000),
      },
    )
    if (!response.ok) throw new Error('Telegram request failed')
    const result = await response.json()
    if (!result.ok) throw new Error('Telegram request failed')
    return result.result
  }
  return {
    kind: 'TELEGRAM_BOT_API',
    sendMessage(chatId, text, options = {}) {
      return call('sendMessage', { chat_id: chatId, text, ...options })
    },
    answerCallbackQuery(callbackId) {
      return call('answerCallbackQuery', { callback_query_id: callbackId })
    },
  }
}
