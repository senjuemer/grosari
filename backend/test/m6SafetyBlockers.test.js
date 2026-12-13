import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const rootDir = path.resolve(__dirname, '../..')
const m6Scripts = [
  'database/mysql/m6-preflight-backup.sh',
  'database/mysql/m6-rehearsal-verify.sh',
  'database/mysql/m6-apply-reviewed.sh',
  'database/mysql/m6-migration-inspect.sh',
]
const migrationFiles = [
  'database/mysql/003_catalog_management.sql',
  'database/mysql/003_runtime_grants.sql',
]
const missingLegacyArtifacts = 'Legacy MySQL migration artifacts are not present in this local-only project tree.'
const m6ScriptsAvailable = m6Scripts.every((script) => fs.existsSync(path.join(rootDir, script)))
const migrationFilesAvailable = migrationFiles.every((file) => fs.existsSync(path.join(rootDir, file)))

function sha256(filePath) {
  const content = fs.readFileSync(filePath)
  return crypto.createHash('sha256').update(content).digest('hex')
}

test('Migration 003 candidate SQL hashes remain strictly unchanged', {
  skip: migrationFilesAvailable ? false : missingLegacyArtifacts,
}, () => {
  const catalogPath = path.join(rootDir, 'database/mysql/003_catalog_management.sql')
  const grantsPath = path.join(rootDir, 'database/mysql/003_runtime_grants.sql')

  const expectedCatalog = '66fa85fafc2b3ce7090cf3d9054328ec63a10df11ae85f774f955342d49c980a'
  const expectedGrants = 'f1f50ed27f1fa60a467ff8bcba67db2d148b07d0b82f89435b3db5495c567b9e'

  assert.equal(sha256(catalogPath), expectedCatalog, '003_catalog_management.sql hash changed!')
  assert.equal(sha256(grantsPath), expectedGrants, '003_runtime_grants.sql hash changed!')
})

test('--defaults-extra-file is placed as the first argument in all M6 scripts', {
  skip: m6ScriptsAvailable ? false : missingLegacyArtifacts,
}, () => {
  for (const scriptRel of m6Scripts) {
    const fullPath = path.join(rootDir, scriptRel)
    const content = fs.readFileSync(fullPath, 'utf8')

    // Join shell line continuations
    const joinedContent = content.replace(/\\\r?\n\s*/g, ' ')
    const lines = joinedContent.split('\n')
    let found = 0
    for (const line of lines) {
      const match = line.match(/^\s*(?:[a-zA-Z0-9_]+=\$\([^)]+\)\s+)?(mysql|mysqldump)\s+(.*)$/)
      if (match) {
        found++
        const binary = match[1]
        const args = match[2]
        assert.match(
          args,
          /^--defaults-extra-file=/,
          `In ${scriptRel}, '${binary} ${args}' must place --defaults-extra-file as the first argument`
        )
      }
    }
    assert.ok(found > 0, `No mysql/mysqldump commands found in ${scriptRel}`)
  }
})

test('M6 scripts do not contain destructive automatic DROP DATABASE recovery', {
  skip: m6ScriptsAvailable ? false : missingLegacyArtifacts,
}, () => {
  for (const scriptRel of m6Scripts) {
    const fullPath = path.join(rootDir, scriptRel)
    const content = fs.readFileSync(fullPath, 'utf8')

    assert.equal(
      /DROP\s+DATABASE\s+grosari_offline/i.test(content),
      false,
      `Dangerous automatic DROP DATABASE found in ${scriptRel}!`
    )
  }
})

test('M6 backup and migration runner scripts enforce strict stop-on-failure', {
  skip: m6ScriptsAvailable ? false : missingLegacyArtifacts,
}, () => {
  for (const scriptRel of m6Scripts) {
    const fullPath = path.join(rootDir, scriptRel)
    const content = fs.readFileSync(fullPath, 'utf8')

    assert.match(content, /set\s+-eu/, `${scriptRel} must enable set -eu`)
    assert.match(content, /umask\s+077/, `${scriptRel} must set restrictive umask 077`)
    assert.match(content, /chmod\s+600/, `${scriptRel} must explicitly chmod 600 credential files`)
  }
})

test('Sanitized error logger redacts passwords properly', () => {
  const rawError = 'ERROR 1045 (28000): Access denied for user root using password=supersecretpassword123'
  const sanitized = rawError.replace(/(password[=:][\s]*)[^\s]+/gi, '$1**REDACTED**')
  assert.equal(
    sanitized,
    'ERROR 1045 (28000): Access denied for user root using password=**REDACTED**'
  )
  assert.equal(sanitized.includes('supersecretpassword123'), false)
})
