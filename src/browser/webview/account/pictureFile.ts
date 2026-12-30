/** Contract: a picture the person picked, made what the account takes (F-48): the middle square, 256 x 256. */
import { bytesToBase64 } from '../../bridge/nativePrimitives'
import { PICTURE_MAX_BYTES, PICTURE_SIDE } from '../../account/accountState'

export const PICTURE_TYPES = ['image/jpeg', 'image/png'] as const

/** The largest square in the middle of a picture of this size. */
export function middleSquare(width: number, height: number): { x: number; y: number; side: number } {
  const side = Math.min(width, height)
  return { x: (width - side) / 2, y: (height - side) / 2, side }
}

/** Base64 of the picture to send; null when the file is not one that can be used. */
export async function pictureFrom(file: File): Promise<string | null> {
  const type = PICTURE_TYPES.find(known => known === file.type)
  if (!type || file.size > PICTURE_MAX_BYTES) return null
  try {
    const image = await createImageBitmap(file)
    const { x, y, side } = middleSquare(image.width, image.height)
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = PICTURE_SIDE
    const pen = canvas.getContext('2d')
    if (!pen) return null
    pen.imageSmoothingQuality = 'high'
    pen.drawImage(image, x, y, side, side, 0, 0, PICTURE_SIDE, PICTURE_SIDE)
    image.close()
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, type, 0.92))
    return blob && bytesToBase64(new Uint8Array(await blob.arrayBuffer()))
  } catch {
    return null
  }
}
