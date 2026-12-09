import { expect, test } from '@playwright/test'
import { readFile } from 'node:fs/promises'

test('real mode sends multipart, restores status and downloads its result', async ({
  page,
}) => {
  test.skip(process.env.VITE_REAL_API !== '1', 'Requires VITE_REAL_API=1')
  const png = await readFile('tests/fixtures/task-00/gradient.png')
  const id = '123e4567-e89b-42d3-a456-426614174000'
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  let uploaded = false
  let polls = 0
  const user = {
    id: 'test-user',
    login: 'student',
    displayName: 'Студент',
    timeZone: 'Europe/Moscow',
  }
  const job = (status) => ({
    id,
    conversion: 'jpg_to_png',
    source: 'web',
    status,
    stage: status === 'succeeded' ? 'completed' : 'queued',
    attempts: status === 'succeeded' ? 1 : 0,
    saveToProfile: false,
    createdAt: new Date().toISOString(),
    finishedAt: status === 'succeeded' ? new Date().toISOString() : null,
    warnings: [],
    error: null,
    result:
      status === 'succeeded'
        ? {
            fileName: `conversion-${id}.png`,
            mimeType: 'image/png',
            sizeBytes: png.length,
            downloadPath: `/api/app/conversions/${id}/file`,
            available: true,
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
          }
        : null,
  })
  await page.route(/\/api\/(?:auth|app)\//, async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (path === `/api/app/conversions/${id}/file`)
      return route.fulfill({ status: 200, contentType: 'image/png', body: png })
    let status = 200
    let body = {}
    if (path === '/api/auth/session')
      body = { authenticated: true, csrfToken: 'test-csrf', user }
    else if (path === '/api/app/settings')
      body = { saveNewResults: false, version: 1 }
    else if (path === '/api/app/formats')
      body = {
        formats: [
          { id: 'jpg_to_png', maxBytes: 10 * 1024 * 1024 },
          { id: 'png_to_jpg', maxBytes: 10 * 1024 * 1024 },
          { id: 'docx_to_pdf', maxBytes: 20 * 1024 * 1024 },
        ],
      }
    else if (path === '/api/app/conversions' && request.method() === 'GET')
      body = { jobs: [] }
    else if (path === '/api/app/conversions' && request.method() === 'POST') {
      uploaded =
        request.headers()['content-type']?.startsWith('multipart/form-data;') &&
        request
          .postDataBuffer()
          ?.includes(Buffer.from('filename="gradient.jpg"'))
      status = 202
      body = job('queued')
    } else if (path === `/api/app/conversions/${id}`) {
      polls++
      body = job('succeeded')
    }
    return route.fulfill({
      status,
      contentType: 'application/json',
      body: JSON.stringify(body),
    })
  })
  await page.goto('/')
  await page
    .locator('input[type=file]')
    .setInputFiles('tests/fixtures/task-00/gradient.jpg')
  await page.getByRole('button', { name: 'Конвертировать' }).click()
  await expect(page.getByRole('heading', { name: 'В очереди' })).toBeVisible()
  await page.getByRole('button', { name: 'Обновить статус' }).click()
  await expect(page.getByRole('heading', { name: 'Готово' })).toBeVisible()
  const downloading = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Скачать результат' }).click()
  const download = await downloading
  expect(download.suggestedFilename()).toBe(`conversion-${id}.png`)
  expect(uploaded).toBe(true)
  expect(polls).toBeGreaterThan(0)
  expect(errors).toEqual([])
})
