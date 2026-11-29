// Records commands typed in Fledge's own shell tabs. The shell is started with a prompt hook that
// writes a private OSC sequence (ESC ] 6973 ; <nonce> ; <kind> BEL) at each prompt; the server
// reads those out of the terminal output and removes them, so the user never sees them. The
// user's profile files are only read, never changed.
//   A           the prompt is about to be drawn (the shell is ready)
//   B           a command line was accepted (its output follows)
//   D;<exit>;<base64 command line>   the command finished
import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";

export const MARKER_CODE = "6973";
/** Kept of a command's output; matches the event text limit. */
export const MAX_OUTPUT_CHARS = 16 * 1024;
const MAX_CAPTURE_CHARS = 256 * 1024;

export type ShellFlavor = "powershell" | "bash" | "zsh";

export function shellFlavor(file: string): ShellFlavor | null {
  // Split on both separators: a Windows path keeps its backslashes when read on another system.
  const name = file.split(/[\\/]/).pop()!.toLowerCase().replace(/\.exe$/, "");
  if (name === "powershell" || name === "pwsh") return "powershell";
  if (name === "bash") return "bash";
  if (name === "zsh") return "zsh";
  return null;
}

export const newNonce = () => randomBytes(12).toString("hex");

export function powershellScript(nonce: string): string {
  // Works in Windows PowerShell 5.1 and PowerShell 7: no `e escapes, no ?? or ternaries.
  return `
$global:__fledgeNonce = '${nonce}'
$global:__fledgeStarted = $false
$global:__fledgeLastId = $null
function global:__fledgeMark([string]$body) {
  [Console]::Write([string][char]27 + ']${MARKER_CODE};' + $global:__fledgeNonce + ';' + $body + [string][char]7)
}
$global:__fledgePrompt = $function:prompt
function global:prompt {
  $ok = $?
  $code = $global:LASTEXITCODE
  $h = Get-History -Count 1
  # The first prompt follows this setup script, which history holds as its first entry.
  if (-not $global:__fledgeStarted) {
    $global:__fledgeStarted = $true
    if ($h) { $global:__fledgeLastId = $h.Id }
  } elseif ($h -and $h.Id -ne $global:__fledgeLastId) {
    $global:__fledgeLastId = $h.Id
    $exit = 1
    if ($ok) { $exit = 0 } elseif ($code -is [int] -and $code -ne 0 -and $code -ne $global:__fledgeCodeBefore) { $exit = $code }
    __fledgeMark ('D;' + $exit + ';' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($h.CommandLine)))
  }
  if (-not $global:__fledgeKeys -and (Get-Module PSReadLine)) {
    $global:__fledgeKeys = $true
    Set-PSReadLineKeyHandler -Key Enter -ScriptBlock {
      __fledgeMark 'B'
      [Microsoft.PowerShell.PSConsoleReadLine]::AcceptLine()
    }
  }
  $global:__fledgeCodeBefore = $code
  __fledgeMark 'A'
  $global:LASTEXITCODE = $code
  & $global:__fledgePrompt
}
`;
}

const POSIX_MARK = `__fledge_mark() { printf '\\033]${MARKER_CODE};%s;%s\\007' "$__fledge_nonce" "$1"; }`;

