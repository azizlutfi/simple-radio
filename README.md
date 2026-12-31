# Simple Radio

**[Open the live demo](https://simple-radio-demo.pages.dev/)** · Press the Power button to start listening.

![Simple Radio player showing the current track, the Up Next queue, and broadcast progress](docs/demo.png)

Simple Radio is an internet radio server written with the Go standard library. Its standalone HTML, CSS, and JavaScript player shows what's on air and can be hosted separately from the backend.

- **Playlist mode** loops eight CC0 lo-fi tracks in about 31 minutes. The server shares a broadcast clock so listeners can join at the current position.
- **Upstream mode** relays a live HTTP(S) MP3 feed. Listeners share one upstream connection, which the server reopens if the feed drops.

## Run locally

With Go 1.27.5 or newer, run this from the repository root.

```sh
go run .
```

The server defaults to playlist mode on port `8448`. Open [the local health endpoint](http://127.0.0.1:8448/healthz) to confirm it started. Open [frontend/index.html](frontend/index.html) in a browser and press the Power button. With an empty `radio-api-base` meta tag, the local player uses `http://127.0.0.1:8448`.

If you change `RADIO_PORT`, set the meta tag to the matching local URL. The player uses system fonts.

## Run with Docker

With Docker and Docker Compose installed, run this from the repository root. Go is not needed.

```sh
docker compose up --build
```

Open [http://localhost:8080](http://localhost:8080) and press the Power button. The server listens on port `8448`. Use the player on the machine that runs Docker, because it only finds port `8448` automatically on `localhost`.

For upstream mode, set `RADIO_SOURCE` and `RADIO_UPSTREAM_URL` in `.env`, then run the command again. Compose passes only these two settings to the server. A feed running on the Docker host is not reachable through `127.0.0.1` from inside the container.

Stop the containers with `docker compose down`.

## Configuration

Copy [`.env.example`](.env.example) to `.env` in the project root and edit the settings you need. From the project root, `go run .` loads `.env` at startup. Variables already set in the process environment take precedence. The file is optional and Git ignores it.

Use one `KEY=value` per line. Blank lines and lines starting with `#` are ignored. Single and double quotes can surround literal values.

| Variable | Default | Purpose |
| --- | --- | --- |
| `RADIO_HOST` | Empty | Bind address. Empty listens on all interfaces. Use `127.0.0.1` for local-only access. |
| `RADIO_PORT` | `8448` | HTTP port from 1 to 65535. |
| `RADIO_SOURCE` | `playlist` | Selects `playlist` or `upstream`. |
| `RADIO_PLAYLIST_FILE` | `app/files/playlist.json` | Playlist JSON file. Relative paths here are resolved from the server's working directory. |
| `RADIO_UPSTREAM_URL` | Empty | Required in upstream mode. Use a direct HTTP(S) MP3 stream URL. |
| `RADIO_READ_HEADER_TIMEOUT` | `5s` | Time limit for reading HTTP request headers. |
| `RADIO_IDLE_TIMEOUT` | `60s` | Time limit for idle HTTP keep-alive connections between requests. |

For live mode, set `RADIO_SOURCE` and `RADIO_UPSTREAM_URL` in `.env` or in the server's environment. Replace the example URL with your feed.

```dotenv
RADIO_SOURCE=upstream
RADIO_UPSTREAM_URL=https://radio.example.org/live.mp3
```

To switch back, set `RADIO_SOURCE=playlist`. Restart the process whenever you change the configuration. You can reuse the same binary.

To test the relay locally, run a second instance in playlist mode on port `9448` and point `RADIO_UPSTREAM_URL` at `http://127.0.0.1:9448/`. In upstream mode, `/api/now-playing` reports `status: "on_air"` once audio arrives.

## Editing the playlist

The array in [`app/files/playlist.json`](app/files/playlist.json) defines playback order. Each entry requires `title` and `filePath` and may include `artist` and `album`. Relative `filePath` values are resolved from the JSON file's directory. Restart the server after changing the playlist. When distributing a built binary, include `app/files/` for playlist mode and start the binary from the directory containing `app/`.

## HTTP API

| Endpoint | Playlist mode | Upstream mode |
| --- | --- | --- |
| `GET /healthz` | Returns `200 OK` with `ok` when the server can handle requests. | Returns `200 OK` with `ok`, including while the server reconnects to the feed. |
| `GET /` | Continuous MP3 stream from the current position in the playlist. | Continuous MP3 relay. Returns `503` while the feed is unavailable. |
| `GET /api/now-playing` | Returns `mode: "playlist"`, track metadata, `trackUrl`, `startedAt`, `serverTime`, `durationMs`, and `positionMs`. | Returns `mode: "live"`, `status` (`connecting`, `on_air`, or `reconnecting`), and `serverTime`. The current connection start time and station name are included when available. |
| `GET /api/tracks/{id}` | Serves a track by its playlist ID. HTTP Range requests return `206 Partial Content` for valid ranges. | Returns `404`. |
| `GET /api/up-next` | Returns up to three tracks that follow the current one, each with `title`, `artist`, and `album`. | Returns `404`. |

## How it works

```mermaid
flowchart LR
    A["Local MP3 files"] --> B["MP3 frame index and playlist clock"]
    C["Live MP3 URL"] --> D["One upstream connection and shared audio buffer"]
    B --> E["GET /"]
    D --> E
    B --> F["GET /api/now-playing"]
    D --> F
    B --> G["GET /api/tracks/{id}"]
    F --> H["Browser player"]
    G --> H
    E -->|Upstream mode| H
```

In playlist mode, the browser reads `trackUrl`, `positionMs`, and `startedAt` from `/api/now-playing`. It loads the track file, seeks to the estimated current position, and uses the same clock for the progress bar. After buffering or resuming, it checks the audio against that clock. Other HTTP clients can also play the continuous playlist stream at `/`.

In upstream mode, the browser gets audio from `/`. The backend reads the feed once and sends complete MP3 chunks to listeners from a bounded buffer. Each listener has a write deadline, so a slow connection can close independently.

## Performance and tests

In a previous localhost benchmark of the continuous stream at `/`, 250 concurrent listeners stayed connected. Sending frame-aligned chunks reduced process CPU use from about 70% to 10% of one logical core. The benchmark used a 192 kbps playlist and ran for about five seconds at each load level.

For a continuous 320 kbps stream, 250 concurrent listeners need about 80 Mbps of outbound bandwidth before protocol overhead.

```sh
go test -coverprofile=coverage.out ./...
go tool cover -func=coverage.out
go vet ./...
```

Tests cover environment validation, startup mode selection, MP3 parsing and file errors, playlist rollover, HTTP routing and Range requests, stream flushing and cancellation, and upstream reconnection with multiple listeners sharing a single feed.

## Project layout

| Path | Contents |
| --- | --- |
| [`main.go`](main.go) | Environment configuration, source selection, and server startup |
| [`app/`](app/) | Playlist timeline, HTTP handlers, live relay, and tests |
| [`app/helper/`](app/helper/) | Environment file loader |
| [`.env.example`](.env.example) | Template for local backend settings |
| [`frontend/`](frontend/) | Standalone radio player using HTML, CSS, and JavaScript |
| [`app/files/playlist.json`](app/files/playlist.json) | Playlist order and metadata |
| [`app/files/audio/lofi/`](app/files/audio/lofi/) | Local lo-fi playlist assets |

## License

The Simple Radio source code is licensed under the [MIT License](LICENSE).

The bundled recordings are by **HoliznaCC0** and released under CC0 1.0 Universal. Track-by-track credits and download provenance are in the [audio sources file](app/files/audio/lofi/SOURCES.md).

## ☕ Support Me

<br>

<div align="center">
    <a href='https://saweria.co/azizlutfi' target='_blank'>
        <img src="docs/saweria.png" width="200" alt="Saweria QR">
    </a>
</div>

<br>

<div align="center">
    <a href='https://ko-fi.com/G6F0250F9R' target='_blank'>
        <img height='36' style='border:0px;height:72px;' src='https://storage.ko-fi.com/cdn/kofi2.png?v=6' border='0' alt='Buy Me a Coffee at ko-fi.com' />
    </a>
</div>

<hr>