import { useEffect, useRef, useState } from 'react'
import { useNoteStore, useQuestionsStore, type Choice } from '../store/questions'
import { Button } from './Button'
import { NO_HELP, TextField } from './Field'
import { Sheet } from './Layer'

/** What the app has to ask. See store/questions.ts. */
export function Questions() {
  const question = useQuestionsStore((s) => s.questions[0])
  return question ? <QuestionSheet key={question.id} {...question} /> : null
}

type Asked = ReturnType<typeof useQuestionsStore.getState>['questions'][number]

function QuestionSheet({ title, text, choices, input, answer }: Asked) {
  const [value, setValue] = useState(input?.value ?? '')
  const [first, ...others] = choices
  const empty = input !== undefined && value.trim() === ''
  return (
    <Sheet
      role="alertdialog"
      title={title}
      sticky={input !== undefined}
      onClose={() => answer(null, value)}
    >
      <form
        className="space-y-2.5"
        onSubmit={(ev) => {
          ev.preventDefault()
          answer(0, value)
        }}
      >
        {text && <p className="mb-4 leading-snug wrap-anywhere whitespace-pre-line">{text}</p>}
        {input?.multiline && (
          <textarea
            aria-label={input.label}
            className="well mb-2 block h-36 w-full resize-none px-4 py-3 font-mono text-[13px] font-normal"
            value={value}
            onChange={(ev) => setValue(ev.target.value)}
            data-autofocus
            {...NO_HELP}
          />
        )}
        {input && !input.multiline && (
          <TextField
            className="mb-4"
            label={input.label}
            placeholder={input.placeholder}
            value={value}
            onChange={setValue}
            onFocus={(ev) => selectStem(ev.target)}
            autoComplete="off"
            enterKeyHint="done"
            data-autofocus
            {...NO_HELP}
          />
        )}
        <ChoiceButton type="submit" choice={first!} tone="main" disabled={empty} />
        {others.length > 0 && (
          <div className="flex gap-2.5">
            {others.map((choice, i) => (
              <ChoiceButton
                key={choice.label}
                choice={choice}
                tone="plain"
                onClick={() => answer(i + 1, value)}
              />
            ))}
          </div>
        )}
      </form>
    </Sheet>
  )
}

const TONES = { main: 'yellow', danger: 'coral', plain: 'cream', 'plain-danger': 'cream' } as const

function ChoiceButton({
  choice,
  tone,
  ...rest
}: {
  choice: Choice
  tone: NonNullable<Choice['tone']>
  type?: 'submit'
  disabled?: boolean
  onClick?: () => void
}) {
  const own = choice.tone ?? tone
  return (
    <Button
      tone={TONES[own]}
      className={`w-full min-w-0 flex-1 ${own === 'plain-danger' ? 'text-rust' : ''}`}
      {...rest}
    >
      {choice.label}
    </Button>
  )
}

/** A new name rarely means a new extension. */
function selectStem(field: HTMLInputElement): void {
  const dot = field.value.lastIndexOf('.')
  field.setSelectionRange(0, dot > 0 ? dot : field.value.length)
}

const NOTE_MS = 2500

/** Short notes such as "Copied", above everything else. */
export function Notes() {
  const note = useNoteStore((s) => s.note)
  const popover = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const element = popover.current!
    if (!note) return
    element.showPopover()
    const timer = note.stays ? undefined : setTimeout(() => element.hidePopover(), NOTE_MS)
    return () => {
      clearTimeout(timer)
      element.hidePopover() // Another one goes on top of whatever has opened since.
    }
  }, [note])

  return (
    <div ref={popover} popover="manual" role="status" className="note">
      {note?.text}
    </div>
  )
}
