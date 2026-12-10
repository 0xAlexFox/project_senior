import { expect, test } from '@playwright/test'

test('real mode: one-time key and private library actions', async ({
  page,
}) => {
  test.skip(process.env.VITE_REAL_API !== '1', 'Requires VITE_REAL_API=1')
  const id = '123e4567-e89b-42d3-a456-426614174000'
  const secret = 'cvk_TESTPUBLIC12.' + 'x'.repeat(43)
  const file = {
    id,
    fileName: 'conversion-test.png',
    format: 'png',
    sizeBytes: 4,
    createdAt: new Date().toISOString(),
    source: 'api',
  }
  let active = false
  let deleted = false
  const calls = []
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route(/\/api\/(?:auth|app)\//, async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    calls.push(`${request.method()} ${path}`)
    const user = {
      id: 'test-user',
      login: 'student',
      displayName: 'Студент',
      timeZone: 'Europe/Moscow',
      version: 1,
    }
    let status = 200
    let body = {}
    if (path === '/api/auth/session')
      body = { authenticated: true, csrfToken: 'test-csrf', user }
    else if (path === '/api/app/profile') body = user
    else if (path === '/api/app/settings')
      body = { saveNewResults: false, version: 1 }
    else if (path === '/api/auth/reauth') status = 204
    else if (path === '/api/app/api-key' && request.method() === 'GET')
      body = {
        status: active ? 'active' : 'none',
        mask: active ? 'cvk_TEST…xxxx' : null,
        createdAt: active ? new Date().toISOString() : null,
        lastUsedAt: null,
      }
    else if (path === '/api/app/api-key' && request.method() === 'POST') {
      active = true
      status = 201
      body = {
        key: {
          status: 'active',
          mask: 'cvk_TEST…xxxx',
          createdAt: new Date().toISOString(),
          lastUsedAt: null,
        },
        secret,
      }
    } else if (path === '/api/app/files' || path === '/api/app/files/search')
      body = {
        items: deleted ? [] : [file],
        total: deleted ? 0 : 1,
        page: 1,
        pageSize: 20,
        quota: {
          usedFiles: deleted ? 0 : 1,
          usedBytes: deleted ? 0 : 4,
          reservedFiles: 0,
          reservedBytes: 0,
          maxFiles: 100,
          maxBytes: 500 * 1024 * 1024,
        },
      }
    else if (path === `/api/app/files/${id}/file`)
      return route.fulfill({
        status: 200,
        contentType: 'image/png',
        body: Buffer.from([137, 80, 78, 71]),
      })
    else if (path === `/api/app/files/${id}` && request.method() === 'DELETE') {
      deleted = true
      status = 204
    } else
      throw new Error(`Unexpected API request: ${request.method()} ${path}`)
    return route.fulfill({
      status,
      contentType: 'application/json',
      body: status === 204 ? '' : JSON.stringify(body),
    })
  })
  await page.goto('/account/api-key')
  await page.getByRole('button', { name: 'Выпустить ключ' }).first().click()
  await page
    .locator('#key-action-password')
    .fill('valid synthetic password 123')
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Выпустить ключ' })
    .click()
  await expect(page.getByText(secret)).toBeVisible()
  await page.reload()
  await expect(page.getByText(secret)).toHaveCount(0)
  await expect(page.getByText('cvk_TEST…xxxx')).toBeVisible()
  await page.goto('/account/files')
  await expect(
    page.getByRole('rowheader', { name: file.fileName }),
  ).toBeVisible()
  const downloading = page.waitForEvent('download')
  await page.getByRole('button', { name: `Скачать ${file.fileName}` }).click()
  expect((await downloading).suggestedFilename()).toBe(file.fileName)
  await page.getByRole('button', { name: `Удалить ${file.fileName}` }).click()
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Удалить файл' })
    .click()
  await expect(
    page.getByRole('rowheader', { name: file.fileName }),
  ).toHaveCount(0)
  expect(calls).toContain('POST /api/app/api-key')
  expect(calls).toContain(`DELETE /api/app/files/${id}`)
  expect(errors).toEqual([])
})
