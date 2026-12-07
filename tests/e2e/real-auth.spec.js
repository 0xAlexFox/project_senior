import { expect, test } from '@playwright/test'

test('real API mode: register, acknowledge codes and open account', async ({
  page,
}) => {
  test.skip(process.env.VITE_REAL_API !== '1', 'Requires VITE_REAL_API=1')
  let signedIn = false
  const calls = []
  const pageErrors = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await page.route(/\/api\/(?:auth|app|integrations)\//, async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    calls.push(`${request.method()} ${path}`)
    const user = {
      id: 'test-user',
      login: 'student_01',
      displayName: 'Студент',
      timeZone: 'Europe/Moscow',
      version: 1,
    }
    let status = 200
    let body = {}
    if (path === '/api/auth/session')
      body = {
        authenticated: signedIn,
        csrfToken: 'test-csrf',
        user: signedIn ? user : null,
      }
    else if (path === '/api/auth/register') {
      signedIn = true
      status = 201
      body = {
        user,
        initialRecoveryCodes: Array.from(
          { length: 8 },
          (_, index) => `TEST-CODE-${index}`,
        ),
        recoveryCodesGeneration: '00000000-0000-4000-8000-000000000001',
      }
    } else if (path === '/api/app/profile') body = user
    else if (path === '/api/app/settings')
      body = { saveNewResults: false, version: 1 }
    else if (path === '/api/app/telegram')
      body = { linked: false, telegramUserId: null }
    else if (path === '/api/app/recovery-codes/confirm') status = 204
    else throw new Error(`Unexpected API request: ${request.method()} ${path}`)
    await route.fulfill({
      status,
      contentType: 'application/json',
      body: status === 204 ? '' : JSON.stringify(body),
    })
  })
  await page.goto('/auth/register')
  await expect(page.getByText('Формы работают на учебных ответах')).toHaveCount(
    0,
  )
  await page.getByLabel('Имя').fill('Студент')
  await page.getByLabel('Логин').fill('student_01')
  await page.getByLabel('Пароль', { exact: true }).fill('a valid password 123')
  await page
    .getByLabel('Подтверждение пароля', { exact: true })
    .fill('a valid password 123')
  await page.getByRole('button', { name: 'Создать аккаунт' }).click()
  await expect(
    page.getByText('Каждый код можно использовать только один раз.'),
  ).toBeVisible()
  await expect(page.getByText('Это учебные строки')).toHaveCount(0)
  const savedState = await page.evaluate(() =>
    JSON.stringify({
      local: { ...localStorage },
      session: { ...sessionStorage },
    }),
  )
  expect(savedState).not.toContain('TEST-CODE-')
  expect(savedState).not.toContain('a valid password 123')
  await page.getByLabel('Я сохранил резервные коды').check()
  await page.getByRole('button', { name: 'Продолжить' }).click()
  await expect(page).toHaveURL(/\/account$/)
  await expect(
    page.getByText('Профиль и настройки подключены к серверу.'),
  ).toBeVisible()
  await page.screenshot({ path: 'test-results/task02-real-account.png' })
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(
    page.getByRole('heading', { name: 'Личный кабинет' }),
  ).toBeVisible()
  await page.screenshot({ path: 'test-results/task02-real-account-mobile.png' })
  expect(pageErrors).toEqual([])
  expect(calls).toContain('POST /api/auth/register')
  expect(calls).toContain('POST /api/app/recovery-codes/confirm')
})
