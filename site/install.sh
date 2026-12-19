#!/bin/sh
# Installs the newest Agent Monitor on macOS or Linux:
#   curl -fsSL https://xstanler.github.io/agent-monitor/install.sh | sh
set -eu
main() {
  repo=https://github.com/xStanler/agent-monitor
  stop() { echo "$1" >&2; exit 1; }
  # releases/latest leads to .../tag/v1.2.3
  tag=$(curl -fsSLI -o /dev/null -w '%{url_effective}' "$repo/releases/latest" || true)
  tag=${tag##*/}
  case $tag in v[0-9]*) ;; *) stop "No released version was found. See $repo/releases" ;; esac
  v=${tag#v}
  case "$(uname -s)-$(uname -m)" in
    Darwin-arm64) file=AgentMonitor-$v-mac-arm64.zip ;;
    Darwin-x86_64) file=AgentMonitor-$v-mac-x64.zip ;;
    Linux-x86_64) if command -v apt-get >/dev/null 2>&1; then file=AgentMonitor-$v-linux-amd64.deb; else file=AgentMonitor-$v-linux-x86_64.AppImage; fi ;;
    *) stop "There is no version for $(uname -s) on $(uname -m)." ;;
  esac
  dir=$(mktemp -d)
  trap 'rm -rf "$dir"' EXIT
  echo "Downloading $file"
  curl -fL --progress-bar -o "$dir/$file" "$repo/releases/download/$tag/$file"
  curl -fsSL -o "$dir/sums" "$repo/releases/download/$tag/SHA256SUMS.txt"
  want=$(grep -F " $file" "$dir/sums" | cut -d ' ' -f 1 || true)
  if command -v sha256sum >/dev/null 2>&1; then got=$(sha256sum "$dir/$file"); else got=$(shasum -a 256 "$dir/$file"); fi
  [ -n "$want" ] && [ "$want" = "${got%% *}" ] || stop 'The download is damaged, so nothing was installed. Try again.'
  case $file in
    *.zip)
      apps=/Applications
      [ -w "$apps" ] || { apps=$HOME/Applications; mkdir -p "$apps"; }
      ditto -x -k "$dir/$file" "$dir/new"
      rm -rf "$apps/Agent Monitor.app"
      mv "$dir/new/Agent Monitor.app" "$apps/"
      echo "Agent Monitor is in $apps. Opening it now."
      open "$apps/Agent Monitor.app" ;;
    *.deb)
      chmod 755 "$dir"; chmod 644 "$dir/$file"   # apt reads it as another user
      if [ "$(id -u)" = 0 ]; then apt-get install -y "$dir/$file"; else echo 'apt asks for your password to install it.'; sudo apt-get install -y "$dir/$file"; fi
      echo 'Agent Monitor is installed. Open it from your applications, or run agent-monitor.' ;;
    *)
      mkdir -p "$HOME/.local/bin"
      chmod 755 "$dir/$file"
      mv "$dir/$file" "$HOME/.local/bin/agent-monitor"
      echo "Agent Monitor is in $HOME/.local/bin/agent-monitor." ;;
  esac
}
main   # last line, so a download that breaks off runs nothing
