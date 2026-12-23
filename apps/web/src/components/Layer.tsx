import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { useBack } from '../lib/back'
import { useLayout } from '../lib/layout'
import { useCramped } from '../store/ui'
import { IconButton, RoundButton } from './Button'

interface LayerProps {
  /** Read out when it opens. */
  label: string
  role?: 'alertdialog'
  /** Something was typed in it, which a tap next to it must not lose. */
  sticky?: boolean
  /** For the back gesture, Escape and a tap next to it. May also ask something first. */
  onClose: () => void
  className?: string
  children: ReactNode
}

/** On top of everything else, which can't be used as long as it is there. */
function Layer({ label, role, sticky = false, onClose, className = '', children }: LayerProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  const pressedOutside = useRef(false)
  useBack(onClose)

  useLayoutEffect(() => {
    const element = dialog.current!
    element.showModal()
    // Not the first button or field, which would light up or bring the keyboard.
    const first = element.querySelector<HTMLElement>('[data-autofocus]') ?? element
    first.focus()
    return () => element.close()
  }, [])

  return (
    <dialog
      ref={dialog}
      role={role}
      aria-label={label}
      tabIndex={-1}
      className={`layer ${className}`}
      onCancel={(ev) => {
        // A file input has an event of this name too.
        if (ev.target !== ev.currentTarget) return
        ev.preventDefault()
        onClose()
      }}
      onClose={(ev) => {
        // Chrome doesn't always let us prevent it, and we may have a question first.
        if (ev.target !== ev.currentTarget || ev.currentTarget.open) return
        ev.currentTarget.showModal()
        onClose()
      }}
      onPointerDown={(ev) => (pressedOutside.current = ev.target === ev.currentTarget)}
      onClick={(ev) => {
        if (!sticky && pressedOutside.current && ev.target === ev.currentTarget) onClose()
      }}
    >
      {children}
    </dialog>
  )
}

interface SheetProps extends Omit<LayerProps, 'label' | 'className'> {
  title: string
  sub?: ReactNode
  /** Next to the title. */
  picture?: ReactNode
  /** What it belongs to. A large screen shows it there. */
  anchor?: DOMRect
  /** Stays in sight while the rest scrolls. */
  footer?: ReactNode
}

/** Comes up from below, for a menu or a question. */
export function Sheet({ title, sub, picture, anchor, footer, children, ...rest }: SheetProps) {
  const desktop = useLayout() === 'desktop'
  const panel = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    if (desktop && anchor) placeAt(anchor, panel.current!)
  }, [desktop, anchor])

  return (
    <Layer label={title} className={desktop ? 'justify-center' : ''} {...rest}>
      <div
        ref={panel}
        className={`sheet-panel ${desktop ? `board px-1.5 pt-1.5 pb-3 ${anchor ? 'max-w-[360px]' : 'max-w-[460px]'}` : 'sheet pt-3'}`}
      >
        {!desktop && <span className="mx-auto h-1.5 w-12 shrink-0 rounded-full bg-sand" />}
        <div
          className={`min-h-0 overflow-y-auto overscroll-contain px-5 pt-3 ${footer ? '' : 'pb-[max(20px,var(--safe-bottom))]'}`}
        >
          <header className="mb-3 flex items-center gap-3.5">
            {picture}
            <div className="min-w-0 flex-1">
              <h2 className="font-fun text-[23px] leading-[1.15] font-normal text-balance wrap-anywhere">
                {title}
              </h2>
              {sub && <p className="mt-0.5 leading-snug wrap-anywhere text-brown">{sub}</p>}
            </div>
          </header>
          {children}
        </div>
        {footer && (
          <div className="shrink-0 px-5 pt-3 pb-[max(20px,var(--safe-bottom))]">{footer}</div>
        )}
      </div>
    </Layer>
  )
}

/** Below it, or above it when there is no room. */
function placeAt(anchor: DOMRect, panel: HTMLElement): void {
  const GAP = 6
  const EDGE = 8
  const { offsetWidth: width, offsetHeight: height } = panel
  const left = Math.min(Math.max(EDGE, anchor.right - width), innerWidth - width - EDGE)
  const below = anchor.bottom + GAP
  const fits = below + height + EDGE <= innerHeight
  const top = fits ? below : Math.max(EDGE, anchor.top - GAP - height)
  Object.assign(panel.style, { position: 'absolute', left: `${left}px`, top: `${top}px` })
}

interface PageProps extends Pick<LayerProps, 'sticky' | 'onClose' | 'children'> {
  title: string
  /** Stays at the bottom. */
  footer?: ReactNode
  /** The contents fill the page, on parchment. */
  flush?: boolean
}

/** Fills a phone. On a large screen it is a window over the rest. */
export function Page({ title, footer, flush = false, children, ...rest }: PageProps) {
  const cramped = useCramped()
  if (useLayout() === 'desktop') {
    return (
      <Layer label={title} className="justify-center" {...rest}>
        <div className="sheet-panel board max-w-[520px] px-2 pt-3 pb-4">
          <header className="flex items-center gap-3 pr-3 pl-5">
            <h2 className="min-w-0 flex-1 font-fun text-2xl font-normal">{title}</h2>
            <IconButton icon="x" label="Close" onClick={rest.onClose} />
          </header>
          <div
            className={`min-h-0 overflow-y-auto overscroll-contain ${flush ? 'mx-3 bg-white/60' : 'space-y-5 px-5 py-3'}`}
          >
            {children}
          </div>
          {footer && <div className="px-5 pt-1 pb-2">{footer}</div>}
        </div>
      </Layer>
    )
  }
  const end = footer && (
    <div className="mx-auto max-w-[620px] px-4 pt-2 pb-[max(14px,var(--safe-bottom))]">
      {footer}
    </div>
  )
  return (
    <Layer label={title} className="water" {...rest}>
      <header className={`head safe-top safe-x w-full shrink-0 ${cramped ? 'hidden' : ''}`}>
        <div className="flex h-16 items-center gap-3 px-3">
          <RoundButton icon="back" label="Back" onClick={rest.onClose} />
          <h2 className="outlined min-w-0 flex-1 truncate font-fun text-[22px] leading-loose font-normal text-cream">
            {title}
          </h2>
        </div>
      </header>
      <div
        className={`safe-x min-h-0 w-full flex-1 overflow-y-auto overscroll-contain ${flush ? 'parchment' : ''}`}
      >
        {flush ? (
          children
        ) : (
          <div className="mx-auto max-w-[620px] space-y-4 px-4 py-4">{children}</div>
        )}
        {cramped && end}
      </div>
      {!cramped && end && <div className="safe-x w-full shrink-0">{end}</div>}
    </Layer>
  )
}

/** A part of a page. */
export function Card({ title, children }: { title?: string; children: ReactNode }) {
  const desktop = useLayout() === 'desktop'
  return (
    <section>
      {title && (
        <h3
          className={desktop ? 'mb-1.5 font-fun text-lg font-normal' : 'section-label mb-1.5 px-1'}
        >
          {title}
        </h3>
      )}
      {desktop ? children : <div className="board px-5 pt-4 pb-6">{children}</div>}
    </section>
  )
}
