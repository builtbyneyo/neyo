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

## Hermes web app (dashboard)

Some chat actions use the Hermes web app that the gateway can serve on loopback (Hermes 1.1.2 calls this the webapp). Neyo reaches it only from the server, using the loopback session token in the Hermes home. The browser never receives that token.

- Live reasoning uses the web app WebSocket when it is available.
- **Save to Hermes** needs that web app. If the web app is not running, Neyo hides **Save to Hermes** instead of leaving a dead menu item.
- Search, export, branch, and deletion still work through the Hermes API server when the web app is off.

When started with `npm start`, Neyo discovers the enabled web app of a local Hermes installation from its Hermes home and configuration. Bot profile keys are managed entirely on the Neyo server. Explicit web app and Hermes home settings override discovery.

## Neyo Voice

Neyo Voice uses the Hermes web app for speech. The default is free speech that runs locally on Windows, macOS and Linux: **Piper** for text to speech and **faster-whisper** for speech to text.

Install `piper-tts` and `faster-whisper` into the Python environment used by Hermes, then set these options in the Hermes `config.yaml`:

```yaml
stt:
  enabled: true
  provider: local
tts:
  provider: piper
  piper:
    voice: en_US-lessac-medium
```

Hermes downloads the Piper voice on first use into `<HERMES_HOME>/cache/piper-voices/`. Speech then runs locally. Neyo does not change the Hermes configuration.

To keep speech packages in a separate Python environment, download a voice with that environment's Python:

```sh
python -m pip install piper-tts
python -m piper.download_voices en_US-lessac-medium --download-dir /path/to/voices
```

Then use a Hermes command provider with `scripts/local-piper.py` from this repository:

```yaml
tts:
  provider: local_piper
  providers:
    local_piper:
      type: command
      format: wav
      command: "/path/to/speech-env/bin/python /path/to/neyo/scripts/local-piper.py /path/to/voices/en_US-lessac-medium.onnx {input_path} {output_path}"
```

On Windows, use forward slashes in the path to `Scripts/python.exe` inside your speech environment. Restart the Hermes gateway after changing its configuration.

- The microphone button starts inline dictation. Finish inserts editable text into the composer without sending it; Cancel or Escape discards the recording.
- **Read aloud** is in the `...` menu of a completed assistant message.
- Only live conversations open the voice screen.
- The microphone is released when recording ends, on errors, when switching chats, and when leaving the page. Access requires HTTPS or localhost.
- If speech fails, Neyo shows an error. Neyo does not switch to a remote or paid speech provider.

## Run

```sh
npm start
```

Then open `http://127.0.0.1:8795`. The sidebar shows the Hermes connection status, the models Hermes offers, and the saved conversations. Sending a message starts a conversation and shows the reply from Hermes.

## Model picker

The composer model button lists the models returned by the configured Hermes server at runtime, from the model options endpoint through the Neyo proxy. Neyo does not ship a model list. If Hermes reports no models, the picker shows "No models available".

Choosing a model stores that choice in this browser and sends it as the model field with the next chat request. The Hermes address is hermesBaseUrl in config.json, or HERMES_BASE_URL. The default is http://127.0.0.1:8642.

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
