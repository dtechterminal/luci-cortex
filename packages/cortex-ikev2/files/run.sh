#!/bin/sh
# The IKEv2 service, for procd: keys and settings first (the keys take a while
# the first time), then strongSwan's daemon in the place of this shell.
eval "$(/usr/sbin/cortex-ikev2 env)"
rm -f "$IKEV2_RUN/charon.vici" "$IKEV2_RUN/loaded"
/usr/sbin/cortex-ikev2 prepare || exit 1
/usr/sbin/cortex-ikev2 load &
STRONGSWAN_CONF="$IKEV2_RUN/strongswan.conf" exec "$IKEV2_CHARON"
