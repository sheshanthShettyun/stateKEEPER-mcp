# statekeeper-mcp

A local MCP server for [OpenCode](https://opencode.ai) that tracks project state as a sequence of git stashes. Numbered revert, golden "native" baseline, named tags, diff preview, patch export, screenshot capture, and audit logging — all without ever pushing to GitHub.

## Install

```bash
git clone https://github.com/sheshanthShettyun/stateKEEPER-mcp.git
cd stateKEEPER-mcp
npm install
```

Then add to your `opencode.json`:

```json
{
  "mcp": {
    "statekeeper": {
      "type": "local",
      "command": ["node", "/path/to/statekeeper-mcp/src/index.mjs"],
      "environment": { "STATEKEEPER_PROJECT": "/path/to/your/project" },
      "enabled": true
    }
  }
}
```

Restart OpenCode.

## Tools

### State Capture
| Tool | What it does |
|---|---|
| `save_state` | Shelves current changes as a numbered git stash (step-1, step-2, ...) |
| `save_native` | Saves the diff from HEAD as `.statekeeper/native.patch` — your golden baseline |
| `tag_state "name"` | Named checkpoint saved as `.statekeeper/name.patch` |

### Revert
| Tool | What it does |
|---|---|
| `revert_step N` | Pops N stashes — `revert_step 3` = undo 3 changes |
| `revert_native` | Checks out clean, applies the native patch — back to baseline |
| `revert_tag "name"` | Restore to a named tag |

### Inspection
| Tool | What it does |
|---|---|
| `list_states` | Native, tags, steps, counts |
| `get_status` | Dirty files, step count, native set? |
| `diff_state` | Diff between any two states — `native→head`, `step-3→step-5` |
| `history_log` | Full timeline of every save/revert with timestamps |

### Export & Maintenance
| Tool | What it does |
|---|---|
| `export_state` | Dump a state as `.patch` file |
| `reset_states` | Clear all steps. `keepNative=true` preserves baseline |
| `save_screenshot` | Full-page PNG screenshot of your running app (Puppeteer) |

## How It Works

Native and tag states are stored as **patch files** in `.statekeeper/`, not git refs. This means:

- `revert_native` always works — even after stashes are cleared or popped
- Patches survive `git stash clear`, rebases, and branch switches
- Zero git commits or pushes are ever created

Step states use **git stash** for numbered undo. Each `save_state` pushes a stash; each `revert_step N` pops N stashes in reverse.

## Contributing

This is open source — **PRs welcome.** Things that could make statekeeper better:

- [ ] Watch mode — auto-save on every file change
- [ ] File-level scoping — save/revert specific files only
- [ ] Branch-aware state — maintain independent step stacks per branch
- [ ] Conflict resolution UI — when stash apply partially fails
- [ ] Video recording — capture a GIF of changes between states
- [ ] Remote backup — sync `.statekeeper/` to cloud storage
- [ ] Multi-project sessions — track multiple repos simultaneously
- [ ] VS Code extension — visual state timeline in the sidebar

Ideas, bugs, or improvements? Open an issue or send a PR.
