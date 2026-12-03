#!/usr/bin/env bash
# 開発中のスキル（plugin/skills/unpack）を Claude Code の skills/unpack にシンボリックリンクする。
# リポジトリを編集すると、そのまま /unpack に反映される。dist は npm run build で作り直す。
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SRC="${ROOT}/plugin/skills/unpack"
CONF="${CLAUDE_CONFIG_DIR:-${HOME}/.claude}"
DEST="${CONF}/skills/unpack"
if [ -e "$DEST" ] && [ ! -L "$DEST" ]; then
  echo "リンクを張れません: $DEST はリンクではないフォルダです（install.sh で入れたコピーなど）。" >&2
  echo "中身を確かめてから移すか消して、もう一度実行してください。" >&2
  exit 1
fi
mkdir -p "${CONF}/skills"
ln -sfn "$SRC" "$DEST"
echo "リンクしました: $DEST -> $SRC"
