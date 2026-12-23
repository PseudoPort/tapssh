import { useEffect, useRef, useState } from 'react'
import { copyText } from '../lib/clipboard'
import { readText } from '../lib/terminal-text'
import { note } from '../store/questions'
import { useTerminalStore } from '../store/terminal'
import { Button } from './Button'
import { Page } from './Layer'

/** Phones clear a selection when a button is tapped, just before the tap arrives. */
const CLEARED_BY_TAP_MS = 1000

/** The text of the terminal as a page, because phones can't select in the terminal itself. */
export function SelectPage() {
  const terminal = useTerminalStore((s) => s.terminal)
  const setSelecting = useTerminalStore((s) => s.setSelecting)
  const [text] = useState(() => (terminal ? readText(terminal.term) : ''))
  const end = useRef<HTMLDivElement>(null)
  const selection = useRef({ text: '', clearedAt: 0 })
  const close = () => setSelecting(false)

  // What someone wants to copy is mostly what they have just seen.
  useEffect(() => {
    end.current!.scrollIntoView({ block: 'end' })
  }, [])

  useEffect(() => {
    const onChange = () => {
      const selected = getSelection()?.toString() ?? ''
      if (selected) selection.current = { text: selected, clearedAt: Infinity }
      else selection.current.clearedAt = Math.min(selection.current.clearedAt, Date.now())
    }
    document.addEventListener('selectionchange', onChange)
    return () => document.removeEventListener('selectionchange', onChange)
  }, [])

  async function copySelection() {
    const { text, clearedAt } = selection.current
    if (!text || Date.now() - clearedAt > CLEARED_BY_TAP_MS) {
      return note('Hold your finger on a word to select it')
    }
    await copyText(text)
    close()
  }

  return (
    <Page
      title="Select and copy"
      flush
      onClose={close}
      footer={
        <div className="flex gap-2.5">
          <Button
            onClick={() => {
              void copyText(text)
              close()
            }}
          >
            Copy all
          </Button>
          <Button
            tone="yellow"
            icon="copy"
            className="min-w-0 flex-1"
            onMouseDown={(ev) => ev.preventDefault()}
            onClick={() => void copySelection()}
          >
            Copy selection
          </Button>
        </div>
      }
    >
      <pre className="px-4 py-3 font-mono text-sm leading-[1.6] font-normal break-all whitespace-pre-wrap select-text">
        {text}
      </pre>
      <div ref={end} />
    </Page>
  )
}
