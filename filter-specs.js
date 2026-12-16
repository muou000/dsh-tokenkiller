// Built-in command-output filters for dsh-tokenkiller: one data table of "specs".
//
// Data source: RTK's TOML declarative filters (github.com/rtk-ai/rtk), re-shaped as plain JS
// objects so the plugin ships without a TOML parser and without any runtime dependency.
// Design trade-offs:
// - Every rule is line-local: lines are only dropped, truncated or replaced in place, never
//   reordered or merged, so one diagnostic line keeps its original text and its position.
// - Matching stays narrow (the command token must sit at a shell boundary, POSIX and
//   Windows/PowerShell spellings both listed) and prefers a false negative over mangling an
//   unrelated command.
// - Failure evidence is protected: a line carrying error/warning/failed/panic tokens is never
//   dropped, and a success one-liner (short) is skipped as soon as the output mentions a failure.
// - applySpec returns the original text unless the result is strictly shorter, and never
//   swallows output into nothing unless the spec names an onEmpty replacement.
// - Everything here is synchronous and pure: no imports, no I/O, no logging.

const BLANK_LINE = /^\s*$/

// Progress meters, spinners and byte counters shared by the noisy installers and builders.
const PROGRESS_NOISE = [
  /[\u2501\u2581-\u259f]{2,}/,
  /[\u280b\u2819\u2839\u2838\u283c\u2834\u2826\u2827\u2807\u280f]/,
  /^\s*\d{1,3}%\s*(?:\[|=|\(|$)/,
  /^\s*\d[\d.,]*\s*(?:[kKMGT]i?B|B)\s*\/\s*\d/i,
  /^\s*[-\\|/]\s*$/,
]

export const SPEC_FILTERS = [
  {
    name: 'git-add',
    match: /(?:^|[\s;&|(])git\s+add\b/i,
    exclude: /(?:^|\s)(?:-n|--dry-run|--patch|-p|--verbose|-v|--intent-to-add)(?:\s|$)/i,
    stripAnsi: true,
    drop: [BLANK_LINE],
    onEmpty: 'git add: ok',
  },
  {
    name: 'git-commit',
    // Keeps the "[main abc1234] subject" line plus the diffstat instead of collapsing to one
    // word: the diffstat is the only evidence that the whole change set was committed.
    match: /(?:^|[\s;&|(])git\s+commit\b/i,
    exclude: /(?:^|\s)(?:--dry-run|--porcelain)(?:\s|$)/i,
    stripAnsi: true,
    drop: [BLANK_LINE, /^\s*(?:create|rename|copy|delete) mode \d+ \S+$/],
    truncateLineAt: 200,
  },
  {
    name: 'git-push',
    match: /(?:^|[\s;&|(])git\s+push\b/i,
    exclude: /(?:^|\s)(?:--dry-run|--porcelain|--verbose|-v)(?:\s|$)/i,
    stripAnsi: true,
    short: [
      [/^(?:[^\n]*\n)*To\s+\S+[^\n]*\n(?:[ \t]+[^\n]*->[^\n]*\n?)+$/i, 'git push: ok'],
      [/^Everything up-to-date\.?$/i, 'git push: up to date'],
    ],
    drop: [
      BLANK_LINE,
      /^\s*(?:Enumerating|Counting|Compressing|Writing)\s+(?:objects|deltas)[^\n]*$/i,
      /^\s*Total \d+ \(delta \d+\)[^\n]*$/i,
    ],
  },
  {
    name: 'git-fetch-clone',
    match: /(?:^|[\s;&|(])git\s+(?:fetch|clone|pull|remote\s+update)\b/i,
    exclude: /(?:^|\s)(?:--dry-run|--verbose|-v)(?:\s|$)/i,
    stripAnsi: true,
    replace: [[/\r+/g, '\n']],
    drop: [
      BLANK_LINE,
      /^\s*(?:remote:\s*)?(?:Enumerating|Counting|Compressing|Writing|Receiving|Unpacking|Resolving|Checking|Total)\s+[^\n]*$/i,
    ],
    tailLines: 40,
    onEmpty: 'git fetch: ok (up to date)',
  },
  {
    name: 'playwright-install',
    // Listed before the generic runners so "npx playwright install" takes this branch.
    match: /(?:^|[\s;&|(])(?:npx\s+)?playwright(?:\.cmd)?\s+install\b/i,
    stripAnsi: true,
    replace: [[/\r+/g, '\n']],
    drop: [BLANK_LINE, ...PROGRESS_NOISE, /^\s*(?:Downloading|Installing dependencies)[^\n]*$/i],
    tailLines: 40,
    truncateLineAt: 240,
    onEmpty: 'playwright install: ok',
  },
  {
    name: 'node-install',
    match: /(?:^|[\s;&|(])(?:npm|pnpm|yarn|bun)(?:\.cmd)?\s+(?:i|install|ci|add)\b/i,
    exclude: /(?:^|\s)(?:--dry-run|--json|--verbose|--loglevel(?:\s+|=)(?:silly|verbose))(?:\s|$)/i,
    stripAnsi: true,
    replace: [[/\r+/g, '\n']],
    drop: [
      BLANK_LINE,
      ...PROGRESS_NOISE,
      /^\s*\[\d+\/\d+\]\s[^\n]*$/i,
      /^\s*(?:Progress|Resolving)\s*:?[^\n]*$/i,
      /^\s*npm\s+(?:WARN|warn|notice)\s+deprecated[^\n]*$/i,
      /^\s*\d+\s+packages? are looking for funding$/i,
      /^\s*run\s+\W*npm fund[^\n]*$/i,
      /^\s*\+{2,}\s*$/,
      /^\s*\+\d+$/,
    ],
    truncateLineAt: 240,
  },
  {
    name: 'npm-script',
    match: /(?:^|[\s;&|(])(?:npm|pnpm|yarn|bun)(?:\.cmd)?\s+(?:run|run-script|exec)\b/i,
    exclude: /(?:^|\s)(?:--json|--verbose)(?:\s|$)/i,
    stripAnsi: true,
    replace: [[/\r+/g, '\n']],
    drop: [
      BLANK_LINE,
      ...PROGRESS_NOISE,
      /^\s*>\s+\S+@\S+[^\n]*$/i,
      /^\s*>\s+(?:build|compile|dev|lint|start|test|typecheck)\b[^\n]*$/i,
    ],
    tailLines: 60,
    truncateLineAt: 240,
  },
  {
    name: 'npx-run',
    match: /(?:^|[\s;&|(])npx(?:\.cmd)?\s+\S/i,
    stripAnsi: true,
    replace: [[/\r+/g, '\n']],
    drop: [BLANK_LINE, ...PROGRESS_NOISE],
    truncateLineAt: 240,
  },
  {
    name: 'python-install',
    match: /(?:^|[\s;&|(])(?:(?:python3?|py)(?:\.exe)?\s+-m\s+pip|pip3?|pipx|poetry|uv(?:\s+pip)?)(?:\.exe)?\s+(?:install|add|sync)\b/i,
    exclude: /(?:^|\s)(?:--dry-run|--json|-v|--verbose)(?:\s|$)/i,
    stripAnsi: true,
    replace: [[/\r+/g, '\n']],
    drop: [
      BLANK_LINE,
      ...PROGRESS_NOISE,
      /^\s*(?:Collecting|Downloading|Using cached|Using|Requirement already satisfied:?)\s[^\n]*$/i,
      /^\s*(?:Already installed|Extracting|Unpacking|Installing collected packages:?)[^\n]*$/i,
      /^\s*(?:Creating virtualenv|Updating dependencies|Resolving packages)[^\n]*$/i,
      /^\s*Package operations:[^\n]*$/i,
    ],
    truncateLineAt: 240,
    onEmpty: 'install: ok',
  },
  {
    name: 'brew-install',
    match: /(?:^|[\s;&|(])brew\s+(?:install|upgrade|reinstall|fetch|update)\b/i,
    stripAnsi: true,
    replace: [[/\r+/g, '\n']],
    drop: [
      BLANK_LINE,
      ...PROGRESS_NOISE,
      /^\s*==>\s*(?:Downloading|Fetching|Pouring)[^\n]*$/i,
      /^\s*(?:Already downloaded|Downloaded)\s[^\n]*$/i,
    ],
    tailLines: 80,
    truncateLineAt: 240,
    onEmpty: 'brew: ok',
  },
  {
    name: 'install-misc',
    match: /(?:^|[\s;&|(])(?:gem\s+install|composer\s+(?:install|require|update))\b/i,
    stripAnsi: true,
    replace: [[/\r+/g, '\n']],
    drop: [
      BLANK_LINE,
      ...PROGRESS_NOISE,
      /^\s*-\s+(?:Installing|Downloading|Unpacking)[^\n]*$/i,
      /^\s*(?:Using version|Nothing to install)[^\n]*$/i,
    ],
    tailLines: 60,
    truncateLineAt: 240,
    onEmpty: 'install: ok',
  },
  {
    name: 'apt-install',
    match: /(?:^|[\s;&|(])(?:sudo\s+)?(?:apt|apt-get|aptitude|dnf|yum|zypper)\s+(?:-y\s+|--yes\s+)?(?:install|upgrade|dist-upgrade|update|full-upgrade)\b/i,
    exclude: /(?:^|\s)(?:--dry-run|-s|-simulate)(?:\s|$)/i,
    stripAnsi: true,
    replace: [[/\r+/g, '\n']],
    drop: [
      BLANK_LINE,
      ...PROGRESS_NOISE,
      /^\s*(?:Reading package lists|Building dependency tree|Reading state information)[^\n]*$/i,
      /^\s*(?:Get:\d+|Selecting previously unselected|Preparing to unpack|Unpacking|Processing triggers|update-alternatives)[^\n]*$/i,
      /^\s*The following (?:NEW|additional) packages will be installed:[^\n]*$/i,
      /^\s*(?:Suggested|Recommended) packages:[^\n]*$/i,
    ],
    tailLines: 60,
    truncateLineAt: 240,
    onEmpty: 'apt: ok',
  },
  {
    name: 'cargo-build',
    match: /(?:^|[\s;&|(])cargo(?:\.exe)?\s+(?:b|build|check|c|clippy|r|run)\b/i,
    exclude: /(?:--message-format|--json|\|\s*jq\b)/i,
    stripAnsi: true,
    drop: [
      BLANK_LINE,
      /^\s*(?:Updating|Blocking|Downloading|Downloaded|Ignored|Adding|Locking|Removing)\s[^\n]*$/i,
      /^\s*(?:Compiling|Building|Checking)\s+\S[^\n]*$/i,
    ],
    truncateLineAt: 240,
    onEmpty: 'cargo build: ok (no warnings)',
  },
  {
    name: 'rustc',
    match: /(?:^|[\s;&|(])rustc(?:\.exe)?\s/i,
    stripAnsi: true,
    drop: [BLANK_LINE],
    tailLines: 120,
    truncateLineAt: 240,
  },
  {
    name: 'make-ninja',
    match: /(?:^|[\s;&|(])(?:make|gmake|ninja)(?:\.exe)?\s/i,
    exclude: /(?:^|\s)(?:-n|--dry-run|--verbose|-d)(?:\s|$)/i,
    stripAnsi: true,
    replace: [[/\r+/g, '\n']],
    drop: [
      BLANK_LINE,
      /^\s*(?:make|gmake)(?:\[\d+\])?:\s*(?:Entering|Leaving) directory[^\n]*$/i,
      /^\s*\[\d+\/\d+\]\s+(?:Building|Linking|Generating)[^\n]*$/i,
    ],
    tailLines: 80,
    truncateLineAt: 300,
  },
  {
    name: 'cmake',
    match: /(?:^|[\s;&|(])cmake(?:\.exe)?\s/i,
    stripAnsi: true,
    replace: [[/\r+/g, '\n']],
    drop: [
      BLANK_LINE,
      /^\s*-- (?:Detecting|Looking for|Checking for|Performing Test|Check for working)[^\n]*$/i,
    ],
    tailLines: 120,
    truncateLineAt: 240,
  },
  {
    name: 'gradle',
    match: /(?:^|[\s;&|(])(?:\.\/)?(?:gradlew(?:\.bat)?|gradle(?:\.bat)?)\b/i,
    exclude: /(?:^|\s)(?:--dry-run|--console=rich|--info|--debug)(?:\s|$)/i,
    stripAnsi: true,
    replace: [[/\r+/g, '\n']],
    drop: [
      BLANK_LINE,
      ...PROGRESS_NOISE,
      /^\s*Download(?:ing)?\s+https?:\/\/[^\n]*$/i,
      /^\s*> Task \S*\s(?:UP-TO-DATE|NO-SOURCE|SKIPPED)\s*$/i,
      /^\s*(?:Starting a Gradle Daemon|Welcome to Gradle)[^\n]*$/i,
      /^\s*<[-=]+>\s*$/,
    ],
    tailLines: 80,
    truncateLineAt: 240,
  },
  {
    name: 'mvn',
    match: /(?:^|[\s;&|(])(?:mvn|mvnw(?:\.cmd)?)(?:\.cmd)?\s/i,
    exclude: /(?:^|\s)(?:-q|--quiet|-X|--debug)(?:\s|$)/i,
    stripAnsi: true,
    replace: [[/\r+/g, '\n']],
    drop: [
      BLANK_LINE,
      /^\[INFO\] Download(?:ing|ed)(?: from [^\n]*)?$/i,
      /^\[INFO\] -{3,}$/,
      /^\s*Progress \(\d+\):[^\n]*$/i,
    ],
    tailLines: 100,
    truncateLineAt: 240,
  },
  {
    name: 'dotnet-build',
    match: /(?:^|[\s;&|(])dotnet(?:\.exe)?\s+(?:build|restore|publish|pack|format)\b/i,
    exclude: /(?:^|\s)(?:--json|--verbosity\s+(?:diagnostic|d))(?:\s|$)/i,
    stripAnsi: true,
    replace: [[/\r+/g, '\n']],
    drop: [
      BLANK_LINE,
      ...PROGRESS_NOISE,
      /^\s*(?:Determining projects to restore|Restored)\b[^\n]*$/i,
      /^\s*MSBuild version\s[^\n]*$/i,
    ],
    tailLines: 100,
    truncateLineAt: 240,
    onEmpty: 'dotnet build: ok',
  },
  {
    name: 'go-build',
    match: /(?:^|[\s;&|(])go(?:\.exe)?\s+(?:build|install|vet|generate|mod\s+(?:download|tidy|verify))\b/i,
    stripAnsi: true,
    replace: [[/\r+/g, '\n']],
    drop: [BLANK_LINE, ...PROGRESS_NOISE, /^\s*go:\s+(?:downloading|finding)[^\n]*$/i],
    truncateLineAt: 240,
    onEmpty: 'go build: ok',
  },
  {
    name: 'zig-build',
    match: /(?:^|[\s;&|(])zig(?:\.exe)?\s+build\b/i,
    stripAnsi: true,
    replace: [[/\r+/g, '\n']],
    drop: [BLANK_LINE, ...PROGRESS_NOISE],
    tailLines: 60,
    truncateLineAt: 240,
    onEmpty: 'zig build: ok',
  },
  {
    name: 'ps-list',
    match: /(?:^|[\s;&|(])ps(?:\.exe)?\s+(?:aux|ax)\b|(?:^|[\s;&|(])ps(?:\.exe)?\s+-[a-zA-Z]{1,4}\b/,
    stripAnsi: true,
    drop: [BLANK_LINE],
    truncateLineAt: 160,
    maxLines: 120,
  },
  {
    name: 'win-cmdlet',
    match: /(?:^|[\s;&|(])(?:Get-Process|Get-Service|Get-ChildItem|Get-Item|Get-ItemProperty|Get-Command|gps|gsv|gci|gi)\b/i,
    exclude: /(?:-AsJson|-Format\s+(?:List|Xml|Json|\*)|-Property\s+\*|ConvertTo-Json|Format-List)/i,
    stripAnsi: true,
    replace: [
      [/\r+/g, '\n'],
      [/(?<=\S\S)[ \t]{2,}(?=\S)/g, ' '],
    ],
    drop: [BLANK_LINE],
    truncateLineAt: 200,
    maxLines: 150,
    onEmpty: 'no matching items',
  },
  {
    name: 'disk-free',
    match: /(?:^|[\s;&|(])(?:df|du|free|swapon)(?:\.exe)?\s/i,
    stripAnsi: true,
    drop: [BLANK_LINE],
    truncateLineAt: 160,
    maxLines: 120,
  },
  {
    name: 'system-log',
    match: /(?:^|[\s;&|(])(?:systemctl\s+(?:status|show|list-units|cat)|journalctl|dmesg)\b/i,
    exclude: /(?:-o\s+(?:json|verbose)|--output=|--follow|-f\b)/i,
    stripAnsi: true,
    replace: [[/\r+/g, '\n']],
    drop: [BLANK_LINE],
    tailLines: 60,
    truncateLineAt: 300,
  },
  {
    name: 'net-ports',
    match: /(?:^|[\s;&|(])(?:netstat|ss|lsof)(?:\.exe)?\s/i,
    stripAnsi: true,
    drop: [BLANK_LINE],
    truncateLineAt: 200,
    maxLines: 120,
  },
  {
    name: 'docker-build',
    match: /(?:^|[\s;&|(])docker(?:\.exe)?\s+(?:buildx\s+)?build\b/i,
    exclude: /(?:^|\s)(?:--json|--format|-q|--quiet|-v|--verbose)(?:\s|$)/i,
    stripAnsi: true,
    replace: [[/\r+/g, '\n']],
    drop: [
      BLANK_LINE,
      ...PROGRESS_NOISE,
      /^\s*#\d+\s+[^\n]*\b(?:extracting|transferring|sha256:[0-9a-f]+)\b[^\n]*$/i,
      // BuildKit bookkeeping: cache hits and per-step timings carry no diagnostic (any failing
      // step prints "#N ERROR: ..." and is protected by the failure guard).
      /^\s*#\d+\s+(?:CACHED|DONE\s+[\d.]+s)\s*$/i,
      /^\s*#\d+\s+\[internal\]\s+load\s+metadata[^\n]*$/i,
      /^\s*Sending build context[^\n]*$/i,
    ],
    tailLines: 80,
    truncateLineAt: 240,
  },
  {
    name: 'docker-pull',
    match: /(?:^|[\s;&|(])docker(?:\.exe)?\s+(?:pull|push|login)\b/i,
    exclude: /(?:^|\s)(?:--format|-q|--quiet)(?:\s|$)/i,
    stripAnsi: true,
    replace: [[/\r+/g, '\n']],
    drop: [
      BLANK_LINE,
      ...PROGRESS_NOISE,
      /^\s*[0-9a-f]{7,12}:\s+(?:Pulling|Waiting|Downloading|Verifying|Download complete|Extracting|Pull complete|Already exists)[^\n]*$/i,
      /^\s*[0-9a-f]{7,12}:\s+[^\n]*\d\s*%[^\n]*$/i,
    ],
    tailLines: 40,
    truncateLineAt: 240,
    onEmpty: 'docker pull: ok',
  },
  {
    name: 'docker-compose',
    match: /(?:^|[\s;&|(])(?:docker-compose|docker(?:\.exe)?\s+compose)\b/i,
    exclude: /(?:^|\s)(?:--dry-run|config|--format\s+json)(?:\s|$)/i,
    stripAnsi: true,
    replace: [[/\r+/g, '\n']],
    drop: [BLANK_LINE, ...PROGRESS_NOISE],
    tailLines: 60,
    truncateLineAt: 240,
  },
  {
    name: 'kubectl',
    match: /(?:^|[\s;&|(])kubectl(?:\.exe)?\s/i,
    exclude: /(?:-o\s+(?:json|yaml|name|jsonpath)|--output=|--watch|-w\b)/i,
    stripAnsi: true,
    replace: [[/\r+/g, '\n']],
    drop: [BLANK_LINE],
    tailLines: 120,
    truncateLineAt: 240,
  },
  {
    name: 'helm',
    match: /(?:^|[\s;&|(])helm(?:\.exe)?\s+(?:install|upgrade|uninstall|rollback|template|repo|fetch)\b/i,
    exclude: /(?:^|\s)(?:--dry-run|--debug|--output\s+json)(?:\s|$)/i,
    stripAnsi: true,
    replace: [[/\r+/g, '\n']],
    drop: [BLANK_LINE, ...PROGRESS_NOISE, /^\s*Hang tight[^\n]*$/i],
    tailLines: 80,
    truncateLineAt: 240,
  },
  {
    name: 'terraform',
    match: /(?:^|[\s;&|(])terraform(?:\.exe)?\s+(?:plan|apply|destroy|init|validate|refresh)\b/i,
    exclude: /(?:^|\s)(?:-json|-out=|--json)(?:\s|$)/i,
    stripAnsi: true,
    replace: [[/\r+/g, '\n']],
    drop: [
      BLANK_LINE,
      ...PROGRESS_NOISE,
      /^\s*(?:[a-z0-9_.-]+:\s+)?(?:Refreshing state|Reading|Still (?:creating|modifying|destroying|reading))(?:\.\.\.| \[[^\]]*\])?[^\n]*$/i,
      /^\s*(?:Acquiring|Releasing) state lock[^\n]*$/i,
    ],
    tailLines: 120,
    truncateLineAt: 240,
  },
  {
    name: 'aws-s3',
    match: /(?:^|[\s;&|(])aws(?:\.exe)?\s+s3(?:api)?\s+(?:cp|sync|mv|rm|ls|presign)\b/i,
    exclude: /(?:^|\s)--dryrun(?:\s|$)/i,
    stripAnsi: true,
    replace: [[/\r+/g, '\n']],
    drop: [
      BLANK_LINE,
      ...PROGRESS_NOISE,
      /^\s*Completed\s+[\d.,]+\s*\S*\s*\/\s*[^\n]*remaining[^\n]*$/i,
    ],
    tailLines: 60,
    truncateLineAt: 240,
  },
  {
    name: 'curl-verbose',
    match: /(?:^|[\s;&|(])curl(?:\.exe)?\b[^\n]*?(?:\s-v\b|\s--verbose\b)/i,
    stripAnsi: true,
    replace: [[/\r+/g, '\n']],
    drop: [
      BLANK_LINE,
      /^\* [^\n]*$/,
      /^\s*%?\s*Total\s+%?\s*Received[^\n]*$/i,
    ],
    tailLines: 100,
    truncateLineAt: 240,
  },
  {
    name: 'wget',
    match: /(?:^|[\s;&|(])wget(?:\.exe)?\s/i,
    stripAnsi: true,
    replace: [[/\r+/g, '\n']],
    drop: [
      BLANK_LINE,
      ...PROGRESS_NOISE,
      /^\s*\S+\s+\d{1,3}%\[[^\n]*$/,
      /^\s*(?:Resolving|Connecting to|HTTP request sent)[^\n]*$/i,
    ],
    tailLines: 40,
    truncateLineAt: 240,
  },
  {
    name: 'rsync',
    match: /(?:^|[\s;&|(])rsync(?:\.exe)?\s/i,
    stripAnsi: true,
    replace: [[/\r+/g, '\n']],
    drop: [
      BLANK_LINE,
      /^\s*[\d,]+\s+\d{1,3}%\s+[^\n]*\(xfr#\d+[^\n]*$/i,
      /^\s*[\d,]+\.?\d*\s*\S?\s+\d{1,3}%\s+[\d.,]+\s*[kMG]?B\/s\s+[\d:]+[^\n]*$/i,
    ],
    tailLines: 60,
    truncateLineAt: 240,
  },
  {
    name: 'ffmpeg',
    match: /(?:^|[\s;&|(])ffmpeg(?:\.exe)?\s/i,
    stripAnsi: true,
    replace: [[/\r+/g, '\n']],
    drop: [
      BLANK_LINE,
      // Only the per-frame progress fields; the trailing "video:...kB audio:...kB" summary
      // is the real result and must survive.
      /^\s*(?:frame=|size=|bitrate=|speed=)[^\n]*$/i,
      /^\s*(?:Press \[q\]|At least one output file)[^\n]*$/i,
    ],
    tailLines: 60,
    truncateLineAt: 240,
    onEmpty: 'ffmpeg: done (no diagnostics)',
  },
  {
    name: 'gh-run',
    match: /(?:^|[\s;&|(])gh(?:\.exe)?\s+(?:run|workflow|pr|release)\s+(?:view|list|watch|checks|download|logs)\b/i,
    exclude: /(?:^|\s)(?:--json|--log-failed)(?:\s|$)/i,
    stripAnsi: true,
    replace: [[/\r+/g, '\n']],
    drop: [BLANK_LINE],
    tailLines: 120,
    truncateLineAt: 240,
  },
  {
    name: 'generic-noise',
    // Last resort for installers that have no dedicated spec (cargo install, npm pack, apk add).
    // It is deliberately verb-anchored and never matches test runs, container runtimes or plain
    // command output: only universal progress meters and blank lines are removed.
    match: /(?:^|[\s;&|(])(?:npm|pnpm|yarn|bun|pip3?|poetry|uv|brew|apt(?:-get)?|dnf|yum|apk|gem|composer|cargo|go|dotnet)(?:\.exe)?\s+(?:-\S+\s+)*(?:install|i|add|update|up|upgrade|fetch|download|vendor|pack|publish)\b/i,
    stripAnsi: true,
    replace: [[/\r+/g, '\n']],
    drop: [BLANK_LINE, ...PROGRESS_NOISE, /^\s*Download(?:ing|ed)\s[^\n]*$/i],
    truncateLineAt: 240,
  },
]

// Hard failures are the lines a user would be shown as the cause: grouped diagnostics,
// typed exceptions, test outcomes and exit codes. Incidental tokens such as
// "denied: false" or "successful error handling" are not evidence.
const HARD_FAILURES = [
  /(?:^|[\s\[(])(?:error|fatal|panic|traceback)\w*\s*[:\[(]/i,
  /##\[error\]/i,
  /^\s*(?:ERROR|ERR|FAIL|FAILED|FATAL|PANIC|Traceback)\b/,
  /\b[A-Za-z]*(?:Error|Exception)\b\s*[:.]/,
  /\bexit code[: ]/i,
  /\b(?:FAILED|FAIL)\b\s*\[/,
  /\b\d+ (?:failed|errors?)\b/i,
]

const QUICK_FAILURE = /(?:error|fatal|panic|traceback|fail|exit code)/i

export function failureLines(text) {
  if (typeof text !== 'string' || !text) return []
  // One pass over the whole text avoids testing every line with every pattern when the
  // output carries no diagnostic wording at all (the common case for large logs).
  if (!QUICK_FAILURE.test(text)) return []
  return text.split('\n').filter(line => line.trim() !== '' && HARD_FAILURES.some(pattern => pattern.test(line)))
}

const QUICK_PROTECTED = /(?:error|fatal|panic|exception|traceback|fail|warning|denied|refused)/i

export function protectedLines(text) {
  if (typeof text !== 'string' || !text) return []
  if (!QUICK_PROTECTED.test(text)) return []
  return text.split('\n').filter(line => line.trim() !== '' && FAILURE_LINE.test(line))
}

export function matchSpec(command) {
  if (typeof command !== 'string' || !command) return null
  for (const spec of SPEC_FILTERS) {
    if (!spec.match.test(command)) continue
    if (spec.exclude && spec.exclude.test(command)) continue
    return spec
  }
  return null
}

const FAILURE_LINE = /\b(?:error|errors|failed|failure|fatal|panic|panicked|exception|traceback|warning|warnings|denied|refused)\b/i
const FAILURE_TEXT = /\b(?:error|errors|failed|failure|fatal|panic|panicked|exception|traceback|warning|warnings|denied|refused|rejected|conflict)\b/i

function stripAnsiEscapes(text) {
  return text
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, '')
}

function matchesAny(patterns, line) {
  for (const pattern of patterns) {
    if (pattern instanceof RegExp && pattern.test(line)) return true
  }
  return false
}

// A line that carries failure evidence is never dropped and never removed by a keep rule.
function isProtected(line) {
  return FAILURE_LINE.test(line)
}

function shortReplacement(short, text) {
  const rules = Array.isArray(short) ? short : [[short, 'ok']]
  const haystack = text.trim()
  for (const rule of rules) {
    if (!Array.isArray(rule)) continue
    const pattern = rule[0]
    const message = rule[1]
    if (pattern instanceof RegExp && pattern.test(haystack)) {
      return typeof message === 'string' ? message : 'ok'
    }
  }
  return null
}

export function applySpec(spec, text) {
  if (!spec || typeof spec !== 'object') return text
  if (typeof text !== 'string' || !text) return text
  let current = text
  if (spec.stripAnsi === true) current = stripAnsiEscapes(current)
  if (Array.isArray(spec.replace)) {
    for (const rule of spec.replace) {
      if (!Array.isArray(rule) || !(rule[0] instanceof RegExp)) continue
      current = current.replace(rule[0], typeof rule[1] === 'string' ? rule[1] : '')
    }
  }
  // A success one-liner must never hide a failure, so it only applies to clean output.
  if (spec.short && !FAILURE_TEXT.test(current)) {
    const message = shortReplacement(spec.short, current)
    if (message !== null) return message.length < text.length ? message : text
  }

  let lines = current.split(/\r?\n/)
  if (Array.isArray(spec.drop) && spec.drop.length > 0) {
    lines = lines.filter(line => isProtected(line) || !matchesAny(spec.drop, line))
  }
  if (Array.isArray(spec.keep) && spec.keep.length > 0) {
    lines = lines.filter(line => isProtected(line) || matchesAny(spec.keep, line))
  }

  const lineLimit = Number.isSafeInteger(spec.truncateLineAt) ? spec.truncateLineAt : 0
  if (lineLimit > 0) {
    let truncated = 0
    lines = lines.map(line => {
      // A diagnostic line is never shortened: the tail of an error message can carry the cause.
      if (line.length <= lineLimit || isProtected(line)) return line
      truncated++
      return line.slice(0, Math.max(0, lineLimit - 1)) + '\u2026'
    })
    if (truncated > 0) {
      // Keep the note on the last real line instead of after the trailing newline artefact.
      while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
      lines.push('[' + truncated + ' lines truncated]')
    }
  }

  const tail = Number.isSafeInteger(spec.tailLines) ? spec.tailLines : 0
  if (tail > 0 && lines.length > tail) {
    const dropped = lines.slice(0, lines.length - tail)
    // Never trade away a diagnostic for a shorter output.
    if (!dropped.some(isProtected)) {
      lines = ['[+' + dropped.length + ' earlier lines omitted]'].concat(lines.slice(-tail))
    }
  }

  const head = Number.isSafeInteger(spec.maxLines) ? spec.maxLines : 0
  if (head > 0 && lines.length > head) {
    const dropped = lines.slice(head)
    if (!dropped.some(isProtected)) {
      lines = lines.slice(0, head).concat('[' + dropped.length + ' lines omitted]')
    }
  }

  let output = lines.join('\n')
  if (output.trim() === '') {
    if (typeof spec.onEmpty !== 'string' || !spec.onEmpty) return text
    output = spec.onEmpty
  }
  return output.length < text.length ? output : text
}