# Studio: read this first

The local film editor and render engine. `README.md` has the commands, how a fix asked for in chat is made, how to start a new film, and what things cost. `PLAN.md` is the plan it was built from.

## Rules

- **This repo may be public.** Never commit media, `.env` files, keys, server addresses, SSH details, cloud account names or email addresses. The commit guard (`scripts/check_commit.sh`, run by `hooks/pre-commit`) must pass; private words to block are in `.git/info/forbidden`, which is never committed. Run `scripts/setup.sh` once on a new clone.
- **Fix films through the studio**, never by re-rendering a whole film. Test on one part, and undo test edits exactly (the editor's undo does this).
- **Leave a film's voice, script and meaning alone.** Content rules (sources, licences, wording about real people) are in the project's root `CLAUDE.md`.
- **Never delete the owner's files in a film's `out/` folder.** The studio replaces only its own `<outName>*` files.
- **Renders run on Modal, never on the laptop.** The Modal credit is shared and its spend limit is never raised or suggested. `bin/studio spent` shows the cost so far; `bin/studio stop` stops anything left running.
- **`remotion/Piece.tsx` is part of every piece's label:** changing it re-renders every shot of every film. Change it only on purpose.
- **The editor server** listens on this laptop only, refuses other sites, and serves only media files from the film folder. Keep it that way.
- The laptop is weak: one heavy job at a time.
