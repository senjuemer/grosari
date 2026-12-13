import { createInterface } from 'node:readline/promises'
import { stdin, stdout } from 'node:process'
import { initializeDatabase, pool } from '../src/db.js'
import { createAdminAccount } from '../src/auth.js'
import { normalizeEmail, validateCredentials } from '../src/authValidation.js'

async function askHidden(prompt) {
  if (!stdin.isTTY || typeof stdin.setRawMode !== 'function') {
    throw new Error('Run this command in an interactive terminal so the password can be entered privately.')
  }

  stdout.write(prompt)
  stdin.setRawMode(true)
  stdin.resume()
  let value = ''
  let onData
  try {
    await new Promise((resolve, reject) => {
      onData = (chunk) => {
        for (const character of chunk.toString('utf8')) {
          if (character === '\u0003') {
            stdin.removeListener('data', onData)
            return reject(new Error('Cancelled.'))
          }
          if (character === '\r' || character === '\n') {
            stdout.write('\n')
            stdin.removeListener('data', onData)
            return resolve()
          }
          if (character === '\u007f' || character === '\b') {
            value = value.slice(0, -1)
            continue
          }
          if (character >= ' ') value += character
        }
      }
      stdin.on('data', onData)
    })
  } finally {
    if (onData) stdin.removeListener('data', onData)
    stdin.setRawMode(false)
  }
  return value
}

const rl = createInterface({ input: stdin, output: stdout })
try {
  await initializeDatabase()
  const email = normalizeEmail(await rl.question('Admin email: '))
  rl.close()
  const password = await askHidden('Admin password (12–72 characters): ')
  const validation = validateCredentials({ email, password })
  if (validation.error) throw new Error(validation.error)

  await createAdminAccount(validation.email, validation.password)
  console.log(`Admin account created for ${validation.email}.`)
} catch (error) {
  console.error(`Admin account was not created: ${error.message}`)
  process.exitCode = 1
} finally {
  rl.close()
  await pool.end()
}
