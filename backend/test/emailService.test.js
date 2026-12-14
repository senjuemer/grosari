import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { resolveSmtpSettings, sendPasswordResetCodeEmail } from '../src/emailService.js'

describe('emailService (Gmail SMTP verification code)', () => {
  test('strips spaces from pasted Google App Passwords and defaults port/secure cleanly', () => {
    const settings = resolveSmtpSettings({}, {
      SMTP_HOST: 'smtp.gmail.com',
      SMTP_USER: '  Owner@Gmail.com ',
      SMTP_PASS: 'abcd efgh ijkl mnop',
    })
    assert.equal(settings.host, 'smtp.gmail.com')
    assert.equal(settings.port, 465)
    assert.equal(settings.secure, true)
    assert.equal(settings.user, 'Owner@Gmail.com')
    assert.equal(settings.pass, 'abcdefghijklmnop')
    assert.equal(settings.from, 'Grosari POS <Owner@Gmail.com>')
  })

  test('sends 6-digit password reset code email through injected transporter with HTML escaping', async () => {
    const sentMessages = []
    const transporter = {
      async sendMail(mail) {
        sentMessages.push(mail)
        return { messageId: 'msg-1' }
      },
    }

    await sendPasswordResetCodeEmail({
      to: 'Elena.Santos@Example.com',
      username: 'elena1',
      code: '482910',
      config: {
        smtp: {
          host: 'smtp.gmail.com',
          port: 465,
          secure: true,
          user: 'Grosari@Gmail.com',
          pass: 'abcd efgh ijkl mnop',
          from: 'Grosari POS <Grosari@Gmail.com>',
        },
      },
      transporter,
    })

    assert.equal(sentMessages.length, 1)
    assert.equal(sentMessages[0].to, 'elena.santos@example.com')
    assert.equal(sentMessages[0].from, 'Grosari POS <Grosari@Gmail.com>')
    assert.match(sentMessages[0].subject, /Password Reset Verification Code/)
    assert.match(sentMessages[0].text, /482910/)
    assert.match(sentMessages[0].html, /@elena1/)
    assert.match(sentMessages[0].html, /482910/)
  })

  test('fails with SMTP_NOT_CONFIGURED (503) when SMTP credentials are absent', async () => {
    await assert.rejects(
      () => sendPasswordResetCodeEmail({ to: 'user@example.com', code: '123456', config: { smtp: {} } }),
      (err) => err.code === 'SMTP_NOT_CONFIGURED' && err.statusCode === 503,
    )
  })
})
