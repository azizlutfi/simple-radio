# Contributing to Simple Radio

## Run the project locally

Install the Go version specified in [go.mod](go.mod) or newer. From the repository root, start the server.

```sh
go run .
```

The default configuration runs in playlist mode on port `8448`. Check [the health endpoint](http://127.0.0.1:8448/healthz), then open [frontend/index.html](frontend/index.html) in a browser and press **Power**. Press `Ctrl+C` in the server terminal when you're done.

For upstream mode or a custom port, see the [configuration guide](README.md#configuration). The README also explains [how to run with Docker Compose](README.md#run-with-docker).

## Report a bug

Open a [GitHub issue](https://github.com/azizlutfi/simple-radio/issues) with enough detail to reproduce the problem.

- The release or commit you tested, the radio mode, and your OS. For frontend bugs, include the browser and its version.
- The steps to reproduce the bug, what you expected, and what happened.
- Relevant error messages, logs, or screenshots. Remove credentials from anything you share.

## Submit a pull request

1. Fork the repository and clone your fork. Sync your fork with the upstream `main` branch, then create a branch for your change.

   ```sh
   git switch main
   git pull --ff-only origin main
   git switch -c fix/short-description
   ```

2. Make your changes. For player changes, try the affected behavior in a browser.
3. Run the same Go checks used by CI.

   ```sh
   go test ./...
   go vet ./...
   ```

4. Commit your changes and push your branch to your fork.

   ```sh
   git push -u origin fix/short-description
   ```

5. Open a pull request targeting the `main` branch of `azizlutfi/simple-radio`. Select your fork's branch as the source. Describe what changed and how you tested it. Link the related issue if there is one.
