import { askText, note } from '../store/questions'
import type { TerminalInput } from './terminal-input'

export async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
    note('Copied')
  } catch {
    note('This browser doesn’t let TapSSH copy')
  }
}

export async function pasteInto(input: TerminalInput): Promise<void> {
  let text: string | null
  try {
    text = await navigator.clipboard.readText()
  } catch {
    text = await askText({
      title: 'Paste into the terminal',
      text: 'This browser doesn’t let TapSSH read what you copied. Hold your finger on the field to paste it.',
      yes: 'Send to the terminal',
      input: { label: 'Text', value: '', multiline: true },
    })
  }
  if (text) await input.paste(text)
}
