import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'

const [, , operation, commit, input, output] = process.argv
const keyText = process.env.LABEL_ARTIFACT_KEY?.trim()
if (!keyText || !/^[a-f0-9]{64}$/.test(keyText) || !/^[a-f0-9]{40}$/.test(commit)) {
  throw new Error('Expected a 256-bit release key and a Git commit SHA')
}
const key = Buffer.from(keyText, 'hex')
const associatedData = Buffer.from(commit)
const source = readFileSync(input)
const nonceSize = 12
const tagSize = 16

if (operation === 'encrypt') {
  const nonce = randomBytes(nonceSize)
  const cipher = createCipheriv('aes-256-gcm', key, nonce)
  cipher.setAAD(associatedData)
  const ciphertext = Buffer.concat([cipher.update(source), cipher.final()])
  writeFileSync(output, Buffer.concat([nonce, cipher.getAuthTag(), ciphertext]), { mode: 0o600 })
} else if (operation === 'decrypt') {
  if (source.length <= nonceSize + tagSize) throw new Error('Invalid release archive')
  const decipher = createDecipheriv('aes-256-gcm', key, source.subarray(0, nonceSize))
  decipher.setAAD(associatedData)
  decipher.setAuthTag(source.subarray(nonceSize, nonceSize + tagSize))
  const plaintext = Buffer.concat([decipher.update(source.subarray(nonceSize + tagSize)), decipher.final()])
  writeFileSync(output, plaintext, { mode: 0o600 })
} else {
  throw new Error('Expected encrypt or decrypt')
}
