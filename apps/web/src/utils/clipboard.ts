/**
 * 复制文本到剪贴板。
 *
 * 优先使用 Clipboard API（需安全上下文）；失败时回退到隐藏 textarea +
 * `document.execCommand('copy')`，兼容非 HTTPS/旧环境。
 *
 * 成功返回 `true`；两种方式都失败时返回 `false`（不抛异常，便于调用方统一提示）。
 */
export async function copyToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      // Clipboard API 在非安全上下文或权限被拒时可能失败，继续尝试回退方案。
    }
  }

  if (typeof document === 'undefined') return false

  const textarea = document.createElement('textarea')
  textarea.value = text
  // 避免页面滚动/闪烁：固定到视口外且不可见。
  textarea.setAttribute('readonly', 'true')
  textarea.style.position = 'fixed'
  textarea.style.left = '-9999px'
  textarea.style.top = '0'
  textarea.style.opacity = '0'

  document.body.appendChild(textarea)
  textarea.select()
  textarea.setSelectionRange(0, text.length)

  let copied = false
  try {
    copied = document.execCommand('copy')
  } catch {
    copied = false
  } finally {
    document.body.removeChild(textarea)
  }

  return copied
}
