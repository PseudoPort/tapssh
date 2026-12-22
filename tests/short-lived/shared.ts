// Takes the place of @tapssh/shared in the second worker of the tests, so that
// they can see a session run out without waiting for hours.
export * from '../../packages/shared/src/index'
export const SESSION_GRACE_MS = 5_000
