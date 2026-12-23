import { useState, type ReactNode } from 'react'
import { Button, IconButton } from '../components/Button'
import { Cap } from '../components/Cap'
import { Stepper } from '../components/Field'
import { Icon, type IconName } from '../components/Icon'
import { Card, Page } from '../components/Layer'
import { db, useLive } from '../lib/db'
import { formatDay } from '../lib/format'
import { findKeys, KEY_GROUPS } from '../lib/keys'
import { useDevice, useTouch } from '../lib/layout'
import { LOOKS, TERMINAL_THEMES } from '../lib/looks'
import { useDraftsStore } from '../store/drafts'
import { clearForm } from '../store/login'
import { ask, note, tell } from '../store/questions'
import { endAllSessions, GRACE_PERIOD } from '../store/running'
import { useSessionStore } from '../store/session'
import { FONT_MAX, FONT_MIN, useUIStore, type Look } from '../store/ui'

const readKnownHosts = () => db.knownHosts.orderBy('lastSeenAt').reverse().toArray()

export function SettingsPage() {
  const {
    terminalLook,
    editorLook,
    terminalFontSize,
    editorFontSize,
    choose,
    openPage,
    closePage,
  } = useUIStore()
  const knownHosts = useLive(readKnownHosts)
  const touch = useTouch()
  const device = useDevice()
  const count = knownHosts?.length ?? 0
  return (
    <Page title="Settings" onClose={closePage}>
      <Card title="Look">
        <Swatches
          label="Terminal"
          sample="~$ ls"
          value={terminalLook}
          onChange={(look) => choose('terminalLook', look)}
        />
        <Swatches
          label="Editor"
          sample="<h1>"
          value={editorLook}
          onChange={(look) => choose('editorLook', look)}
        />
      </Card>
      <Card title="Text size">
        <TextSize
          label="Terminal"
          icon="terminal"
          sample="~$ uptime -p"
          look={terminalLook}
          size={terminalFontSize}
          onChange={(size) => choose('terminalFontSize', size)}
        />
        <TextSize
          label="Editor"
          icon="pencil"
          sample="<h1>Hello</h1>"
          look={editorLook}
          size={editorFontSize}
          onChange={(size) => choose('editorFontSize', size)}
        />
      </Card>
      <Card title={`This ${device}`}>
        {touch && (
          <SettingRow
            icon="keys"
            sub="Choose and arrange your keys"
            onClick={() => openPage({ name: 'key-bar' })}
          >
            Key bar
          </SettingRow>
        )}
        <SettingRow
          icon="shield"
          sub={count === 1 ? '1 server' : `${count} servers`}
          onClick={() => openPage({ name: 'trusted-servers' })}
        >
          Trusted servers
        </SettingRow>
        <SettingRow
          icon="trash"
          sub="Servers, history, trusted codes, drafts"
          onClick={() => void eraseEverything()}
        >
          Erase everything here
        </SettingRow>
      </Card>
    </Page>
  )
}

function Swatches({
  label,
  sample,
  value,
  onChange,
}: {
  label: string
  sample: string
  value: Look
  onChange: (look: Look) => void
}) {
  return (
    <div className="[&+&]:mt-4" role="group" aria-label={`Look of the ${label.toLowerCase()}`}>
      <p className="mb-1.5 text-[15px] text-brown">{label}</p>
      <div className="flex gap-2.5">
        {LOOKS.map((look) => {
          const chosen = look.value === value
          const { background, green } = TERMINAL_THEMES[look.value]
          return (
            <button
              key={look.value}
              type="button"
              aria-pressed={chosen}
              className="min-w-0 flex-1 cursor-pointer rounded-2xl text-[15px] font-extrabold"
              onClick={() => onChange(look.value)}
            >
              <span
                className={`flex h-[54px] items-center rounded-2xl border-ink px-3 font-mono text-sm font-bold ${chosen ? 'border-[4px]' : 'border-[2.5px]'}`}
                style={{ background, color: green }}
              >
                {sample}
              </span>
              <span className="mt-1 flex items-center justify-center gap-1">
                {chosen && <Icon name="check" size={15} weight={4} />}
                {look.label}
              </span>
            </button>
          )
        })}
      </div>
    </div>
  )
}

function TextSize({
  label,
  icon,
  sample,
  look,
  size,
  onChange,
}: {
  label: string
  icon: IconName
  sample: string
  look: Look
  size: number
  onChange: (size: number) => void
}) {
  const { background, foreground } = TERMINAL_THEMES[look]
  return (
    <div className="[&+&]:mt-3">
      <div className="flex min-h-[52px] items-center gap-3.5 text-[17px] font-extrabold">
        <Icon name={icon} size={23} />
        <span className="flex-1">{label}</span>
        <Stepper
          what={`${label.toLowerCase()} text`}
          value={size}
          min={FONT_MIN}
          max={FONT_MAX}
          onChange={onChange}
        />
      </div>
      <p
        aria-hidden
        className="flex h-11 items-center overflow-hidden rounded-xl border-[2.5px] border-ink px-3 font-mono font-normal whitespace-pre"
        style={{ background, color: foreground, fontSize: size }}
      >
        {sample}
      </p>
    </div>
  )
}

