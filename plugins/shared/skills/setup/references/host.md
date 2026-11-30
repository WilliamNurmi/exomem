# Prepare the archive host

## Checkout and prerequisites

Look for a checkout at the user-supplied path, the current workspace's Git root, paths referenced
by an existing Exomem MCP connection or link service, and `~/Exomem`. On Windows, check WSL's
distribution list first and inspect those locations in the installed Linux environments as well
as any Windows-side workspace the user supplied. Identify Exomem by its Git origin or supplied
bundle and its `project:setup` script. Inspect the revision and local setup mode without printing
credentials. Prefer the configured archive. Resolve competing configured archives with the user.

For a fresh install, clone into `~/Exomem` in the archive runtime (the Linux user's home on
Windows). If an unrelated directory occupies that path, choose an unused sibling. For the public
release, use the clone command in section 1 of [exomem.io/setup](https://exomem.io/setup) with
the chosen path. Check that tag `v0.1.0` resolves to the checked-out commit
`462c6bc3867bcc347fe115bc60aafa966f0069aa` before running checkout code. Stop on mismatch.
For a supplied revision or bundle, check out and verify the requested commit on the target.
Use a separate checkout if switching would disturb local changes. Use the selected checkout's
own scripts, source registry and docs.

## Choose and provision a runtime on Windows

Use the archive owner's existing Windows login for the installation and data. Leave platform-managed
sandbox accounts under the platform's control. WSL distributions are registered per user.
Check `wsl --status` and `wsl --list --verbose` in that user's session with a bounded wait. On
a fresh PC, `wsl.exe` may only display installation instructions. Inventory any accessible,
persistent Linux guest on this PC and any Docker installation and its active engine.
Check the shell identity and elevation independently of the agent's tool permissions.
If CIM hardware queries are unavailable, use OS-reported memory, processor information
and `nvidia-smi` where available. Recheck tool versions inside the eventual guest.

Prefer a working WSL 2 distribution or an existing Linux VM that can run the checkout, Compose
and the embedding service. For a VM managed by Hyper-V, VMware or another installed hypervisor,
verify guest access, persistent disk, a way to stage the selected files, and GPU access if the
user needs accelerated embeddings. Docker Desktop can supply the Linux container engine. Exomem's
application scripts also need a usable host shell outside Docker Desktop's internal engine VM.

For a fresh PC, recommend **WSL 2** with Ubuntu by default. WSL 2 provides the Linux kernel used
by the standard Docker and NVIDIA CUDA setup. If you find WSL 1, propose a separate WSL 2 distro
or conversion of the existing distro after backing up its data. Choose a different local Linux
guest when it better meets the workload or WSL 2 is unavailable. Include creating or converting a
guest, its storage and any reboot in the same proposal as the source choices.
[Compare WSL versions](https://learn.microsoft.com/en-us/windows/wsl/compare-versions)

After approval, run `wsl --install` through an authorized administrator session belonging to the
owner. If a different administrator enables the machine-wide runtime, use
`wsl --install --no-distribution` there and install the distro from the owner's session.
[WSL installation options](https://learn.microsoft.com/en-us/windows/wsl/basic-commands#install)
If the bootstrap command only prints installation instructions or the Store is unavailable, follow
[Microsoft's offline install steps](https://learn.microsoft.com/en-us/windows/wsl/install#offline-install).
Use the Microsoft-signed WSL MSI for the host architecture with `msiexec /i <path> /qn /norestart`.
Enable Virtual Machine Platform with `/norestart` and verify the chosen distribution's `.wsl`
download against the SHA-256 in Microsoft's distribution list.

If elevation is unavailable, keep only the privileged step pending. Continue selected export
requests and staging. Give the user the smallest administrator action the platform requires.
Track installation, Virtual Machine Platform activation, restart and owner distro
registration separately. A DISM exit code of 3010 means the feature needs a restart.
Use the agreed restart window once the installer has run and Windows needs one. On resume, check
the distro list yourself. If the distro is missing, use `wsl --install -d <distro>`
or, for the offline path, `wsl --install --from-file <path> --no-launch`.
Finish the interactive first launch before starting guest package installation. Hand over any interactive credential prompt, then verify
`wsl --list --verbose` shows version 2 for that distro. Keep the checkout in the Linux user's
home directory and run Exomem commands there. Verify Docker Compose can reach the daemon and, for
NVIDIA, that `nvidia-smi` works inside the distro.
[GPU access in WSL](https://learn.microsoft.com/en-us/windows/ai/directml/gpu-cuda-in-wsl)

## Install and verify Exomem

Check Git, Node 22, the pnpm version in `package.json`, Docker with Compose, zip and unzip for the smoke suite, and uv for host-native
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

Report dependency downloads, model download and warm-up as separate stages when first startup
takes time. On resume, check the database, embedding endpoint and pairing/relay status again.
WSL session services may have stopped. Restart missing services using the existing configuration
and repeat the embedding probe and live assistant read.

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
