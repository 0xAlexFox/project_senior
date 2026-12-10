import { reactive } from 'vue'

export const real = reactive({
  enabled: import.meta.env.VITE_REAL_API === '1',
  viewer: false,
  checked: false,
  user: null,
  csrfToken: '',
  resetUntil: null,
  challengeId: null,
  codesConfirmed: false,
  codeCount: 0,
  codesGeneration: null,
  settingsVersion: null,
  saveToProfile: false,
  telegram: {
    status: 'disconnected',
    challengeId: null,
    telegramUserId: null,
    deepLink: null,
    expiresAt: null,
  },
})

async function request(
  path,
  { method = 'GET', body, headers = {}, signal } = {},
) {
  if (method !== 'GET' && !real.csrfToken) await realApi.session({ signal })
  let response
  try {
    response = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: {
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(method === 'GET' ? {} : { 'x-csrf-token': real.csrfToken }),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    })
  } catch {
    throw new Error('Сервер недоступен. Повторите позже.')
  }
  const data = response.status === 204 ? null : await response.json()
  if (!response.ok) {
    const error = new Error(
      data?.error?.message ?? 'Не удалось выполнить запрос.',
    )
    error.code = data?.error?.code ?? `HTTP_${response.status}`
    error.retryAfter = Number(response.headers.get('retry-after')) || null
    throw error
  }
  return data
}

