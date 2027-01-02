# The IPv6 address plan of the networks that share the LAN's /64, for
# /usr/sbin/cortex-ip6share (which sources this file). The web page
# writes the same addresses into a client's configuration: cortex/wg.js
# (PROTO, peerType(), V6_WG) and cortex/data.js isULA() hold the same
# rules, and tests/vpn checks that both build the same addresses.

# WireGuard: a client gets <prefix>::f:0:<cortex_v6_id in hex>, the
# server <prefix>::f:0:0
IP6_WG=f:0
# a client's configuration holds the address from the prefix of the day it
# was made. When the ISP hands out a new prefix, the router keeps the last
# IP6_KEEP prefixes (newest last, in IP6_PFXLOG, kept over upgrades by
# lib/upgrade/keep.d/luci-app-cortex), still accepts each client's address
# from all of them and translates the old ones to the current address on
# the way out (nftables table IP6_NAT)
IP6_KEEP=8
IP6_PFXLOG=/etc/cortex/ip6share.prefixes
IP6_NAT=cortex_ip6share
# wired and wireless networks: the router's <prefix>::f:1:<ifindex in hex>
IP6_NET=f:1
# the IKEv2 VPN: a device gets <prefix>::f:2:<cortex_v6_id in hex>, the router
# <prefix>::f:2:0 (cortex-ikev2: cortex.ikev2 address6(), checked by its tests)
IP6_IKE=f:2
# a unique local address (fc00::/7), never the shared prefix
IP6_ULA='^f[cd][0-9a-f][0-9a-f]:'
# a WireGuard interface's proto, and its peers' section type (<WG_PEER><iface>)
WG_PROTO=wireguard
WG_PEER=wireguard_
# the IKEv2 VPN's proto and its devices' section type (<IKE_DEV><iface>)
IKE_PROTO=ikev2
IKE_DEV=ikev2_
