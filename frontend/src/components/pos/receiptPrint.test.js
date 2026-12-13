import { readFileSync } from 'node:fs'
import { Buffer } from 'node:buffer'
import postcss from 'postcss'
import { describe, expect, it } from 'vitest'

const css = postcss.parse(readFileSync(new URL('../../index.css', import.meta.url), 'utf8'))
const print = css.nodes.find((node) => node.type === 'atrule' && node.name === 'media' && node.params === 'print')
function declarations(container, selector) {
  const rule = container.nodes.find((node) => node.type === 'rule' && node.selector === selector)
  return Object.fromEntries(rule.nodes.filter((node) => node.type === 'decl').map((node) => [node.prop, node.value]))
}

describe('thermal receipt formatting', () => {
  it('preserves official artwork bytes, source aspect ratio, and monochrome channel thresholds', () => {
    const original = readFileSync(new URL('../../../public/grosari-logo.png', import.meta.url))
    const svg = readFileSync(new URL('../../../public/receipt-logo.svg', import.meta.url), 'utf8')
    const embedded = svg.match(/base64,([A-Za-z0-9+/=]+)/)[1]
    expect(Buffer.from(embedded, 'base64').equals(original)).toBe(true)
    expect(svg).toContain(`viewBox="0 0 ${original.readUInt32BE(16)} ${original.readUInt32BE(20)}"`)
    expect(svg).toContain('color-interpolation-filters="sRGB"')
    expect(svg).toContain('<feColorMatrix type="saturate" values="0"/>')
    expect(svg.match(/tableValues="0 0 0 0 0 0 0 0 0 1"/g)).toHaveLength(3)
  })

  it('shares content width and logo proportions between screen and print', () => {
    expect(declarations(css, '.receipt').width).toBe('var(--receipt-width)')
    const logo = declarations(css, '.receipt-logo')
    expect(logo.height).toBe('auto')
    expect(logo['max-width']).toBe('100%')
    expect(logo.margin).toContain('auto')
    expect(declarations(print, '#receipt').width).toBeUndefined()
    expect(declarations(print, '#receipt')['box-shadow']).toBe('none')
  })

  it('removes the application and controls from print flow without clipping long receipts', () => {
    expect(declarations(print, 'body:has(> .receipt-overlay) > :not(.receipt-overlay)').display).toBe('none')
    expect(declarations(print, '.no-print').display).toBe('none')
    expect(declarations(print, '.receipt-overlay').position).toBe('static')
    expect(declarations(print, '.receipt-overlay').overflow).toBe('visible')
    expect(declarations(print, '#receipt, #receipt *').color).toBe('black')
    expect(declarations(print, '#receipt, #receipt *').background).toBe('transparent')
    const page = print.nodes.find((node) => node.type === 'atrule' && node.name === 'page')
    expect(page.nodes.find((node) => node.prop === 'margin').value).toBe('3mm')
    expect(page.nodes.find((node) => node.prop === 'size').value).toBe('auto')
  })
})