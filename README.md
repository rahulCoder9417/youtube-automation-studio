# Studio

A local film editor and render engine for the long YouTube films made in this project.

**The rule: never redo work that hasn't changed.** Every shot of a film is rendered once and stored under a label that says exactly what it shows. A change renders only the shots it touches. Sound is mixed on the laptop with no picture render. The film is joined without re-encoding.

This is a work in progress. The build plan is in [PLAN.md](PLAN.md).

## Set-up (once)

```bash
scripts/setup.sh
```

This turns on the commit guard (below) and installs the packages.

## What never goes in git

The repo may be public. So:

- No videos, photos, sound or fonts. Media stays on disk (and on the server), and films point to it by path.
- No `.env` files, keys or passwords.
- No server addresses, logins, account names or email addresses.

`scripts/check_commit.sh` runs before every commit and refuses files that break these rules. Run `scripts/check_commit.sh --all` to check everything git tracks. Private words to block (server address, emails, account names) go in `.git/info/forbidden`, which is never committed.
