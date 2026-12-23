# The painter

Every picture in the app is painted by the code in this folder: the harbour behind the list of servers, the building of each server, and the boards, buttons and keys. No picture was drawn by hand or made by a service, so all of them can be changed and painted again.

```bash
node apps/web/art/render.js             # all of them, in less than a minute
node apps/web/art/render.js shop key    # those whose name starts like that
```

It needs the Chromium of Playwright (`npx playwright install chromium`), and writes to `src/art/`.

```
pieces.js    boards, buttons, keys, small icons and buildings
harbour.js   the harbour, in layers from far to near
shapes.js    what both are drawn with
paint.js     turns flat shapes into brush strokes, in the browser
render.js    puts it all together and saves it
```

## How a picture is made

1. `pieces.js` or `harbour.js` describes it as flat shapes: `base` has the colours, and `ink` the outline.
2. `paint.js` covers the `base` with brush strokes in its colours, large ones first and small ones where the detail is. The same picture always gets the same strokes, so painting it again without a change gives the same file.
3. The `ink` goes on top.

Sizes are those on the screen. The files have three pixels for each of them.

## To add something

- **A building:** add it to `pieces.js` and to `BUILDINGS` in `src/lib/buildings.ts`. `glow` says where light falls out of its windows, for the picture with `-lit` at the end that a running session gets.
- **A board, button or key:** these stretch to any size. `border-image` in `src/index.css` keeps their corners as they are, so its numbers have to match the picture.
