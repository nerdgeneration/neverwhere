#!/usr/bin/env bash
# Runs the tests and vet, then cross-compiles the Windows tray application
# into dist/NeverwhereUploader.exe. Works from Linux/WSL, macOS or Git Bash.
set -euo pipefail
cd "$(dirname "$0")"

[ -f icon.ico ] || python3 tools/gen_icon.py icon.ico

echo "==> gofmt"
unformatted=$(gofmt -l .)
if [ -n "$unformatted" ]; then
	echo "not gofmt-ed:" $unformatted >&2
	exit 1
fi

echo "==> go test"
go test ./...

echo "==> go vet (host + windows)"
go vet ./...
GOOS=windows GOARCH=amd64 go vet ./...

echo "==> resources (icon, version information, manifest)"
version=$(sed -n 's/^var version = "\(.*\)"$/\1/p' main.go)
python3 tools/gen_syso.py "$version" icon.ico rsrc_windows_amd64.syso

# Symbols are deliberately left in: stripped, anonymous binaries are what
# antivirus heuristics distrust most.
echo "==> go build (windows/amd64) $version"
mkdir -p dist
GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go build -trimpath \
	-ldflags "-H=windowsgui" -o dist/NeverwhereUploader.exe .

ls -l dist/NeverwhereUploader.exe
