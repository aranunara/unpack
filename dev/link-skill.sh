#!/usr/bin/env bash
# 開発中のスキルを ~/.claude/skills/unpack にシンボリックリンクする。
# リポジトリを編集すると、そのまま Claude Code の /unpack に反映される。
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEST="${HOME}/.claude/skills/unpack"
mkdir -p "${HOME}/.claude/skills"
if [ -e "$DEST" ] && [ ! -L "$DEST" ]; then
  mv "$DEST" "${DEST}.bak.$(date +%Y%m%d%H%M%S)"
  echo "既存のインストールを退避しました: ${DEST}.bak.*"
fi
ln -sfn "$ROOT/skill/unpack" "$DEST"
echo "リンクしました: $DEST -> $ROOT/skill/unpack"
