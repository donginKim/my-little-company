#!/bin/sh
set -e

INSTALL_DIR="/usr/local/bin"
BINARY="$INSTALL_DIR/spex"
CONFIG_DIR="$HOME/.spex"

echo "spex 삭제를 시작합니다..."

# 바이너리 삭제
if [ -f "$BINARY" ]; then
  if [ -w "$INSTALL_DIR" ]; then
    rm "$BINARY"
  else
    echo "sudo 권한으로 바이너리를 삭제합니다..."
    sudo rm "$BINARY"
  fi
  echo "  바이너리 삭제됨: $BINARY"
else
  echo "  바이너리를 찾을 수 없습니다: $BINARY (이미 삭제됨)"
fi

# 글로벌 설정 디렉터리 삭제
if [ -d "$CONFIG_DIR" ]; then
  printf "  글로벌 설정 디렉터리를 삭제할까요? ($CONFIG_DIR) [y/N] "
  read -r answer
  if [ "$answer" = "y" ] || [ "$answer" = "Y" ]; then
    rm -rf "$CONFIG_DIR"
    echo "  설정 디렉터리 삭제됨: $CONFIG_DIR"
  else
    echo "  설정 디렉터리를 유지합니다."
  fi
fi

echo ""
echo "✓ spex 삭제 완료"
