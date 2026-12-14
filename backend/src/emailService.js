import nodemailer from 'nodemailer'

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/**
 * Resolves normalized SMTP connection settings from runtimeConfig / env.
 * Strips internal whitespace from `SMTP_PASS` so pasted Google App Passwords
 * work cleanly with or without spaces.
 */
export function resolveSmtpSettings(runtimeConfig = {}, env = process.env) {
  const smtp = runtimeConfig?.smtp || {}
  const host = String(smtp.host || env.SMTP_HOST || 'smtp.gmail.com').trim() || 'smtp.gmail.com'
  const rawPort = Number(smtp.port || env.SMTP_PORT || 465)
  const port = Number.isInteger(rawPort) && rawPort > 0 && rawPort <= 65535 ? rawPort : 465
  const secure = smtp.secure !== undefined
    ? Boolean(smtp.secure)
    : (env.SMTP_SECURE !== undefined ? String(env.SMTP_SECURE).trim().toLowerCase() !== 'false' : port === 465)
  const user = String(smtp.user || env.SMTP_USER || '').trim()
  const pass = String(smtp.pass ?? smtp.password ?? env.SMTP_PASS ?? env.SMTP_PASSWORD ?? '').replace(/\s+/g, '')
  const from = String(smtp.from || env.SMTP_FROM || '').trim() || (user ? `Grosari POS <${user}>` : '')

  return { host, port, secure, user, pass, from }
}

/**
 * Creates a reusable Nodemailer transporter for Gmail / custom SMTP.
 * Accepts an optional injected transporter in unit tests.
 */
export function createEmailTransporter({ runtimeConfig = {}, transporter = null, createTransportImpl = nodemailer.createTransport } = {}) {
  if (transporter) return { transporter, settings: resolveSmtpSettings(runtimeConfig) }
  const settings = resolveSmtpSettings(runtimeConfig)
  if (!settings.user || !settings.pass) {
    const err = new Error('Email service is not configured. Contact your administrator.')
    err.code = 'SMTP_NOT_CONFIGURED'
    err.statusCode = 503
    throw err
  }
  const built = createTransportImpl({
    host: settings.host,
    port: settings.port,
    secure: settings.secure,
    auth: {
      user: settings.user,
      pass: settings.pass,
    },
  })
  return { transporter: built, settings }
}

/**
 * Sends a 6-digit password reset verification code email (valid for 10 minutes).
 */
export async function sendPasswordResetCodeEmail({
  to,
  username = '',
  code,
  config = {},
  transporter = null,
  createTransportImpl = nodemailer.createTransport,
} = {}) {
  const { transporter: activeTransport, settings } = createEmailTransporter({
    runtimeConfig: config,
    transporter,
    createTransportImpl,
  })
  const cleanTo = String(to || '').trim().toLowerCase()
  const cleanCode = String(code || '').trim()
  const cleanUsername = String(username || '').trim().toLowerCase()
  const safeUsername = escapeHtml(cleanUsername)
  const safeCode = escapeHtml(cleanCode)
  const greetingLine = cleanUsername ? `Hi @${cleanUsername},` : 'Hi,'
  const htmlGreeting = cleanUsername ? `Hi <strong>@${safeUsername}</strong>,` : 'Hi,'

  const text = [
    greetingLine,
    '',
    'Use the 6-digit verification code below to reset your Grosari POS password:',
    '',
    `Verification Code: ${cleanCode}`,
    '',
    'This code expires in 10 minutes. If you did not request a password reset, you can ignore this email.',
  ].join('\n')

  const html = `
    <div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:480px;margin:0 auto;padding:24px;color:#0f172a;background:#ffffff;border:1px solid #e2e8f0;border-radius:16px;">
      <h2 style="margin:0 0 12px;font-size:20px;color:#065f46;">Grosari POS Password Reset</h2>
      <p style="margin:0 0 16px;font-size:14px;line-height:1.6;">${htmlGreeting}</p>
      <p style="margin:0 0 16px;font-size:14px;line-height:1.6;">Copy and paste this 6-digit verification code to continue resetting your password:</p>
      <div style="margin:20px 0;padding:16px;text-align:center;background:#ecfdf5;border:1px dashed #10b981;border-radius:12px;">
        <span style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:32px;font-weight:800;letter-spacing:0.25em;color:#064e3b;">${safeCode}</span>
      </div>
      <p style="margin:0;font-size:12px;line-height:1.5;color:#64748b;">This code is valid for 10 minutes. If you did not request this reset, you can safely ignore this message.</p>
    </div>
  `.trim()

  return activeTransport.sendMail({
    from: settings.from || settings.user || 'Grosari POS <no-reply@grosari.local>',
    to: cleanTo,
    subject: 'Grosari POS — Password Reset Verification Code',
    text,
    html,
  })
}
