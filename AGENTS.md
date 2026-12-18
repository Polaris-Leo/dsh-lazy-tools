# Lazy Tools development workflow

After completing a change, run `pnpm run check`, then pack the current checkout with `npm pack --ignore-scripts` into a temporary directory. Verify that the archive contains the built plugin and its Cordis patch.

Install the archive with the locally installed DeepSeek Harness CLI. Use `DSH_BIN` when supplied, the Desktop bundle's CLI at `/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh` on macOS when available, or `dsh` on `PATH`. Record `dsh --version` and use a temporary `DSH_HOME` for the verification profile.

Start the isolated profile, confirm the bundle is active, and exercise the changed feature through its real host entry point. Use a local fixture or mock provider for repeatable behavior. For tool visibility changes, verify the next model request advertises the expected tools and accepts the intended calls. For configuration changes, check the applicable startup or live-update behavior. Package checks and a successful Web startup alone do not establish feature correctness.

After the local installation and functional checks pass, commit and push the development branch, then open a PR or update its existing PR. Record the DSH version, profile, and verified behaviors in the PR. If validation fails, diagnose and retry it before opening the PR. Report any blocker that prevents local verification. Publishing requires a separate request.
