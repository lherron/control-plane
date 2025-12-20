tmux is a solid answer **if** what you want is: (1) a real PTY that you can also *watch* as a human, plus (2) a reasonably clean CLI surface to *inject keystrokes* and *snapshot what’s on screen*. With TUIs like Codex CLI (explicitly a full-screen terminal UI) you’ll almost certainly be dealing with the terminal **alternate screen**, so you need to plan for that.  [oai_citation:0‡OpenAI Developers](https://developers.openai.com/codex/cli/features/)

Where tmux is *not* ideal: if you want a perfect “expect-like” stream of semantic events from the app (prompt-ready, token-by-token output, etc.). tmux can give you output, but it’s either “rendered screen text” (snapshot) or “raw byte stream” (ANSI + cursor movement) unless you build more plumbing.

## Minimal tmux “I/O host” setup (basically zero chrome)

You can get *almost no visible tmux UI* by just turning off the status line. tmux’s own docs even use this as the canonical “remove chrome” example: `set-option -g status off`.  [oai_citation:1‡git.zx2c4.com](https://git.zx2c4.com/wireguard-openbsd/plain/usr.bin/tmux/tmux.1?id=acce302ce645ccc1a3f7f46fb2c399c611e623d8)

Create a dedicated config so you don’t touch your normal tmux:

```tmux
# ~/.tmux-io.conf
set -g status off
set -g mouse off
```

Run a dedicated tmux server so it doesn’t collide with your real sessions (`-L` chooses a different socket name).  [oai_citation:2‡git.zx2c4.com](https://git.zx2c4.com/wireguard-openbsd/plain/usr.bin/tmux/tmux.1?id=acce302ce645ccc1a3f7f46fb2c399c611e623d8)

```sh
# Start a single-session, single-pane host (detached)
tmux -L io -f ~/.tmux-io.conf new-session -d -s io -- codex

# Attach to watch it (looks like a normal terminal; no status bar)
tmux -L io attach -t io
```

Replace `codex` with `claude` / whatever launcher you use.

## Programmatic input: `send-keys`

`send-keys` sends named keys (like `C-a`, `NPage`, `Enter`) and if an argument isn’t recognized as a key name, tmux sends it as literal characters. There’s also `-l` to force literal UTF-8 for key args.  [oai_citation:3‡git.zx2c4.com](https://git.zx2c4.com/wireguard-openbsd/plain/usr.bin/tmux/tmux.1?id=acce302ce645ccc1a3f7f46fb2c399c611e623d8)

Examples:

```sh
# Send a normal one-line message + Enter
tmux -L io send-keys -t io:0.0 "hello from automation" Enter

# Send Ctrl+C
tmux -L io send-keys -t io:0.0 C-c
```

For multiline in Claude Code specifically: their docs list `Ctrl+J` as a “line feed character for multiline”. So you can inject newlines without “submit” by sending `C-j` between lines, then `Enter` to submit.  [oai_citation:4‡Claude Code](https://code.claude.com/docs/en/interactive-mode)

```sh
tmux -L io send-keys -t io:0.0 "line 1" C-j "line 2" Enter
```

## Programmatic read: `capture-pane` (rendered text snapshot)

For TUIs, you usually want the **rendered screen text** (not raw ANSI). tmux’s `capture-pane` is made for this and can print to stdout (`-p`).  [oai_citation:5‡git.zx2c4.com](https://git.zx2c4.com/wireguard-openbsd/plain/usr.bin/tmux/tmux.1?id=acce302ce645ccc1a3f7f46fb2c399c611e623d8)

The crucial flag for full-screen TUIs is `-a`: it captures the **alternate screen** (where full-screen TUIs typically draw). tmux notes that with `-a`, history isn’t accessible.  [oai_citation:6‡git.zx2c4.com](https://git.zx2c4.com/wireguard-openbsd/plain/usr.bin/tmux/tmux.1?id=acce302ce645ccc1a3f7f46fb2c399c611e623d8)

```sh
# Snapshot what’s currently visible in a full-screen TUI (alternate screen)
tmux -L io capture-pane -pt io:0.0 -a
```

For line-oriented programs (not using alt-screen), you often want history too:

```sh
# Last 200 lines of scrollback, joined wrapped lines
tmux -L io capture-pane -pt io:0.0 -S -200 -J
```

Two practical caveats for prompt-driven TUIs:

1) **Tearing / mid-draw snapshots.** TUIs repaint fast; you can capture mid-refresh. The simplest mitigation is: poll until two consecutive captures are identical (or until a regex that indicates “ready” appears), then send input.

2) **Alt-screen has no scrollback (in tmux’s capture).** If your automation needs the full transcript, you’ll usually need the tool’s own logs/transcripts rather than tmux history. Codex, for example, stores transcripts locally and supports resuming conversations.  [oai_citation:7‡OpenAI Developers](https://developers.openai.com/codex/cli/features/)

## If you want streaming output instead of polling

You have two tmux-native ways to go more “eventy,” both still minimal UI-wise:

### Option A: `pipe-pane` (wire pane I/O to your process)
`pipe-pane -O` pipes pane output to a shell command’s stdin; `-I` feeds a command’s stdout into the pane “as if typed.”  [oai_citation:8‡git.zx2c4.com](https://git.zx2c4.com/wireguard-openbsd/plain/usr.bin/tmux/tmux.1?id=acce302ce645ccc1a3f7f46fb2c399c611e623d8)

```sh
# Stream raw output bytes (including escape sequences) to a logger
tmux -L io pipe-pane -O -t io:0.0 'cat >> /tmp/io.pane.raw'

# Stop piping
tmux -L io pipe-pane -t io:0.0
```

This is great for logging/debug, but for full-screen TUIs the stream includes cursor-movement ANSI, so you’ll need a terminal emulator parser if you want semantic text.

### Option B: Control mode (a text protocol)
tmux can run a client in “control mode” (`-C` / `-CC`) and then every tmux command you send produces a structured `%begin … %end/%error` block, plus out-of-band notifications.  [oai_citation:9‡git.zx2c4.com](https://git.zx2c4.com/wireguard-openbsd/plain/usr.bin/tmux/tmux.1?id=acce302ce645ccc1a3f7f46fb2c399c611e623d8)

This is a nicer foundation if you’re building a longer-lived controller than “shell out per command,” but it’s more code.

## Recommendation for your use case (Claude Code / Codex CLI prompts)

If your “programmatic read” requirement is basically “detect the current prompt / what’s currently on screen, then type,” tmux + `capture-pane` + `send-keys` is the simplest workable stack with almost zero UI overhead—**just remember `capture-pane -a` for full-screen/alt-screen TUIs** (Codex is explicitly full-screen).  [oai_citation:10‡OpenAI Developers](https://developers.openai.com/codex/cli/features/)

If you need “tail the conversation transcript” reliably over time, don’t fight the alt-screen limitation—use the tool’s own transcript storage when available (Codex does this) and use tmux mainly for *driving* and *watching*.  [oai_citation:11‡OpenAI Developers](https://developers.openai.com/codex/cli/features/)