export function bashScript(nonce: string): string {
  return `[ -f /etc/bash.bashrc ] && . /etc/bash.bashrc
[ -f "$HOME/.bashrc" ] && . "$HOME/.bashrc"
__fledge_nonce='${nonce}'
${POSIX_MARK}
# A command is seen through its history entry, so history has to take every command, also a
# repeated one. Entries the user's own HISTCONTROL would have left out are removed again below.
__fledge_histcontrol="\${HISTCONTROL-}"
HISTCONTROL=
__fledge_entry='^[[:space:]]*([0-9]+)[* ] (.*)$'
__fledge_last=0
__fledge_kept=
__fledge_started=
__fledge_prompt() {
  local code=$? num cmd drop=
  if [[ "$(HISTTIMEFORMAT= builtin history 1)" =~ $__fledge_entry ]]; then
    num="\${BASH_REMATCH[1]}"
    cmd="\${BASH_REMATCH[2]}"
    if [ -z "$__fledge_started" ]; then
      # The first prompt. bash loads the history file after this file has run, so only now can
      # the last entry be seen: a command from an earlier day, which was not typed here and must
      # never be reported.
      __fledge_last="$num"
      __fledge_kept="$cmd"
    elif [ "$num" != "$__fledge_last" ]; then
      __fledge_mark "D;$code;$(printf '%s' "$cmd" | base64 | tr -d '\\n')"
      case "$__fledge_histcontrol" in
        *ignorespace*|*ignoreboth*) case "$cmd" in ' '*) drop=1 ;; esac ;;
      esac
      case "$__fledge_histcontrol" in
        *ignoredups*|*ignoreboth*) [ "$cmd" = "$__fledge_kept" ] && drop=1 ;;
      esac
      if [ -n "$drop" ]; then
        builtin history -d "$num"
        __fledge_last=$((num - 1))
      else
        __fledge_last="$num"
        __fledge_kept="$cmd"
      fi
    fi
  fi
  __fledge_started=1
  __fledge_mark A
  return $code
}
PROMPT_COMMAND="__fledge_prompt\${PROMPT_COMMAND:+;$PROMPT_COMMAND}"
PS0='$(__fledge_mark B)'"\${PS0:-}"
`;
}

export function zshFiles(nonce: string, userZdotdir: string): Record<string, string> {
  const source = (file: string) => `[ -f "${userZdotdir}/${file}" ] && ZDOTDIR="${userZdotdir}" . "${userZdotdir}/${file}"`;
  return {
    ".zshenv": source(".zshenv"),
    ".zshrc": `${source(".zshrc")}
ZDOTDIR="${userZdotdir}"
__fledge_nonce='${nonce}'
${POSIX_MARK}
__fledge_preexec() { __fledge_cmd="$1"; __fledge_mark B; }
__fledge_precmd() {
  local code=$?
  if [ -n "\${__fledge_cmd+x}" ]; then
    __fledge_mark "D;$code;$(printf '%s' "$__fledge_cmd" | base64 | tr -d '\\n')"
    unset __fledge_cmd
  fi
  __fledge_mark A
}
precmd_functions=(__fledge_precmd $precmd_functions)
preexec_functions+=(__fledge_preexec)
`,
  };
}

export interface IntegratedShell {
  readonly file: string;
  readonly args: string[];
  readonly env: Record<string, string>;
  readonly nonce: string | null;
}

/**
 * The shell command with Fledge's prompt hook, or the plain command (nonce null) for a shell it
 * cannot integrate. `dir` holds the rc files bash and zsh need.
 */
export async function integrateShell(
  shell: { file: string; args: string[] },
  dir: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<IntegratedShell> {
  const nonce = newNonce();
  switch (shellFlavor(shell.file)) {
    case "powershell": {
      const encoded = Buffer.from(powershellScript(nonce), "utf16le").toString("base64");
      return { file: shell.file, args: ["-NoLogo", "-NoExit", "-EncodedCommand", encoded], env: {}, nonce };
    }
    case "bash": {
      await mkdir(dir, { recursive: true });
      const rc = join(dir, "bashrc");
      await writeFile(rc, bashScript(nonce), "utf8");
      return { file: shell.file, args: ["--rcfile", rc, "-i"], env: {}, nonce };
    }
    case "zsh": {
      const zdotdir = join(dir, "zsh");
      await mkdir(zdotdir, { recursive: true });
      for (const [name, text] of Object.entries(zshFiles(nonce, env.ZDOTDIR ?? env.HOME ?? ""))) {
        await writeFile(join(zdotdir, name), text, "utf8");
      }
      return { file: shell.file, args: ["-i"], env: { ZDOTDIR: zdotdir }, nonce };
    }
    default:
      return { ...shell, env: {}, nonce: null };
  }
}

export type Marker =
  | { readonly kind: "A" }
  | { readonly kind: "B" }
  | { readonly kind: "D"; readonly exitCode: number | null; readonly command: string };

const PREFIX = `\x1b]${MARKER_CODE};`;

/** Removes escape codes and carriage-return redraws from captured terminal output. */
export function cleanOutput(raw: string): string {
  const text = raw
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\x1b[@-Z\\-_]/g, "")
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "")
    .replace(/\r+\n/g, "\n");
  // A lone carriage return rewrites its line: keep what was written last.
  const lines = text.split("\n").map((line) => line.split("\r").pop()!.trimEnd());
  return lines.join("\n").replace(/^\n+|\n+$/g, "");
}

