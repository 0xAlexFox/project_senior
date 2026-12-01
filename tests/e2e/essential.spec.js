import { test, expect } from '@playwright/test'

test('вход проверяет Unicode и не отправляет секрет в учебной заглушке', async ({
  page,
}) => {
  const writes = []
  page.on('request', (request) => {
    if (request.method() !== 'GET') writes.push(request.url())
  })
  await page.goto('/auth/login?next=https%3A%2F%2Fexample.invalid')
  const login = page.getByLabel('Логин', { exact: true })
  const password = page.getByLabel('Пароль', { exact: true })
  await login.fill('Kelvin')
  await password.fill('🔒'.repeat(14))
  await page.getByRole('button', { name: 'Войти', exact: true }).click()
  await expect(login).toHaveAttribute('aria-invalid', 'true')
  await expect(page.getByRole('status')).toHaveCount(0)
  await login.fill('TEST_USER')
  await password.fill('🔒'.repeat(15))
  await page.getByRole('button', { name: 'Войти', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('Вход пока не подключён')
  await expect(password).toHaveValue('')
  expect(writes).toEqual([])
  expect(await page.context().cookies()).toEqual([])
  expect(
    await page.evaluate(() => [localStorage.length, sessionStorage.length]),
  ).toEqual([0, 0])
})

test('конвертер не отправляет пустую форму, а выбранный файл ведёт на вход', async ({
  page,
}) => {
  await page.goto('/')
  const form = page.getByRole('form', { name: 'Конвертер файлов' })
  await expect(
    form.getByRole('button', { name: 'Войти и продолжить' }),
  ).toBeDisabled()
  await form.evaluate((node) => node.requestSubmit())
  await expect(page).toHaveURL('/')
  await page.getByLabel('Файл для конвертации').setInputFiles({
    name: 'sample.jpg',
    mimeType: 'image/jpeg',
    buffer: Buffer.from([1]),
  })
  await form.getByRole('button', { name: 'Войти и продолжить' }).press('Enter')
  await expect(page).toHaveURL('/auth/login')
  await expect(
    page.getByText('Выбранный файл «sample.jpg»', { exact: false }),
  ).toBeVisible()
  await page.reload()
  await expect(
    page.getByText('Выбранный файл «sample.jpg»', { exact: false }),
  ).toHaveCount(0)
})

test('защищённый маршрут возвращает после входа и очищает истёкший сеанс', async ({
  page,
}) => {
  await page.goto('/account/files')
  await expect(page).toHaveURL(/\/auth\/login\?next=/)
  await page
    .getByRole('button', { name: 'Включить учебные ответы для форм' })
    .click()
  async function login() {
    await page.getByLabel('Логин', { exact: true }).fill('demo_user')
    await page.getByLabel('Пароль', { exact: true }).fill('учебный пароль 123')
    await page.getByRole('button', { name: 'Войти', exact: true }).click()
  }
  await login()
  await expect(page).toHaveURL('/account/files')
  await page.getByText('Учебные ответы и состояния', { exact: true }).click()
  await page
    .getByLabel('Следующий учебный ответ')
    .selectOption('SESSION_EXPIRED')
  await page.getByLabel('Формат', { exact: true }).selectOption('pdf')
  await expect(page).toHaveURL(/\/auth\/login\?next=/)
  await expect(page.getByLabel('Пароль', { exact: true })).toHaveValue('')
  await login()
  await expect(page).toHaveURL('/account/files')
})

test('ручная тема сохраняется после перехода и перезагрузки', async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: 'light' })
  await page.goto('/')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await page.getByRole('switch', { name: 'Тёмная тема', exact: true }).click()
  await expect(page.locator('html')).toHaveAttribute(
    'data-theme-preference',
    'dark',
  )
  await page.getByRole('link', { name: 'Войти', exact: true }).click()
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  expect(
    await page.evaluate(() => localStorage.getItem('converter.theme')),
  ).toBe('dark')
})
