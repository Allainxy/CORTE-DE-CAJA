#!/usr/bin/env bash
# K-BOTANAS · corte-kbomx · copia diaria de la base FUERA del servidor.
#
# Usa el mismo repositorio cifrado (restic) que el respaldo del ERP. Las credenciales
# están en /root/kbomx-backup.env, que NO forma parte de este repositorio.
# Las copias viejas las depura el respaldo del ERP (restic forget: 7 diarias,
# 4 semanales, 6 mensuales), que agrupa por ruta: por eso la ruta de la copia es fija.
#
# Cron (root):  30 2 * * * bash /opt/corte-kbomx/system/offsite-backup.sh >> /var/log/kbotanas-corte-offsite.log 2>&1
# Recuperar:    restic dump --tag corte-db latest /var/backups/corte-offsite/kbotanas-corte.db > kbotanas.db
#               (antes: set -a; . /root/kbomx-backup.env; set +a)  Luego ver docs/RESTAURAR-BD.md
set -euo pipefail
export PATH="/usr/local/bin:/usr/bin:/bin:$PATH"

CONF="${CORTE_BACKUP_CONF:-/root/kbomx-backup.env}"
DB="${CORTE_DB:-/opt/corte-kbomx/data/kbotanas.db}"
STAGE_DIR="${CORTE_STAGE_DIR:-/var/backups/corte-offsite}"
STAGE="$STAGE_DIR/kbotanas-corte.db"

log() { echo "[$(date -u +%FT%TZ)] $*"; }

[ -r "$CONF" ] || { log "FALLO: no puedo leer $CONF"; exit 1; }
set -a; . "$CONF"; set +a

# Aviso externo opcional y propio de corte. (HEALTHCHECK_URL del archivo es el del ERP: no se usa.)
PING="${CORTE_HEALTHCHECK_URL:-}"
ping_hc() { if [ -n "$PING" ]; then curl -fsS -m 10 "$PING${1:-}" >/dev/null 2>&1 || true; fi; }

umask 077
TMP="$(mktemp -d)"
al_salir() {
  local rc=$?
  rm -rf "$TMP"
  rm -f "$STAGE"
  if [ "$rc" -ne 0 ]; then log "FALLO (codigo $rc): hoy NO hay copia nueva fuera del servidor"; ping_hc /fail; fi
}
trap al_salir EXIT

mkdir -p "$STAGE_DIR"
chmod 700 "$STAGE_DIR"
[ -f "$DB" ] || { log "FALLO: no existe $DB"; exit 1; }

# .backup = copia consistente, incluye lo que aún está en el WAL
sqlite3 "$DB" ".backup '$STAGE'"
[ "$(sqlite3 "$STAGE" 'PRAGMA integrity_check;')" = "ok" ] || { log "FALLO: la copia no pasa integrity_check"; exit 1; }

# Una base vacía también pasa integrity_check: exigir que tenga usuarios
USUARIOS="$(sqlite3 "$STAGE" 'SELECT count(*) FROM users;' 2>/dev/null || echo 0)"
[ "$USUARIOS" -gt 0 ] || { log "FALLO: la copia no tiene usuarios (base vacía o equivocada)"; exit 1; }

restic unlock >/dev/null 2>&1 || true
restic backup "$STAGE" --tag corte-db

# Comprobación de punta a punta: bajar lo que quedó en la nube y compararlo byte a byte
restic dump --tag corte-db latest "$STAGE" > "$TMP/de-la-nube.db"
cmp -s "$STAGE" "$TMP/de-la-nube.db" || { log "FALLO: lo descargado de la nube no coincide con la copia"; exit 1; }

log "OK copia fuera del servidor, comprobada ($(du -h "$STAGE" | cut -f1))"
ping_hc
