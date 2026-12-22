/**
 * Between the bytes of a file and the text in the editor, so that saving
 * changes what was edited and nothing else.
 */

export interface TextFormat {
  /** Starts with a UTF-8 byte order mark, which the editor doesn't show. */
  bom: boolean
  /**
   * 'crlf' files are edited with plain line breaks and get theirs back on
   * save. In 'mixed' ones a carriage return is left in the text as it is.
   */
  lineEndings: 'lf' | 'crlf' | 'mixed'
  /** Not UTF-8. The text is a best guess, so it can be looked at but not saved. */
  readOnly: boolean
}

/** Returns null for a file that isn't text. */
export function decodeText(bytes: Uint8Array): { text: string; format: TextFormat } | null {
  if (bytes.includes(0)) return null

  let text: string
  let readOnly = false
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    text = new TextDecoder('windows-1252').decode(bytes)
    readOnly = true
  }

  const bom = text.startsWith('\uFEFF')
  if (bom) text = text.slice(1)

  let lineEndings: TextFormat['lineEndings'] = 'lf'
  if (text.includes('\r')) {
    // Every line break has to be a CRLF, and every CR part of one.
    lineEndings = /\r(?!\n)|(^|[^\r])\n/.test(text) ? 'mixed' : 'crlf'
    if (lineEndings === 'crlf') text = text.replaceAll('\r\n', '\n')
  }
  return { text, format: { bom, lineEndings, readOnly } }
}

export function encodeText(text: string, format: TextFormat): Uint8Array<ArrayBuffer> {
  if (format.lineEndings === 'crlf') text = text.replaceAll('\n', '\r\n')
  return new TextEncoder().encode((format.bom ? '\uFEFF' : '') + text)
}
