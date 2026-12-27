# Markora

The dependency is the npm package built from [Markora commit a63ed00](https://github.com/KevinWang15/markora/commit/a63ed009879eae6246339c9a9e7c0fbfce69fcd8) with `pnpm pack:core`. Its SHA-256 is `fa40fd404937c9ec64b4cca97bc2213c1b163947466c5158570ff767df9eecc8`. npm verifies the package integrity from the lockfile.

This keeps clean installs and Docker builds reproducible pending registry publication. Once the identical package is available on npm, use `npm install --save-exact markora@0.1.26` and remove the vendored package and its Docker build entries.
