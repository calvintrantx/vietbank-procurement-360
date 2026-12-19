#!/usr/bin/env bash
# repomap.sh [dir] [kinds-regex]: bản đồ symbol gọn (file:dòng loại tên) để AI nắm cấu trúc mà không đọc cả file.
# Cần: universal-ctags, jq, rg. TS/JS/SQL...: ctags. Dart (ctags chưa hỗ trợ): rg tìm class/enum/mixin/extension/typedef.
set -euo pipefail
d="${1:-.}"; k="${2:-^(class|function|method|interface|enum|typedef|type|alias)$}"
{
  ctags -R -f - --output-format=json --fields=+nK --exclude=node_modules --exclude=dist --exclude=build \
    --exclude=.dart_tool --exclude=coverage --exclude='*.min.*' "$d" 2>/dev/null |
  jq -r --arg k "$k" 'select(._type=="tag" and (.kind|test($k))) | "\(.path):\(.line) \(.kind) \(.name)"'
  rg -n --no-heading -g '*.dart' -g '!*.g.dart' -g '!*.freezed.dart' \
    '^\s*(?:abstract |sealed |final |base |interface )*(class|enum|mixin|extension|typedef)\s+(\w+)' \
    -r '$1 $2' "$d" 2>/dev/null | sed -E 's/^([^:]+):([0-9]+):\s*/\1:\2 /' || true
} | sort -t: -k1,1 -k2,2n
