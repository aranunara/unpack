#!/usr/bin/env bash
# scripts/check.sh
# このリポジトリの「完了」の定義。Stop hook から実行する。
# 中身は npm run check（scripts/check.mjs）で、CI（.github/workflows/ci.yaml）も同じものを実行する。
#
# 守ること:
# - Ubuntu の fresh clone で、手作業なしに通る。依存が無いか古いときは、このスクリプトが npm ci する。
# - 合計で2分を超えるチェックは含めず、CI のジョブで実行する（e2e と Node 18 の起動の確認）。Stop hook は Claude が止まるたびに実行するため。
# - 失敗しても最後まで実行し、失敗したチェックの一覧を表示して、1つでも失敗したら 0 以外で終わる。
# - 本物の claude と本物のシークレットを使わない。
set -u
cd "$(dirname "$0")/.." || exit 1

failed=""
run() {
  local name=$1
  shift
  echo "==> $name"
  if "$@"; then
    echo "ok: $name"
  else
    echo "FAILED: $name"
    failed="$failed $name"
  fi
}

# 依存が無いか、package-lock.json が入れた時より新しいときだけ入れ直す。
# 手元の node_modules を毎回消さないため。
if [ ! -f node_modules/.package-lock.json ] || [ package-lock.json -nt node_modules/.package-lock.json ]; then
  run "deps" npm ci --no-audit --no-fund
fi

# 型・単体・ビルド・dist がソースと合っているか・claude plugin validate（claude が無ければ飛ばす）。
run "check" npm run check

if [ -n "$failed" ]; then
  echo
  echo "失敗したチェック:$failed"
  exit 1
fi
echo "すべてのチェックが通った"
