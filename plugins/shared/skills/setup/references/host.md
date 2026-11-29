# Prepare the archive host

## Checkout and prerequisites

For a fresh public install, follow section 1 of [exomem.io/setup](https://exomem.io/setup). Fetch
tag `v0.1.0` and check that `git rev-parse HEAD` equals `462c6bc3867bcc347fe115bc60aafa966f0069aa`
before running checkout code. Stop on mismatch. For an owner-supplied checkout or bundle, verify the
requested revision on the target and use its own scripts, source registry and docs.

On Windows check `wsl --status` and `wsl --list --verbose`. A fresh PC can need both the WSL
runtime and a Linux distribution. Use `wsl --install` in elevated PowerShell. If the bootstrap
command only prints installation instructions or the Store is unavailable over SSH, follow
[Microsoft's offline install steps](https://learn.microsoft.com/en-us/windows/wsl/install#offline-install).
Use the Microsoft-signed WSL MSI for the host architecture with `msiexec /i <path> /qn /norestart`.
Enable Virtual Machine Platform with `/norestart` and verify the chosen distribution's `.wsl`
download against the SHA-256 in Microsoft's distribution list.

Coordinate a required restart with the user alongside the source handoff. Reconnect after the
restart and check the distro list again. If the distro is missing, use `wsl --install -d <distro>`
or, for the offline path, `wsl --install --from-file <path> --no-launch`.
Finish first-launch account setup and verify
`wsl --list --verbose` shows version 2 for that distro. Keep the checkout in the Linux user's
home directory and run Exomem commands there. Verify Docker Compose can reach the daemon and, for
NVIDIA, that `nvidia-smi` works inside the distro.
[GPU access in WSL](https://learn.microsoft.com/en-us/windows/ai/directml/gpu-cuda-in-wsl)

Check Git, Node 22, the pnpm version in `package.json`, Docker with Compose, and uv for host-native
embeddings. Check free disk for the selected exports, database and model cache, available RAM inside
the runtime and GPU memory. Install missing prerequisites with the user's package manager within the
agreed scope.

For a fresh primary clone run `pnpm project:setup` to create the local Compose database, generate
Prisma and apply migrations. For an existing installation inspect its mode and run
`pnpm project:doctor` first. Preserve working configuration and use the matching repair path in
`docs/setup.md`. Run `pnpm project:smoke` in the Linux or macOS checkout for a fresh install.

## Verify embeddings before bulk import

For CUDA or Apple Silicon use `pnpm embed:service:install` and keep `pnpm embed:service` running on
the archive host across imports and queries. For a CPU-only Compose setup, the bundled alternative
is `EXOMEM_STACK_EMBEDDINGS_CPU=true` in the host's `.env` and `pnpm stack:up`. Use a local endpoint
for personal data.

Start with the checkout's default model. Read `/healthz` at the service origin and POST a single
invented input such as `{"input":["A train leaves at noon."]}` to the configured `/v1/embeddings`
endpoint. Verify the reported device, model and returned vector length against the ingest and query
settings. Check the service log for CPU fallback before reporting GPU success. If a GPU host reports
CPU, check GPU visibility in that runtime and CUDA availability in the service's own PyTorch
environment.

For memory errors, lower `EMBEDDING_BATCH_SIZE` in the host's `.env`, restart the service and retry
the probe and a small import. On a fresh index that still cannot fit the model, the host-native
service supports `EMBEDDING_MODEL_NAME=sentence-transformers/all-MiniLM-L6-v2` (384 dimensions). Use
the same model for the service, import and query, remove any stale dimension override and verify the
probe again. With an existing index or a planned transfer of stored vectors, preserve its model when
possible. Get the owner's decision before switching models if that entails re-embedding.
Machine-specific settings belong in the host's `.env`.
