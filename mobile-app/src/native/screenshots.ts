// Rasterize before transport so original filenames, geolocation and EXIF are never sent.
export async function encodeScreenshot(file: File, budget: number) {
  if (
    !['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(file.type) ||
    !file.size ||
    file.size > 10 * 1024 * 1024
  )
    throw new Error('请选择不超过 10 MiB 的 JPEG、PNG、WebP 或 GIF 图片。')
  const url = URL.createObjectURL(file)
  const image = new Image()
  try {
    image.src = url
    await image.decode()
    const w = image.naturalWidth,
      h = image.naturalHeight
    if (!w || !h || Math.max(w, h) > 16384 || w * h > 64000000)
      throw new Error('图片像素超限，请缩小后再选。')
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('图片预览不可用。')
    for (let edge = 2400; edge >= 720; edge = Math.floor(edge * 0.78)) {
      const scale = Math.min(1, edge / Math.max(w, h))
      canvas.width = Math.max(1, Math.round(scale * w))
      canvas.height = Math.max(1, Math.round(scale * h))
      ctx.fillStyle = '#fff'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
      const data = canvas.toDataURL('image/jpeg', 0.88)
      if (data.startsWith('data:image/jpeg;base64,') && data.length <= budget) return data
    }
    throw new Error('图片超过加密通道容量，请减少张数或裁剪后重试。')
  } finally {
    URL.revokeObjectURL(url)
  }
}
