// @vitest-environment jsdom
import { afterEach, expect, test } from 'vitest'
import { mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import BaseTabs from '../../apps/web/src/shared/ui/BaseTabs.vue'
import LoginForm from '../../apps/web/src/features/auth/LoginForm.vue'
import { disablePreview } from '../../apps/web/src/shared/api/demo-client.js'

let mounted

afterEach(() => {
  mounted?.unmount()
  mounted = undefined
  disablePreview()
})

test('вкладки меняют выбор с клавиатуры и не пропускают заблокированный ввод', async () => {
  mounted = mount(BaseTabs, {
    attachTo: document.body,
    props: {
      id: 'types',
      label: 'Тип',
      modelValue: 'images',
      options: [
        { value: 'images', label: 'Изображения' },
        { value: 'documents', label: 'Документы' },
      ],
    },
  })
  const tabs = mounted.findAll('[role="tab"]')
  await tabs[0].trigger('keydown', { key: 'ArrowRight' })
  expect(mounted.emitted('update:modelValue')?.[0]).toEqual(['documents'])
  await mounted.setProps({ modelValue: 'documents', disabled: true })
  expect(tabs[1].attributes('aria-selected')).toBe('true')
  await tabs[1].trigger('keydown', { key: 'ArrowLeft' })
  expect(mounted.emitted('update:modelValue')).toHaveLength(1)
})

test('форма входа показывает ошибки, очищает пароль и не создаёт сессию в заглушке', async () => {
  disablePreview()
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/auth/login', component: LoginForm }],
  })
  await router.push('/auth/login')
  await router.isReady()
  mounted = mount(LoginForm, {
    attachTo: document.body,
    global: { plugins: [router] },
  })
  const login = mounted.get('#login')
  const password = mounted.get('#password')
  await login.setValue('Kelvin')
  await password.setValue('🔒'.repeat(14))
  await mounted.get('form').trigger('submit')
  expect(login.attributes('aria-invalid')).toBe('true')
  expect(password.attributes('aria-invalid')).toBe('true')
  await login.setValue('TEST_USER')
  await password.setValue('🔒'.repeat(15))
  await mounted.get('form').trigger('submit')
  expect(mounted.text()).toContain('Вход пока не подключён')
  expect(password.element.value).toBe('')
  expect(password.attributes('type')).toBe('password')
  expect(sessionStorage.length).toBe(0)
})
