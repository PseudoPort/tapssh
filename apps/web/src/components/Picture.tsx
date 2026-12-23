import type { Building } from '../lib/buildings'

/** The painted pictures that aren't part of a button or a board. */
const PICTURES = import.meta.glob<string>(
  [
    '../art/*-lit.webp',
    '../art/icon-*.webp',
    '../art/sign-*.webp',
    '../art/{shop,cottage,silo,tower,barn,windmill,lighthouse,observatory}.webp',
  ],
  { eager: true, query: '?url', import: 'default' },
)

export type PictureName =
  | Building
  | `${Building}-lit`
  | `icon-${'folder' | 'file' | 'code' | 'image' | 'archive' | 'link'}`
  | `sign-${'shield' | 'storm'}`

export function Picture({
  name,
  width,
  className = '',
}: {
  name: PictureName
  width: number
  className?: string
}) {
  return (
    <img
      src={PICTURES[`../art/${name}.webp`]}
      width={width}
      alt=""
      draggable={false}
      className={`shrink-0 ${className}`}
    />
  )
}

/** The building of a server. Its windows are lit while a session is running there. */
export function BuildingPicture({
  building = 'cottage',
  lit = false,
  width = 54,
}: {
  building?: Building
  lit?: boolean
  width?: number
}) {
  return (
    <Picture
      name={lit ? `${building}-lit` : building}
      width={width}
      className={lit ? 'drop-shadow-[0_0_7px_#ffd95c]' : ''}
    />
  )
}