function SettingRow({
  icon,
  sub,
  onClick,
  children,
}: {
  icon: IconName
  sub: string
  onClick: () => void
  children: ReactNode
}) {
  return (
    <button
      type="button"
      className="row stitched flex min-h-[64px] w-full items-center gap-3.5 rounded-xl px-1 text-left"
      onClick={onClick}
    >
      <Icon name={icon} size={24} />
      <span className="min-w-0 flex-1 text-[17px] leading-tight font-extrabold">
        {children}
        <span className="block text-[14.5px] font-bold text-brown">{sub}</span>
      </span>
      <Icon name="next" size={18} weight={3.4} />
    </button>
  )
}

async function eraseEverything(): Promise<void> {
  const sure = await ask({
    title: 'Erase everything here?',
    text: 'This removes all saved servers, the history, trusted codes and unsaved edits from this browser. It also ends your running sessions.',
    yes: 'Erase everything',
    danger: true,
  })
  if (!sure) return
  const ending = endAllSessions()
  useSessionStore.getState().clear()
  useDraftsStore.getState().dropAllDrafts()
  clearForm()
  await Promise.all([db.profiles.clear(), db.history.clear(), db.knownHosts.clear()])
  useUIStore.getState().showHome()
  if (await ending) note('Everything is erased')
  else {
    void tell(
      'Erased, but sessions may go on',
      `TapSSH could not be reached to end them. By themselves they end after ${GRACE_PERIOD}.`,
    )
  }
}

/** Servers whose identity was confirmed once. */
export function TrustedServersPage() {
  const closePage = useUIStore((s) => s.closePage)
  const knownHosts = useLive(readKnownHosts)

  async function forget(id: string) {
    const sure = await ask({
      title: `Forget the code of ${id}?`,
      text: 'The next time you connect, TapSSH asks you to compare it again.',
      yes: 'Forget it',
      danger: true,
    })
    if (sure) await db.knownHosts.delete(id)
  }

  return (
    <Page title="Trusted servers" onClose={closePage}>
      <Card>
        {knownHosts?.length === 0 && (
          <p>None yet. A server appears here once you have confirmed its code.</p>
        )}
        <ul>
          {knownHosts?.map((host) => (
            <li key={host.id} className="stitched flex items-center gap-2 py-3 first:pt-0">
              <div className="min-w-0 flex-1">
                <p className="text-[17px] font-extrabold wrap-anywhere">{host.id}</p>
                <p className="font-mono text-[13px] leading-snug font-normal break-all">
                  {host.openssh}
                </p>
                <p className="mt-0.5 text-sm text-brown">
                  {host.algorithm}, trusted on {formatDay(new Date(host.trustedAt))}
                </p>
              </div>
              <Button
                className="min-h-[48px] shrink-0 px-4 text-base text-rust"
                aria-label={`Forget ${host.id}`}
                onClick={() => void forget(host.id)}
              >
                Forget
              </Button>
            </li>
          ))}
        </ul>
      </Card>
    </Page>
  )
}

/** Which keys the second row of the terminal has, and in which order. */
export function KeyBarPage() {
  const { keys: chosen, choose, closePage } = useUIStore()
  const [selected, setSelected] = useState<string | null>(null)
  const row = findKeys(chosen)
  const labels = row.map(({ label }) => label)
  const position = selected === null ? -1 : labels.indexOf(selected)

  const change = (labels: string[]) => choose('keys', labels)
  const move = (by: number) => {
    const others = labels.filter((label) => label !== selected)
    others.splice(position + by, 0, selected!)
    change(others)
  }

  return (
    <Page title="Key bar" onClose={closePage}>
      <Card title="Your second row">
        <p className="mb-3 leading-snug text-brown">
          Tap a key to move or remove it. Copy and Paste always come first.
        </p>
        <div className="flex flex-wrap gap-1.5">
          {row.map(({ label, name }) => (
            <Cap
              key={label}
              label={`${name ?? label}, chosen`}
              pressed={label === selected}
              tone={label === selected ? 'yellow' : 'cream'}
              className="min-w-[45px] px-2 font-mono"
              tabIndex={0}
              onPress={() => setSelected(label === selected ? null : label)}
            >
              {label}
            </Cap>
          ))}
        </div>
        <div className="mt-3 flex items-center gap-2">
          <IconButton
            icon="left"
            label="Move left"
            disabled={position <= 0}
            onClick={() => move(-1)}
          />
          <IconButton
            icon="right"
            label="Move right"
            disabled={position === -1 || position === labels.length - 1}
            onClick={() => move(1)}
          />
          <Button
            icon="trash"
            className="min-h-[48px] text-base"
            disabled={position === -1}
            onClick={() => {
              change(labels.filter((label) => label !== selected))
              setSelected(null)
            }}
          >
            Remove
          </Button>
          <button
            type="button"
            className="plain ml-auto px-1 font-extrabold underline"
            disabled={chosen === null}
            onClick={() => {
              choose('keys', null)
              setSelected(null)
            }}
          >
            Start over
          </button>
        </div>
      </Card>
      {KEY_GROUPS.map(({ title, keys }) => (
        <Card key={title} title={title}>
          <div className="flex flex-wrap gap-1.5">
            {keys.map(({ label, name }) => {
              const on = labels.includes(label)
              return (
                <Cap
                  key={label}
                  label={name ?? label}
                  pressed={on}
                  tone={on ? 'yellow' : 'cream'}
                  className="min-w-[45px] px-2 font-mono"
                  tabIndex={0}
                  onPress={() =>
                    change(on ? labels.filter((other) => other !== label) : [...labels, label])
                  }
                >
                  {label}
                </Cap>
              )
            })}
          </div>
        </Card>
      ))}
    </Page>
  )
}
