#!/usr/bin/env bash
# unpack（/unpack スキル）を Claude Code にインストールする
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
SRC="${HERE}/plugin/skills/unpack"
CONF="${CLAUDE_CONFIG_DIR:-${HOME}/.claude}"
DEST="${CONF}/skills/unpack"

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js が見つかりません。Node 18 以上を入れてから、もう一度実行してください。" >&2
  exit 1
fi
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [ "${NODE_MAJOR}" -lt 18 ]; then
  echo "Node.js ${NODE_MAJOR} は古すぎます。18 以上にしてください。" >&2
  exit 1
fi
if [ ! -f "${SRC}/dist/server.mjs" ]; then
  echo "${SRC}/dist/server.mjs がありません。" >&2
  exit 1
fi

mkdir -p "${CONF}/skills"
if [ -L "${DEST}" ] || [ -e "${DEST}" ]; then
  if command -v trash >/dev/null 2>&1; then
    trash "${DEST}"
    echo "既存のものをゴミ箱へ移しました：${DEST}"
  else
    # skills/ の下に残すと別のスキルとして読み込まれるので、外へ退避する
    BAK="${CONF}/unpack.bak.$(date +%Y%m%d%H%M%S)"
    mv "${DEST}" "${BAK}"
    echo "既存のものを退避しました：${BAK}"
  fi
fi
cp -R "${SRC}" "${DEST}"

echo "インストールしました：${DEST}"
echo "Claude Code を開き直すと /unpack が使えます。"
