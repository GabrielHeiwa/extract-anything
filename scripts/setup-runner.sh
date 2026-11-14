#!/usr/bin/env bash
# Instala e registra nesta máquina o runner self-hosted do GitHub Actions usado pelo CI
# (.github/workflows/ci.yml), como serviço systemd do usuário.
#
# Runners self-hosted não consomem minutos do GitHub Actions, nem em repositório privado.
# Os jobs rodam com o seu usuário, então reaproveitam ~/.cache (uv, npm, modelos, Chromium).
#
# Uso: scripts/setup-runner.sh            instala/atualiza e inicia
#      scripts/setup-runner.sh --remove   para, desregistra e apaga
# Requer: gh autenticado com permissão de admin no repositório.
set -euo pipefail
export PATH="$HOME/.local/bin:$PATH"

REPO="$(gh repo view --json nameWithOwner -q .nameWithOwner)"
NAME="$(hostname)-extract-anything"
DIR="$HOME/actions-runner/extract-anything"
UNIT="actions-runner-extract-anything.service"
say() { printf '\033[1;34m==>\033[0m %s\n' "$*"; }

if [ "${1:-}" = "--remove" ]; then
  systemctl --user disable --now "$UNIT" 2>/dev/null || true
  rm -f "$HOME/.config/systemd/user/$UNIT"
  systemctl --user daemon-reload
  if [ -x "$DIR/config.sh" ]; then
    token="$(gh api -X POST "repos/$REPO/actions/runners/remove-token" -q .token)"
    (cd "$DIR" && ./config.sh remove --token "$token")
  fi
  rm -rf "$DIR"
  say "Runner removido."
  exit 0
fi

# ---------- 1. download (com verificação do sha256 publicado pelo GitHub) ----------
latest="repos/actions/runner/releases/latest"
version="$(gh api "$latest" --jq .tag_name)"
asset="actions-runner-linux-x64-${version#v}.tar.gz"
mkdir -p "$DIR"
if [ "$(cat "$DIR/.version" 2>/dev/null)" != "$version" ]; then
  say "Baixando o runner $version…"
  url="$(gh api "$latest" --jq ".assets[] | select(.name == \"$asset\") | .browser_download_url")"
  digest="$(gh api "$latest" --jq ".assets[] | select(.name == \"$asset\") | .digest")"
  [ -n "$url" ] && [ "${digest#sha256:}" != "$digest" ] || { echo "Asset $asset sem URL/sha256 no release" >&2; exit 1; }
  tmp="$(mktemp -d)"
  curl -fsSL -o "$tmp/$asset" "$url"
  echo "${digest#sha256:}  $tmp/$asset" | sha256sum -c --quiet
  tar -xzf "$tmp/$asset" -C "$DIR"
  rm -rf "$tmp"
  echo "$version" >"$DIR/.version"
fi

# ---------- 2. dependências do sistema (precisam de sudo, uma vez só) ----------
ROOT="$(git rev-parse --show-toplevel)"
missing=()
ldconfig -p | grep -q libicu || missing+=("sudo $DIR/bin/installdependencies.sh")
chrome="$(cd "$ROOT/web" && node -e 'console.log(require("playwright").chromium.executablePath())' 2>/dev/null || true)"
if [ -z "$chrome" ] || [ ! -x "$chrome" ]; then
  (cd "$ROOT/web" && npx playwright install chromium >/dev/null)
  chrome="$(cd "$ROOT/web" && node -e 'console.log(require("playwright").chromium.executablePath())')"
fi
if ldd "$chrome" | grep -q "not found"; then
  missing+=("cd $ROOT/web && sudo env PATH=\"\$PATH\" npx playwright install-deps chromium")
fi
[ "$(loginctl show-user "$USER" -p Linger --value 2>/dev/null)" = "yes" ] || missing+=("sudo loginctl enable-linger $USER")
if [ "${#missing[@]}" -gt 0 ]; then
  printf '\033[1;33m!!\033[0m %s\n' "Faltam dependências do sistema. Rode uma vez (pede sua senha) e execute este script de novo:"
  printf '   %s\n' "${missing[@]}"
  exit 1
fi

# ---------- 3. registro ----------
if [ ! -f "$DIR/.runner" ]; then
  say "Registrando em $REPO como $NAME…"
  token="$(gh api -X POST "repos/$REPO/actions/runners/registration-token" -q .token)"
  (cd "$DIR" && ./config.sh --unattended --replace --url "https://github.com/$REPO" --token "$token" \
    --name "$NAME" --labels extract-anything --work _work)
fi

# ---------- 4. serviço ----------
mkdir -p "$HOME/.config/systemd/user"
cat >"$HOME/.config/systemd/user/$UNIT" <<UNIT_EOF
[Unit]
Description=GitHub Actions runner ($REPO)
After=network-online.target

[Service]
WorkingDirectory=$DIR
ExecStart=$DIR/run.sh
Environment=PATH=$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin
Restart=always
RestartSec=10
KillSignal=SIGINT
TimeoutStopSec=30

[Install]
WantedBy=default.target
UNIT_EOF
systemctl --user daemon-reload
systemctl --user enable --now "$UNIT"
systemctl --user restart "$UNIT"
say "Runner ativo: systemctl --user status $UNIT"

