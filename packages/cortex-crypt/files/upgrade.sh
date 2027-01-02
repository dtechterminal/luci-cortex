# Sourced by sysupgrade. The router's keys for encrypted drives go along to the new
# firmware, and into no backup that a person makes or downloads.
add_cortex_crypt() {
	[ -z "$CONF_BACKUP" ] && [ "${CONF_BACKUP_LIST:-0}" -eq 0 ] || return 0
	/usr/sbin/cortex-crypt keys >> "$1"
}

sysupgrade_init_conffiles="$sysupgrade_init_conffiles add_cortex_crypt"