function parseMarker(body: string): Marker | null {
  if (body === "A" || body === "B") return { kind: body };
  const match = /^D;(-?\d+)?;([A-Za-z0-9+/=]*)$/.exec(body);
  if (match === null) return null;
  return {
    kind: "D",
    exitCode: match[1] === undefined ? null : Number(match[1]),
    command: Buffer.from(match[2]!, "base64").toString("utf8"),
  };
}

export interface FinishedCommand {
  readonly command: string;
  readonly exitCode: number | null;
  readonly output: string;
  readonly startedAt: number;
  readonly finishedAt: number;
}

/**
 * Splits a shell's output into what the user sees (markers removed, also when split across
 * chunks) and the commands the markers report, each with the output written while it ran.
 */
export class CommandTracker {
  readonly #nonce: string;
  #pending = "";
  #capture = "";
  /** Whether the capture started at the accepted command line (B) or at the prompt (A). */
  #from: "A" | "B" | null = null;
  #startedAt = Date.now();
  ready = false;

  constructor(nonce: string) {
    this.#nonce = nonce;
  }

  feed(chunk: string, now = Date.now()): { visible: string; commands: FinishedCommand[] } {
    let text = this.#pending + chunk;
    this.#pending = "";
    let visible = "";
    const commands: FinishedCommand[] = [];
    for (;;) {
      const start = text.indexOf(PREFIX);
      if (start < 0) {
        // Hold back a tail that could be the start of a marker split across chunks.
        const keep = partialPrefixLength(text);
        this.#see(text.slice(0, text.length - keep));
        visible += text.slice(0, text.length - keep);
        this.#pending = text.slice(text.length - keep);
        break;
      }
      const end = text.indexOf("\x07", start);
      if (end < 0) {
        this.#see(text.slice(0, start));
        visible += text.slice(0, start);
        this.#pending = text.slice(start);
        if (this.#pending.length > 64 * 1024) {
          // Not a marker after all; let it through.
          visible += this.#pending;
          this.#pending = "";
        }
        break;
      }
      this.#see(text.slice(0, start));
      visible += text.slice(0, start);
      const body = text.slice(start + PREFIX.length, end);
      text = text.slice(end + 1);
      const separator = body.indexOf(";");
      // A sequence with another nonce (printed by a command, say) is hidden and ignored.
      if (separator < 0 || body.slice(0, separator) !== this.#nonce) continue;
      const marker = parseMarker(body.slice(separator + 1));
      if (marker === null) continue;
      const finished = this.#apply(marker, now);
      if (finished !== null) commands.push(finished);
    }
    return { visible, commands };
  }

  #see(text: string): void {
    if (this.#from === null || text === "") return;
    this.#capture = (this.#capture + text).slice(-MAX_CAPTURE_CHARS);
  }

  #apply(marker: Marker, now: number): FinishedCommand | null {
    if (marker.kind === "A") {
      this.ready = true;
      this.#from = "A";
      this.#capture = "";
      this.#startedAt = now;
      return null;
    }
    if (marker.kind === "B") {
      this.#from = "B";
      this.#capture = "";
      this.#startedAt = now;
      return null;
    }
    let output = cleanOutput(this.#capture);
    // Captured from the prompt: the first line is the prompt and the typed command.
    if (this.#from === "A") output = output.includes("\n") ? output.slice(output.indexOf("\n") + 1) : "";
    const finished = {
      command: marker.command.trim(),
      exitCode: marker.exitCode,
      output: output.length > MAX_OUTPUT_CHARS ? output.slice(-MAX_OUTPUT_CHARS) : output,
      startedAt: this.#startedAt,
      finishedAt: now,
    };
    this.#from = null;
    this.#capture = "";
    return finished.command === "" ? null : finished;
  }
}

function partialPrefixLength(text: string): number {
  for (let length = Math.min(PREFIX.length - 1, text.length); length > 0; length -= 1) {
    if (PREFIX.startsWith(text.slice(text.length - length))) return length;
  }
  return 0;
}
