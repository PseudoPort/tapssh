import type { Terminal } from '@xterm/xterm'

/** Everything that the terminal shows, and what has scrolled out of it. */
export function readText(term: Terminal): string {
  const buffer = term.buffer.active
  const lines: string[] = []
  for (let i = 0; i < buffer.length; i++) {
    const line = buffer.getLine(i)!
    // A line that was too long for the screen is still one line.
    const continues = buffer.getLine(i + 1)?.isWrapped ?? false
    const text = line.translateToString(!continues)
    if (line.isWrapped) lines[lines.length - 1] += text
    else lines.push(text)
  }
  return lines.join('\n').trimEnd()
}
