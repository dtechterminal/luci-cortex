# The IPv6 address plan of the networks that share the LAN's /64, for
# /usr/sbin/cortex-ip6share (which sources this file). The web page
# writes the same addresses into a client's configuration: cortex/wg.js
# (PROTO, peerType(), V6_WG) and cortex/data.js isULA() hold the same
# rules, and tests/vpn checks that both build the same addresses.

# WireGuard: a client gets <prefix>::f:0:<cortex_v6_id in hex>, the
# server <prefix>::f:0:0
IP6_WG=f:0
# wired and wireless networks: the router's <prefix>::f:1:<ifindex in hex>
IP6_NET=f:1
# a unique local address (fc00::/7), never the shared prefix
IP6_ULA='^f[cd][0-9a-f][0-9a-f]:'
# a WireGuard interface's proto, and its peers' section type (<WG_PEER><iface>)
WG_PROTO=wireguard
WG_PEER=wireguard_
