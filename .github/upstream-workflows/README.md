# Upstream workflows (parked)

These are the CI, release and docs workflows of the upstream project
[jackwener/OpenCLI](https://github.com/jackwener/OpenCLI). They are kept here
unchanged for reference, but GitHub Actions only runs files under
`.github/workflows/`, so they do **not** run in this repository.

They publish the `@jackwener/opencli` npm package, build the Browser Bridge
extension and notify the upstream website — none of which belongs to honamweb,
which is deployed by Vercel from `main`.

To use one of them here, move it back to `.github/workflows/` and adjust its
secrets and triggers first.
