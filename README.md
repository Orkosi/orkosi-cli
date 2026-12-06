# Orkosi CLI

`orkosi` is the command line of [Orkosi](https://orkosi.com): the products of your workspace, their deploys, logs,
domains, environment variables, tasks and credits, from a terminal, a CI job or an AI agent. It talks to the Orkosi
public API (`/api/v1/public`) with your API key.

It is plain JavaScript on the Node.js standard library: Node.js 20 or newer, no dependency, nothing to build.

## Install

```bash
npm install -g github:Orkosi/orkosi-cli
orkosi --version
```

That installs the command from this repository. The npm package `@orkosi/cli` is not published yet; until it is, the
line above is the way to install it.

To run it without installing, clone the repository and start the file:

```bash
git clone https://github.com/Orkosi/orkosi-cli.git
node orkosi-cli/bin/orkosi.js --help
```

## Sign in

Create an API key in the Orkosi app under Integrations, API. Then either save it on your computer:

```bash
orkosi login                               # asks for the key without showing it and checks it with the server
printf '%s' "$ORKOSI_KEY" | orkosi login   # or pipe it in: the first line is the key
orkosi whoami                              # the workspace, the key name and its scopes (never the key)
orkosi logout                              # removes the saved key from this computer
```

or pass it in the environment, which is what a CI job or an agent does:

```bash
export ORKOSI_API_KEY="<your key>"
orkosi whoami
```

`login` saves the key in `~/.config/orkosi/config.json` (or `$XDG_CONFIG_HOME/orkosi/config.json`), readable by your
user only (file mode 0600, directory mode 0700). The key is never printed, not even with `--debug`.

Without a key a command stops before it sends anything:

```
error: Not signed in.
  code: NOT_SIGNED_IN
  hint: Run "orkosi login", or set ORKOSI_API_KEY (for CI).
```

What a key may do is decided by its scopes: `products:read` for the product commands, `whoami` and to reach the
actions at all, `tasks:read` / `tasks:write` for the task commands, `billing:read` for `credits`, `workspace:read`
for the hosting commands that only read and `workspace:write` for the ones that change something.

## Commands

`orkosi --help` lists them and `orkosi <command> --help` shows the arguments and examples of one. `<product>` is the
slug or the name of a product (`orkosi products list` shows it).

| Command                                                                           | What it does                                                        | Example                                                                       |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `login`, `logout`, `whoami`                                                       | Sign in with an API key, sign out, show who is signed in            | `orkosi whoami`                                                               |
| `credits`                                                                         | The credit balance of the workspace                                 | `orkosi credits --json`                                                       |
| `products list`                                                                   | The products of the workspace                                       | `orkosi products list --status active --json`                                 |
| `products get <product>`                                                          | One product                                                         | `orkosi products get my-app`                                                  |
| `status <product>`                                                                | Where the product is deployed and how its last deploys went         | `orkosi status my-app`                                                        |
| `deploy <product> [--env dev\|production]`                                        | Deploy the latest code (to dev unless `--env production`)           | `orkosi deploy my-app --env production --yes`                                 |
| `promote <product>`                                                               | Release what is on dev to production                                | `orkosi promote my-app`                                                       |
| `deployments list <product> [--env] [--limit]`                                    | The recent deployments of one environment                           | `orkosi deployments list my-app --env dev --limit 5 --json`                   |
| `rollback <product> [<deployment>] --env dev\|production`                         | Go back to an earlier deployment (the previous good one by default) | `orkosi rollback my-app 412 --env production --yes`                           |
| `pause <product> --env dev\|production`                                           | Pause the hosting of one environment                                | `orkosi pause my-app --env dev`                                               |
| `resume <product> --env dev\|production`                                          | Resume a paused environment                                         | `orkosi resume my-app --env dev`                                              |
| `logs build <product> [--env]`                                                    | Why the latest build failed, from its build log                     | `orkosi logs build my-app`                                                    |
| `logs runtime <product> [--env] [--lines] [--minutes] [--filter] [--errors-only]` | What the running product logged                                     | `orkosi logs runtime my-app --env dev --lines 200 --minutes 60 --errors-only` |
| `metrics <product> [--env] [--range 1h\|24h\|7d]`                                 | Requests, errors and latency of one environment                     | `orkosi metrics my-app --env dev --range 7d --json`                           |
| `env list <product>`                                                              | The names of the environment variables (never a value)              | `orkosi env list my-app`                                                      |
| `env set <product> <NAME> [<value>] --env dev\|production`                        | Set a variable that is not a secret                                 | `orkosi env set my-app FEATURE_NEW_CHECKOUT true --env dev --yes`             |
| `env unset <product> <NAME> --env dev\|production`                                | Remove a variable                                                   | `orkosi env unset my-app OLD_FLAG --env dev`                                  |
| `domains list <product>`                                                          | The custom domains and the DNS records still to create              | `orkosi domains list my-app`                                                  |
| `domains add <product> <domain> [--env]`                                          | Connect a domain you already own                                    | `orkosi domains add my-app www.example.com`                                   |
| `tasks list <product> [--status]`                                                 | The tasks of a product, newest first                                | `orkosi tasks list my-app --status in_progress --json`                        |
| `tasks create <product> "<text>"`                                                 | Ask for a piece of work on a product                                | `orkosi tasks create my-app "Add a pricing page with three plans"`            |
| `actions [<name>]`                                                                | The actions this server offers, or the input of one                 | `orkosi actions deploy_product`                                               |
| `action <name> --input '<json>'`                                                  | Run any action the server offers                                    | `orkosi action get_launch_checklist --input '{"product_slug":"my-app"}'`      |

Things worth knowing:

- **Changes ask first.** `deploy`, `promote`, `rollback`, `pause`, `resume`, `env set`, `env unset` and `domains add`
  are proposals: the server answers what will happen (for a domain, including the setup fee), the tool shows it and
  asks `Go ahead? [y/N]`, and only a yes sends the confirmation. A no cancels the proposal (exit code 130). `--yes`
  answers for you; without a terminal and without `--yes` nothing is confirmed.
- **A change to the hosting names its environment.** `rollback`, `pause`, `resume`, `env set` and `env unset` stop
  with the flag to pass when `--env` is missing; they never pick an environment for you.
- **`env set` is for values that are not secrets** (a flag, a public address, a mode). The server refuses a secret
  through the API; add those on the Config vars page of the product.
- **The hosting commands follow the server.** Each one runs an action of `POST /api/v1/public/actions/<name>` and first
  reads `GET /api/v1/public/actions`: when the server does not offer the action, or the key lacks its scope, the
  command says so in words instead of a 404. `orkosi action <name>` runs any action the server gains later, without
  a new version of this tool.
- **`logs runtime` prints what the product itself logged**, which can hold personal data or secrets it printed.

## JSON output for scripts and agents

A person gets tables (bold headings on a terminal; no colour when the output is piped or `NO_COLOR` is set).
`--json` prints the answer of the API as one JSON document on stdout and nothing else, so a script or an agent can
read it:

```bash
orkosi products list --json | jq -r '.data[].slug'
orkosi action deploy_product --input '{"product_slug":"my-app","environment":"dev"}' --yes --json
```

Errors go to stderr with the API's code, message and request id:

```
error: This action needs the scope workspace:write.
  code: INSUFFICIENT_SCOPE
  status: 403
  request id: 6f1c0a52
```

With `--json` the error is one JSON line on stderr and stdout stays empty:

```json
{
  "error": {
    "code": "NOT_SIGNED_IN",
    "message": "Not signed in.",
    "status": null,
    "requestId": null,
    "details": [],
    "hint": "Run \"orkosi login\", or set ORKOSI_API_KEY (for CI)."
  }
}
```

| Exit code | Meaning                                               |
| --------- | ----------------------------------------------------- |
| 0         | Done                                                  |
| 1         | The API refused it, or the command line was wrong     |
| 2         | Not signed in (no key, or the server refused the key) |
| 130       | Cancelled at a prompt                                 |

## Configuration

| Setting | Order of precedence                                                                            |
| ------- | ---------------------------------------------------------------------------------------------- |
| API key | `ORKOSI_API_KEY`, then the key saved by `orkosi login`                                         |
| Server  | `--api-url`, then `ORKOSI_API_URL`, then the address saved at login, then `https://orkosi.com` |

| Option                | What it does                                                            |
| --------------------- | ----------------------------------------------------------------------- |
| `--json`              | Print the answer of the API as JSON on stdout, and nothing else         |
| `-y`, `--yes`         | Answer yes when a change asks for a confirmation                        |
| `--debug`             | Print the method, path, status and request id of each request on stderr |
| `--timeout <seconds>` | Give up on a request after this long (default 60)                       |
| `--api-url <url>`     | The Orkosi server (default `https://orkosi.com`)                        |
| `-h`, `--help`        | Show the help                                                           |
| `-v`, `--version`     | Show the version                                                        |

The server address must be `https://`; plain `http://` is accepted for `localhost` only, so a key never crosses a
network in clear. A redirect is never followed.

Every request has a deadline (`--timeout <seconds>`, 60 by default). A `GET` that never got an answer is sent once
more; a request that changes something is sent exactly once. `--debug` prints the method, path, status and request
id of each request on stderr, never a header, a query or a body. Set `NO_COLOR` to print without colour.

## In CI

Set the key as a secret of the CI system and pass it in the environment; nothing is written to disk and nothing
asks a question:

```bash
export ORKOSI_API_KEY="$ORKOSI_KEY_FROM_THE_CI_SECRET_STORE"
orkosi deploy my-app --env dev --yes --json
orkosi status my-app --json
```

A step fails when the command exits with anything but 0. Use a key that carries only the scopes the job needs.

## Development

```bash
npm test    # node --test test/*.test.mjs: a fake API on 127.0.0.1, a temporary HOME, no network
```

`bin/orkosi.js` starts the command and `lib/main.js` holds the command line; one file per group of commands is in
`lib/commands/`.

## Support

[orkosi.com/support](https://orkosi.com/support)

## License

MIT. See [LICENSE](LICENSE).
