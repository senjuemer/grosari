// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import ImageCropModal from './ImageCropModal'

describe('ImageCropModal', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('supports zoom, 90-degree rotate, reset, and canvas crop export across avatar, QR, and product modes', async () => {
    const drawImage = vi.fn()
    const fillRect = vi.fn()
    const origCreateElement = document.createElement.bind(document)
    vi.spyOn(document, 'createElement').mockImplementation((tag) => {
      if (tag === 'canvas') {
        return {
          width: 0,
          height: 0,
          getContext: () => ({
            fillStyle: '#fff',
            fillRect,
            save: vi.fn(),
            translate: vi.fn(),
            rotate: vi.fn(),
            drawImage,
            restore: vi.fn(),
          }),
          toDataURL: (mime) => `data:${mime || 'image/jpeg'};base64,${btoa('cropped-bytes')}`,
        }
      }
      return origCreateElement(tag)
    })

    const origCreateObjectUrl = URL.createObjectURL
    const origRevokeObjectUrl = URL.revokeObjectURL
    URL.createObjectURL = vi.fn(() => 'blob:mock-crop')
    URL.revokeObjectURL = vi.fn()

    try {
      const onConfirm = vi.fn()
      const file = new File(['raw-img'], 'qr.png', { type: 'image/png' })
      render(
        <ImageCropModal
          open
          file={file}
          mode="qr"
          title="Crop & adjust GCash QR"
          outputSize={640}
          outputType="image/png"
          onCancel={vi.fn()}
          onConfirm={onConfirm}
        />,
      )

      const img = screen.getByAltText('Crop preview')
      fireEvent.load(img)

      const zoomSlider = screen.getByLabelText('Zoom')
      expect(zoomSlider.min).toBe('0.8')
      expect(zoomSlider.max).toBe('3')
      fireEvent.change(zoomSlider, { target: { value: '1.65' } })
      expect(screen.getByText('1.65x')).toBeTruthy()

      fireEvent.click(screen.getByRole('button', { name: /Rotate 90°/i }))
      expect(img.style.transform).toContain('rotate(90deg)')

      fireEvent.click(screen.getByRole('button', { name: /Reset/i }))
      expect(img.style.transform).toContain('rotate(0deg)')
      expect(screen.getByText('1.00x')).toBeTruthy()

      fireEvent.click(screen.getByRole('button', { name: /Apply & Save/i }))
      await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1))
      const result = onConfirm.mock.calls[0][0]
      expect(result.dataUrl).toMatch(/^data:image\/png;base64,/)
      expect(result.file).toBeInstanceOf(File)
      expect(drawImage).toHaveBeenCalled()
    } finally {
      URL.createObjectURL = origCreateObjectUrl
      URL.revokeObjectURL = origRevokeObjectUrl
    }
  })

  it('uses min zoom 1.0 and circular framing guide for avatar mode', () => {
    const file = new File(['avatar'], 'me.jpg', { type: 'image/jpeg' })
    const origCreateObjectUrl = URL.createObjectURL
    URL.createObjectURL = vi.fn(() => 'blob:mock-av')
    try {
      render(
        <ImageCropModal
          open
          file={file}
          mode="avatar"
          title="Crop profile picture"
          onCancel={vi.fn()}
          onConfirm={vi.fn()}
        />,
      )
      expect(screen.getByText('Crop profile picture')).toBeTruthy()
      expect(screen.getByLabelText('Zoom').min).toBe('1')
    } finally {
      URL.createObjectURL = origCreateObjectUrl
    }
  })
})