export const realApi = {
  async session(options = {}) {
    const data = await request('/api/auth/session', options)
    real.checked = true
    real.viewer = data.authenticated
    real.user = data.user ?? null
    real.csrfToken = data.csrfToken
    real.codesConfirmed = data.recoveryCodesConfirmed ?? false
    real.codeCount = data.recoveryCodeCount ?? 0
    return data
  },
  async signIn(login, password, options = {}) {
    const data = await request('/api/auth/login', {
      method: 'POST',
      body: { login, password },
      ...options,
    })
    real.viewer = true
    real.user = data.user
    return data
  },
  async signOut(options = {}) {
    await request('/api/auth/logout', { method: 'POST', ...options })
    real.viewer = false
    real.user = null
    real.csrfToken = ''
  },
  async register(login, displayName, password, options = {}) {
    const data = await request('/api/auth/register', {
      method: 'POST',
      body: { login, displayName, password },
      ...options,
    })
    real.viewer = true
    real.user = data.user
    real.codesConfirmed = false
    real.codeCount = data.initialRecoveryCodes.length
    real.codesGeneration = data.recoveryCodesGeneration
    return { recoveryCodes: data.initialRecoveryCodes }
  },
  async requestRecovery(login, options = {}) {
    const data = await request('/api/auth/recovery/start', {
      method: 'POST',
      body: { login },
      ...options,
    })
    real.challengeId = data.challengeId
    return {
      ...data,
      expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
      retryAfter: 2,
    }
  },
  async verifyRecovery(code, options = {}) {
    const data = await request('/api/auth/recovery/verify', {
      method: 'POST',
      body: { challengeId: real.challengeId, code },
      ...options,
    })
    real.resetUntil = Date.now() + data.resetExpiresInSeconds * 1000
    return data
  },
  async verifyBackup(login, recoveryCode, options = {}) {
    const data = await request('/api/auth/recovery/verify', {
      method: 'POST',
      body: { login, recoveryCode },
      ...options,
    })
    real.resetUntil = Date.now() + data.resetExpiresInSeconds * 1000
    return data
  },
  async checkReset(options = {}) {
    const data = await request('/api/auth/password/reset', options)
    real.resetUntil = data.valid ? Date.now() + 10 * 60_000 : null
    return data.valid
  },
  async resetPassword(newPassword, confirmation, options = {}) {
    await request('/api/auth/password/reset', {
      method: 'POST',
      body: { newPassword, confirmation },
      ...options,
    })
    real.viewer = false
    real.user = null
    real.resetUntil = null
  },
  async reauth(password, options = {}) {
    return request('/api/auth/reauth', {
      method: 'POST',
      body: { password },
      ...options,
    })
  },
  async profile(options = {}) {
    return request('/api/app/profile', options)
  },
  async updateProfile(profile, version, options = {}) {
    const data = await request('/api/app/profile', {
      method: 'PATCH',
      body: profile,
      headers: { 'if-match': `"${version}"` },
      ...options,
    })
    real.user = data
    return data
  },
  async settings(options = {}) {
    const data = await request('/api/app/settings', options)
    real.settingsVersion = data.version
    real.saveToProfile = data.saveNewResults
    return data
  },
  async updateSaving(value, _version, options = {}) {
    if (!real.settingsVersion) await realApi.settings(options)
    const data = await request('/api/app/settings', {
      method: 'PATCH',
      body: { saveNewResults: value },
      headers: { 'if-match': `"${real.settingsVersion}"` },
      ...options,
    })
    real.settingsVersion = data.version
    real.saveToProfile = data.saveNewResults
    return realApi.accountProfile(options)
  },
  async createConversion(
    file,
    conversion,
    key,
    save,
    { signal, onProgress } = {},
  ) {
    if (!real.csrfToken) await realApi.session({ signal })
    const body = new FormData()
    body.append('file', file)
    body.append('conversion', conversion)
    if (save !== null) body.append('save_to_profile', String(save))
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest()
      xhr.open('POST', '/api/app/conversions')
      xhr.withCredentials = true
      xhr.timeout = 120_000
      xhr.setRequestHeader('x-csrf-token', real.csrfToken)
      xhr.setRequestHeader('idempotency-key', key)
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable) onProgress?.(event.loaded, event.total)
      }
      xhr.onerror = () =>
        reject(new Error('Сервер недоступен. Повторите позже.'))
      xhr.ontimeout = () => reject(new Error('Время загрузки истекло.'))
      xhr.onabort = () =>
        reject(new DOMException('Передача прервана.', 'AbortError'))
      xhr.onload = () => {
        let data
        try {
          data = JSON.parse(xhr.responseText)
        } catch {
          data = null
        }
        if (xhr.status === 200 || xhr.status === 202) return resolve(data)
        const error = new Error(
          data?.error?.message ?? 'Не удалось отправить файл.',
        )
        error.code = data?.error?.code ?? `HTTP_${xhr.status}`
        error.retryAfter = Number(xhr.getResponseHeader('retry-after')) || null
        reject(error)
      }
      if (signal?.aborted) return xhr.abort()
      signal?.addEventListener('abort', () => xhr.abort(), { once: true })
      xhr.send(body)
    })
  },
  async formats(options = {}) {
    return request('/api/app/formats', options)
  },
  async conversion(id, options = {}) {
    return request(`/api/app/conversions/${encodeURIComponent(id)}`, options)
  },
  async activeConversions(options = {}) {
    return (await request('/api/app/conversions', options)).jobs
  },
  async cancelConversion(id, options = {}) {
    return request(`/api/app/conversions/${encodeURIComponent(id)}/cancel`, {
      method: 'POST',
      ...options,
    })
  },
  async conversionDownload(id, options = {}) {
    const response = await fetch(
      `/api/app/conversions/${encodeURIComponent(id)}/file`,
      {
        credentials: 'same-origin',
        signal: options.signal,
      },
    )
    if (!response.ok) {
      const data = await response.json().catch(() => null)
      const error = new Error(data?.error?.message ?? 'Файл недоступен.')
      error.code = data?.error?.code ?? `HTTP_${response.status}`
      throw error
    }
    return response.blob()
  },
  async searchFiles(criteria, options = {}) {
    const query = new URLSearchParams()
    if (criteria.page > 1) query.set('page', String(criteria.page))
    if (criteria.format) query.set('format', criteria.format)
    if (criteria.source) query.set('source', criteria.source)
    if (criteria.sort === 'oldest') query.set('sort', 'oldest')
    return request(`/api/app/files/search?${query}`, {
      method: 'POST',
      body: { query: criteria.query || '' },
      ...options,
    })
  },
  async files(options = {}) {
    return request('/api/app/files', options)
  },
  async deleteFile(id, options = {}) {
    return request(`/api/app/files/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      ...options,
    })
  },
  async fileDownload(id, options = {}) {
    const response = await fetch(
      `/api/app/files/${encodeURIComponent(id)}/file`,
      { credentials: 'same-origin', signal: options.signal },
    )
    if (!response.ok) {
      const data = await response.json().catch(() => null)
      const error = new Error(data?.error?.message ?? 'Файл недоступен.')
      error.code = data?.error?.code ?? `HTTP_${response.status}`
      throw error
    }
    return response.blob()
  },
  async key(options = {}) {
    return request('/api/app/api-key', options)
  },
  async createKey(options = {}) {
    return request('/api/app/api-key', { method: 'POST', ...options })
  },
  async revokeKey(options = {}) {
    return request('/api/app/api-key', { method: 'DELETE', ...options })
  },
  async accountProfile(options = {}) {
    const [profile, settings] = await Promise.all([
      realApi.profile(options),
      realApi.settings(options),
    ])
    return {
      ...profile,
      saveToProfile: settings.saveNewResults,
    }
  },
  async changePassword(currentPassword, newPassword, options = {}) {
    await request('/api/app/password', {
      method: 'POST',
      body: { currentPassword, newPassword },
      ...options,
    })
  },
  async regenerateCodes(options = {}) {
    const data = await request('/api/app/recovery-codes', {
      method: 'POST',
      ...options,
    })
    real.codesConfirmed = false
    real.codeCount = data.recoveryCodes.length
    real.codesGeneration = data.recoveryCodesGeneration
    return data
  },
  async confirmCodes(options = {}) {
    await request('/api/app/recovery-codes/confirm', {
      method: 'POST',
      body: { generation: real.codesGeneration },
      ...options,
    })
    real.codesConfirmed = true
    real.codesGeneration = null
  },
  async telegramStatus(options = {}) {
    const data = await request('/api/app/telegram', options)
    if (real.telegram.status !== 'pending')
      real.telegram.status = data.linked ? 'connected' : 'disconnected'
    return data
  },
  async startTelegram(options = {}) {
    const data = await request('/api/app/telegram/link', {
      method: 'POST',
      ...options,
    })
    real.telegram = {
      status: 'pending',
      previousConnected: real.telegram.status === 'connected',
      challengeId: data.challengeId,
      telegramUserId: null,
      deepLink: data.deepLink,
      expiresAt: Date.now() + data.expiresInSeconds * 1000,
    }
    return data
  },
  async pendingTelegram(options = {}) {
    if (!real.telegram.challengeId) return null
    const data = await request(
      `/api/app/telegram/pending?challengeId=${encodeURIComponent(real.telegram.challengeId)}`,
      options,
    )
    real.telegram.telegramUserId = data.telegramUserId
    return data
  },
  async confirmTelegram(options = {}) {
    const pending = await realApi.pendingTelegram(options)
    if (!pending?.botConfirmed || !pending.telegramUserId)
      throw new Error('Сначала подтвердите подключение в Telegram.')
    const data = await request('/api/app/telegram/confirm', {
      method: 'POST',
      body: {
        challengeId: real.telegram.challengeId,
        telegramUserId: pending.telegramUserId,
      },
      ...options,
    })
    if (data.linked) real.telegram.status = 'connected'
    return data
  },
  async cancelTelegram(options = {}) {
    await request('/api/app/telegram/link', { method: 'DELETE', ...options })
    real.telegram.status = real.telegram.previousConnected
      ? 'connected'
      : 'disconnected'
  },
  async disconnectTelegram(options = {}) {
    await request('/api/app/telegram', { method: 'DELETE', ...options })
    real.telegram.status = 'disconnected'
  },
  async deleteAccount(options = {}) {
    await request('/api/app/account', {
      method: 'DELETE',
      body: { confirmation: 'DELETE' },
      ...options,
    })
    real.viewer = false
    real.user = null
  },
  async activeJobs() {
    return []
  },
}
