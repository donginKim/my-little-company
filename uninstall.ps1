# spex Windows 삭제 스크립트
# 사용법: irm https://raw.githubusercontent.com/donginKim/my-little-company/main/uninstall.ps1 | iex

$ErrorActionPreference = "Stop"

$INSTALL_DIR = "$env:LOCALAPPDATA\spex"
$CONFIG_DIR = "$env:USERPROFILE\.spex"

Write-Host "spex 삭제를 시작합니다..."

# 바이너리 삭제
if (Test-Path "$INSTALL_DIR\spex.exe") {
  Remove-Item "$INSTALL_DIR\spex.exe" -Force
  Write-Host "  바이너리 삭제됨: $INSTALL_DIR\spex.exe"

  # 디렉터리가 비어 있으면 삭제
  if ((Get-ChildItem $INSTALL_DIR -Force | Measure-Object).Count -eq 0) {
    Remove-Item $INSTALL_DIR -Force
  }
} else {
  Write-Host "  바이너리를 찾을 수 없습니다 (이미 삭제됨)"
}

# PATH에서 제거
$currentPath = [Environment]::GetEnvironmentVariable("PATH", "User")
if ($currentPath -like "*$INSTALL_DIR*") {
  $newPath = ($currentPath.Split(';') | Where-Object { $_ -ne $INSTALL_DIR }) -join ';'
  [Environment]::SetEnvironmentVariable("PATH", $newPath, "User")
  Write-Host "  PATH에서 $INSTALL_DIR 제거됨"
}

# 글로벌 설정 디렉터리 삭제
if (Test-Path $CONFIG_DIR) {
  $answer = Read-Host "  글로벌 설정 디렉터리를 삭제할까요? ($CONFIG_DIR) [y/N]"
  if ($answer -eq "y" -or $answer -eq "Y") {
    Remove-Item $CONFIG_DIR -Recurse -Force
    Write-Host "  설정 디렉터리 삭제됨: $CONFIG_DIR"
  } else {
    Write-Host "  설정 디렉터리를 유지합니다."
  }
}

Write-Host ""
Write-Host "✓ spex 삭제 완료"
