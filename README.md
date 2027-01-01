# Neyo

Neyo is a self-hosted, Grok-inspired front end for Hermes Agent. A ground-up rebuild is in progress.

Neyo is an independent project and is not affiliated with xAI.

## Requirements

- Node.js 22 or newer
- A running Hermes Agent gateway with its API server enabled

## Configuration

Copy `config.example.json` to `config.json` and edit it:

```json
{
  "host": "127.0.0.1",
  "port": 8795,
  "hermesBaseUrl": "http://127.0.0.1:8642",
  "hermesApiKey": ""
}
```

- `host` and `port`: the address Neyo listens on.
- `hermesBaseUrl`: the base URL of the Hermes API server.
- `hermesApiKey`: the Hermes API server key (`API_SERVER_KEY` in the Hermes configuration).

`config.json` is ignored by git. Keep the key there or in the environment, never in committed files.

Environment variables override the file: `NEYO_HOST`, `NEYO_PORT`, `HERMES_BASE_URL`, and `HERMES_API_KEY`.

The key stays on the Neyo server. The browser calls Neyo under `/hermes/`, and the server adds the key when it forwards an allowlisted request to Hermes. Any other Hermes route is refused.

## Run

```sh
npm start
```

Then open `http://127.0.0.1:8795`. The sidebar shows the Hermes connection status, the models Hermes offers, and the saved conversations. Sending a message starts a conversation and shows the reply from Hermes.

## Checks

```sh
npm test
npm run check
```

`npm test` starts the server against a stand-in upstream and checks that unlisted routes are refused and that the key never appears in a response. `npm run check` runs the repository guards and the personal-data scan.

## Contributing

All changes require a pull request and an approving review.

## License

[MIT](LICENSE)
