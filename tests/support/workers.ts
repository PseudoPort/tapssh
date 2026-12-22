/** The worker under test. It also serves the web app. */
export const WORKER = 'http://127.0.0.1:8788'

/** The same worker, except that a session without a browser ends within seconds. */
export const SHORT_LIVED_WORKER = 'http://127.0.0.1:8789'
