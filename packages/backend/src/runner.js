export const directions = Object.freeze([
  'jpeg-to-png',
  'png-to-jpeg',
  'docx-to-pdf',
])

export function assertAttempt(attempt) {
  if (!directions.includes(attempt.direction))
    throw new Error('Unsupported conversion')
  if (
    !attempt.inputDir ||
    !attempt.outputDir ||
    attempt.inputDir === attempt.outputDir
  )
    throw new Error('Separate attempt directories required')
  return attempt
}
