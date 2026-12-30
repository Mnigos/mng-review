# ADR 0006: The workflow runs on `pull_request_target` in shadow mode

**Status:** Proposed; amended 2026-12-30 (how the engine is loaded, `edited`, `review-environment`)
**Date:** 2026-11-18

## Context

Stage 3 runs the review in GitHub Actions. The review needs the endpoint URL and key as secrets. A `pull_request` run from a fork gets no secrets, and a run from a branch of the same repository gets them but uses the workflow file from the pull request's head, so the pull request can change the workflow that holds the secrets. `pull_request_target` runs the workflow file from the base branch with secrets, which is safe only as long as nothing from the pull request runs. Before the review posts anything (stage 4), its findings and cost need to be watched on real pull requests without disturbing them.

## Decision

- The caller triggers the reusable workflow on `pull_request_target` (`opened`, `synchronize`, `reopened`, `ready_for_review`, `edited`) with `permissions: contents: read`, and owns the concurrency group, one per pull request with `cancel-in-progress: true`. An `edited` event starts the job only when it changed the base branch, since the rules and the diff come from there; the caller gives other edits a group of their own, so a new title cancels no review.
- Only a pull request from the caller's own repository starts the job. The job checks out the caller's base commit only, with full history and without persisted credentials, and fetches the head commit's objects with the job token passed in the environment. The head is never checked out. Nothing from the caller's repository is installed, built or run; the runner downloads the engine from the called workflow's own repository at its own commit, because the workflows name their actions with the self-repository reference `$/.github/actions/<name>`, and the job installs it with `--production --ignore-scripts`. The caller's pinned SHA therefore decides the workflow and the engine together, and a private copy of this repository works once its Actions access setting allows the caller: the caller's job token could not check it out. Bun starts in the engine's directory with `--no-env-file`, so no `bunfig.toml`, `.env` or `tsconfig.json` of the caller's repository is read, and git is pointed at the caller's checkout through `MNG_REVIEW_REPO_DIR`. GitHub Enterprise Server has no such reference, so the job fails there before any step.
- `review-environment` names the environment of the job that holds the endpoint secrets, empty by default. An environment only the default branch may use keeps the key from a workflow someone pushes to another branch, which a repository secret does not. The job sets `deployment: false`, so no review is recorded as a deployment. GitHub leaves a secret the environment lacks empty without an error, and an empty endpoint would pass as offline, so with an environment set the job fails on an empty `llm-url` or `llm-key`. GitHub creates an environment that does not exist, with no branch rule, so a mistyped name is caught only when no repository or organization secret of the same name is left; the README says to remove those.
- GitHub takes the workflow file from the default branch for every pull request, whatever its base. `.mng/` is read from the base commit. A pull request cannot change the rules it is judged by.
- Fork pull requests are skipped twice: the job's `if` keeps them from the secrets and the tailnet, and the entry skips them before it reads the rules.
- The job log gets one line per run; git output and endpoint messages in it lose control characters and workflow-command markers, so they cannot act as commands.
- Title, body and labels reach the models only as fenced data. Every text in the job summary that comes from a model or the repository is escaped, and URLs become code, so it cannot add links, images or HTML.
- Shadow mode: the result goes to the job summary, and as JSON to the artifact `mng-review-result` (kept 14 days) so real runs can be analysed through the API; the endpoint's masked values are replaced in that file. No comment, review, check run or status is created. The job exits 0 whatever the findings and when the endpoint is offline (`GET /models` unreachable, timed out, 401, 403, 429 or 5xx; also when the URL is not set); 2 when `.mng/` at the base commit or the event is invalid, naming the file or key; 1 when git cannot read the change.
- The endpoint URL and key are registered with `::add-mask::` before anything else and never printed.
- An optional ephemeral tailnet node, with tags the caller gives, reaches an endpoint that is not on the internet. It joins with `--shields-up` and then turns subnet routes off (`tailscale set --accept-routes=false`). The tailnet's access rules decide what that node can reach; the documentation asks for a tag that reaches only the endpoint's host and port and an OAuth client limited to that tag.

## Consequences

- Same-repository pull requests get a review without the pull request being able to change the workflow, the rules or the code that runs.
- A pull request that edits `.mng/` is judged by the old rules; its new rules apply after it merges.
- A compromised job could read the endpoint key and, with Tailscale, reach what the node's tags allow. The job runs no pull request code, its token is read-only, and the tag should allow the endpoint only.
- Fork contributors get no review until a later stage adds an opt-in for them.
- A self-hosted runner needs version 2.336.0 or newer for the self-repository reference.
- Rejected: a token secret for checking out a private copy (one more credential to store and rotate, for what the reference does without one); `pull_request` (fork runs have no secrets, same-repository runs use the head's workflow file); checking out the head (the engine would read files from a tree the pull request controls, and a later step could run them); `workflow_run` after a `pull_request` run (two workflows and an artifact hand-off for the same guarantees).

## Related

- `docs/spec.md`: Running it, CI in shadow mode
- `.github/workflows/review.yml`
