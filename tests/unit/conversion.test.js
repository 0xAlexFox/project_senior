import { expect, test } from 'vitest'
import {
  clearConversionDraft,
  fileProblem,
  useConversionDraft,
} from '../../apps/web/src/features/conversion/model.js'
import { previewFormats } from '../../apps/web/src/shared/api/preview-formats.js'

test.each(previewFormats)(
  '$id: границы размера и маскировка расширения',
  (format) => {
    const file = (size, name = `example.${format.extensions[0]}`) => ({
      name,
      type: format.mimeTypes[0],
      size,
    })
    expect(fileProblem(file(1), format)).toBe('')
    expect(fileProblem(file(format.maxInputBytes), format)).toBe('')
    expect(fileProblem(file(0), format)).not.toBe('')
    expect(fileProblem(file(format.maxInputBytes + 1), format)).not.toBe('')
    expect(fileProblem(file(1, 'example.jpg.exe'), format)).not.toBe('')
  },
)

test('неизвестный ответ повторяет исходный снимок с тем же ключом', async () => {
  const { demo, enablePreview, disablePreview } =
    await import('../../apps/web/src/shared/api/demo-client.js')
  disablePreview()
  enablePreview()
  demo.latencyMs = 0
  clearConversionDraft()
  const draft = useConversionDraft()
  draft.changeDirection('jpg_to_png')
  draft.selectFiles([{ name: 'sample.jpg', type: 'image/jpeg', size: 1 }])
  demo.nextError = 'RESPONSE_LOST'
  await draft.startConversion(false)
  const id = demo.job.id
  expect(draft.job.value).toBe(null)
  expect(draft.phase.value).toBe('unknown')
  demo.saveToProfile = true
  await draft.startConversion(true)
  expect(draft.job.value.id).toBe(id)
  expect(draft.job.value.saveToProfile).toBe(false)
  clearConversionDraft()
  disablePreview()
})
