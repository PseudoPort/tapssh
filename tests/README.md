# Tests

They log in to a real OpenSSH server through the real worker, most of them with the app in a browser the size of a phone.

```bash
npm test                                  # everything, in about 5 minutes
npm test -- app/editor                    # one file
npm test -- -g "unsaved"                  # tests with this in their name
```

This needs Docker and nothing else. The tests need a server with a known password and root access to it, so they get a container of their own and never touch your computer. The first run takes longer, because it downloads the browser.

When something fails, open `tests/results/report/index.html` for the details and a screenshot. What the worker printed is in `tests/results/worker-8788.log`. On GitHub, both are attached to the failed run.

## What is where

```
app/          the web app, in Chromium
server/       the worker, without a browser: what it does with files, logins and dropped connections
support/      what the tests are made of
  app.ts            uses the app like someone with a phone would
  session.ts        talks to the worker like the app does
  sshd.ts           an OpenSSH server for one test
  fake-servers.ts   servers that behave in ways OpenSSH doesn't
  network.ts        a network that can be slow, silent or gone
  machine.ts        the files and processes on the server
short-lived/  makes a second worker forget sessions after seconds instead of hours
```

Every test gets its own SSH server, folder and network, so they run side by side:

```ts
test('a save after a short drop', async ({ app, server, folder, network }) => {
  folder.sh('echo original > file.txt')
  await app.login(server)
  await app.edit(folder, 'file.txt')
  await app.append('mine')
  network.cut()
  await app.save()
  expect(folder.read('file.txt')).toBe('original\nmine')
})
```

## Without Docker

On a machine that you can throw away, such as a cloud container with Ubuntu, this is quicker while you write tests. It installs an SSH server and adds a user whose password is in this repo, so don't do it on your own computer.

```bash
bash tests/setup.sh --throwaway
npm run build                             # again after each change to the app
cd tests && npx playwright test
```

## Good to know

- A new version of `@playwright/test` needs the same version in the `Dockerfile`.
- The worker refuses to connect to `localhost`, so the tests use the made-up name `testbox`.
- `Uncaught Error: Network connection lost.` in the log of the worker is no failure. Cloudflare's runtime prints it when a test stops an SSH server in the middle of a session.
- To see whether a test is worth something, undo the change that it is for. It should fail.
- Not covered: Safari, a real phone with its keyboard, servers on IPv6, and the limits of the real Cloudflare on memory and CPU time.
