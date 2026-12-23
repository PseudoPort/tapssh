# Fonts

`jetbrains-mono-symbols-*.woff2` hold the arrows, box lines, blocks and prompt symbols of JetBrains Mono (SIL Open Font License 1.1, version 2.242), which `@fontsource/jetbrains-mono` leaves out. Taken from another font, the boxes of `htop` or `tmux` would have gaps between their lines.

Made from the npm package `jetbrains-mono` with [fonttools](https://github.com/fonttools/fonttools):

```bash
npm pack jetbrains-mono@1.0.6 && tar -xzf jetbrains-mono-1.0.6.tgz
pip install fonttools brotli
for weight in Regular Bold; do
  pyftsubset package/fonts/webfonts/JetBrainsMonoNL-$weight.woff2 --flavor=woff2 \
    --layout-features='' --no-hinting --output-file=$weight.woff2 \
    --unicodes=U+2190-22FF,U+2300-24FF,U+2500-27FF,U+2900-2BFF,U+E0A0-E0D4
done
```
