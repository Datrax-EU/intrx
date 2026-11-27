# Contributing

Issues and pull requests are welcome on GitHub.

- Run the checks before you open a pull request: `npm run check && npm test` (Node.js 20.3 or later).
- IntrX has no dependencies and reads no environment variables. Please keep it that way: configuration comes in as options.
- A change to what the model sees (a request field, a message, a text) needs a test that shows it, and a line in `CHANGELOG.md`.

The project is developed in a private repository and mirrored here, so an accepted
pull request is merged there and shows up in the next sync, with you as its author.
