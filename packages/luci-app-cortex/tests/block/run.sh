#!/bin/sh
# Host tests of "a block ends what is running": which connections count as
# refused (cortex.refused), how /etc/init.d/cortex-block waits for the next
# time, and, in a network of its own on this PC with the real kernel, that only
# those connections end (netns.sh). Nothing here touches a router.
set -e
here=$(cd "$(dirname "$0")" && pwd)
pkg=$(dirname "$(dirname "$here")")
top=$(cd "$pkg/../.." && pwd)
UCODE_HOST=${UCODE_HOST:-$top/openwrt/staging_dir/hostpkg}
UCODE=${UCODE:-$UCODE_HOST/bin/ucode}
export UCODE UCODE_HOST
w=$(mktemp -d "${TMPDIR:-/tmp}/block.XXXXXX")
trap 'rm -rf "$w"' EXIT

"$UCODE" -S -L "$here/stubs/*.uc" -L "$pkg/root/usr/share/ucode/*.uc" -L "$top/packages/cortex-common/files/lib/*.uc" -L "$UCODE_HOST/lib/ucode/*.so" "$here/test.uc"

# the waiting: a clock of its own that sleep moves on
mkdir "$w/bin"
echo 1000 > "$w/now"
printf '#!/bin/sh\ncat "$W/now"\n' > "$w/bin/date"
printf '#!/bin/sh\necho "sleep $1" >> "$W/log"\necho $(($(cat "$W/now") + $1)) > "$W/now"\n' > "$w/bin/sleep"
printf '#!/bin/sh\necho "look $(cat "$W/now")" >> "$W/log"\nread -r n < "$W/turns" || exit 0\nsed -i 1d "$W/turns"\n[ "$n" = - ] || echo "$n"\n' > "$w/block"
chmod +x "$w/bin/"* "$w/block"
printf '100\n-\n' > "$w/turns"
W=$w CORTEX_BLOCK=$w/block PATH="$w/bin:$PATH" sh -c '. "$1"; watch' sh "$pkg/root/etc/init.d/cortex-block"
got=$(tr '\n' ' ' < "$w/log")
[ "$got" = 'look 1000 sleep 60 sleep 41 look 1101 ' ] || { echo "FAIL the waiting: $got"; exit 1; }
echo 'ok   it waits for the next time, and ends without one'

# how often each policy matched: the numbers of a table in the kernel of this PC, in a network of its own
cat > "$w/fw4.nft" <<'N'
table inet fw4 {
	set many { type ipv4_addr; elements = { 192.0.2.1, 192.0.2.2 } }
	chain input_wan {
		udp dport 68 counter packets 12 bytes 3960 accept comment "!fw4: Allow-DHCP-Renew"
		tcp dport 5 counter packets 3 bytes 180 drop comment "!fw4: Two; $(x)"
		udp dport 5 counter packets 4 bytes 180 drop comment "!fw4: Two; $(x)"
		ip saddr @many counter packets 9 bytes 9 drop
		ct state established accept comment "!fw4: no counter"
	}
}
N
if unshare -rn nft -f "$w/fw4.nft" 2>/dev/null; then
	got=$(unshare -rn sh -c 'nft -f "$1" && "$2" -S -L "$3/lib/ucode/*.so" "$4"' sh "$w/fw4.nft" "$UCODE" "$UCODE_HOST" "$pkg/root/usr/libexec/cortex-policyhits")
	[ "$got" = '{ "Allow-DHCP-Renew": 12, "Two; $(x)": 7 }' ] || { echo "FAIL policy hits: $got"; exit 1; }
	echo 'ok   how often each policy matched, by its name'
else
	echo 'skip policy hits: no nft or no user namespaces'
fi

sh "$here/netns.sh" "$w"
