# The Lucubra website

Live at https://yellow-bay-01ef3de0f.4.azurestaticapps.net. It is separate from the tool: nothing here ships with Lucubra.

What is real on it, and what is not:

- `morning.html` is the morning edition: a published night as a deck of cards. It also opens inside Telegram as a Mini App. Telegram's own script loads only there, and the page reads nothing about the reader. The advisory titles and the "tested afterwards" note are written by hand in `build-data.ts`; the rest comes from the night's files.
- The seven alerts, their evidence, the bot's replies and the signed log come from the [unattended night](../nights/2026-12-22-unattended/report/2026-12-22.md). `build-data.ts` makes them with Lucubra's own code.
- The log check runs in your browser: Ed25519 signatures, then the RFC 9162 Merkle root ([src/log.js](src/log.js)). The "hide a real alert" button changes one entry in your browser only.
- "Pull the plug" is a replay of the steps, sped up. For the real thing, run `node bin/lucubra.ts plug-test`.
- The bot on the page answers from saved replies. It is not connected to Telegram.

## Build and publish

```bash
cd site
npm ci --ignore-scripts
node node_modules/esbuild/install.js
npm run data
npm run build
npx @azure/static-web-apps-cli deploy ./public --env production
```

`public/media/film.mp4`, the demo film, is not in git because of its size. Put it there before you publish. The deploy command needs `SWA_CLI_DEPLOYMENT_TOKEN`.
