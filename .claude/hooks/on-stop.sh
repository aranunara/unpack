#!/usr/bin/env bash
# .claude/hooks/on-stop.sh
# Stop hook。scripts/check.sh が通るまで、Claude に作業を終えさせない。
#
# 終了コードの意味(Claude Code の hooks の仕様):
# - 0: 止まってよい。
# - 2: 止めずに、stderr の内容を Claude に渡して修正させる。
# - それ以外: hook 自体の故障として扱われ、Claude は修正せずに止まる。チェックの失敗には使わない。
set -u

# ローカル(CLAUDE_CODE_REMOTE が true でない)のセッションでもチェックを実行するか。
# hook はサンドボックスの外で動き、チェックはリポジトリのコードを実行する。
# サンドボックスを有効にしているなら false にして、クラウドのセッションだけで実行する。
RUN_LOCALLY=false

# 続けて何回失敗したらリトライを打ち切るか。
# 通らないチェックのせいでセッションが終わらなくなるのを防ぐ。打ち切った分は、マージ前の CI で検出する。
MAX_TRIES=3

CHECK_SCRIPT=scripts/check.sh

input=$(cat)

if [ "${CLAUDE_CODE_REMOTE:-}" != "true" ] && [ "$RUN_LOCALLY" != "true" ]; then
  exit 0
fi

if ! cd "${CLAUDE_PROJECT_DIR:-}"; then
  echo "on-stop: CLAUDE_PROJECT_DIR に移れない" >&2
  echo "Checks failed"
  exit 2
fi

# セッションごとに失敗の回数を数える。同じ作業ツリーで別のセッションが動いても混ざらないようにするため。
session_id=$(printf '%s' "$input" | sed -n 's/.*"session_id"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1)
session_id=$(printf '%s' "${session_id:-unknown}" | tr -c 'A-Za-z0-9_-' '_')

state_dir=$(git rev-parse --git-path claude-on-stop 2>/dev/null) || state_dir="${TMPDIR:-/tmp}/claude-on-stop"
mkdir -p "$state_dir"
tries_file="$state_dir/tries-$session_id"
log_file="$state_dir/check.log"
pass_file="$state_dir/last-pass"

# 作業ツリーの内容(ignore されたファイルを除く)のハッシュ。
# 前回通ったときから何も変わっていなければ、チェックを繰り返さない。質問に答えただけのターンで数分待たせないため。
fingerprint() {
  local index rc
  index=$(mktemp) || return 1
  cp "$(git rev-parse --git-path index 2>/dev/null)" "$index" 2>/dev/null || :
  GIT_INDEX_FILE="$index" git add -A >/dev/null 2>&1 && GIT_INDEX_FILE="$index" git write-tree 2>/dev/null
  rc=$?
  rm -f "$index"
  return "$rc"
}

fp=$(fingerprint) || fp=""
if [ -n "$fp" ] && [ -f "$pass_file" ] && [ "$(cat "$pass_file")" = "$fp" ]; then
  exit 0
fi

if bash "$CHECK_SCRIPT" </dev/null >"$log_file" 2>&1; then
  if [ -n "$fp" ]; then printf '%s\n' "$fp" >"$pass_file"; fi
  rm -f "$tries_file"
  exit 0
fi

tries=$(( $(cat "$tries_file" 2>/dev/null || echo 0) + 1 ))
if [ "$tries" -gt "$MAX_TRIES" ]; then
  rm -f "$tries_file"
  printf '{"systemMessage": "%s が %d 回続けて失敗したので、hook は Claude を止めました。ログ: %s"}\n' \
    "$CHECK_SCRIPT" "$MAX_TRIES" "$log_file"
  exit 0
fi
printf '%s\n' "$tries" >"$tries_file"

{
  echo "$CHECK_SCRIPT が失敗した(${tries}/${MAX_TRIES} 回目)。出力の末尾:"
  tail -n 80 "$log_file" | tail -c 8000
  echo
  echo "チェックを書き換えたり飛ばしたりせずに、原因を修正すること。"
  echo "修正できない理由があるなら、何が止めているかを報告して止まること。"
} >&2
# stdout を空にしない。stdout が空で stderr に "No such file" があると、Claude Code は hook のスクリプトが無いと判断し、exit 2 でも止めないため。
echo "Checks failed"
exit 2
