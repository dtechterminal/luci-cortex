# Router test: a block ends what is running

What has to be proven on a router, because the packet engine (hardware NAT) is
not on a PC: that a connection in it ends with its entry in the connection table.
`tests/block` proves the rest with a real kernel and the software flow table.

What the source says: the kernel marks a connection that is deleted as dying. The
software path asks for that with each packet. The engine is told by the kernel's
look through its flow table, once a second (`nf_flow_offload_gc_step`), which
calls the driver to clear this one entry (`FLOW_CLS_DESTROY`; EN7528: patch 0014
of DTTOS-wrt-main, EN7523: `airoha_ppe.c`). So up to about two seconds may still
pass through. Nothing reloads the engine.

Once per router, hardware NAT on, with a device on a cable (A) and another (B):

1. On the router: `cat /sys/module/econet_eth/parameters/en75_ppe` (EN7528) or
   `/sys/module/airoha_eth/parameters/ppe` is on. Note `uptime`.
2. On A start a long download over IPv4, one over IPv6, a video call or
   `iperf3 -u`, and a copy from the router or from a device in another network.
   On B start a download.
3. `grep HW_OFFLOAD /proc/net/nf_conntrack | grep <address of A>` shows lines.
4. Objects: an object with A, "No Internet", Always, Apply Changes. Within about
   five seconds all Internet traffic of A has to stand still, IPv4 and IPv6. The
   copy at home and the download of B go on without a break.
5. `grep <address of A> /proc/net/nf_conntrack` shows none to the Internet.
   `logread | grep cortex-block` says how many ended.
6. "Allowed" again: A is online at once.
7. The same with a schedule that begins in three minutes; the page closed.
   At its time the download ends. At the end of the schedule A is online.
8. The object with B only; then add A to it while A downloads: A ends.
9. Clients > Block on a WiFi device with a running video: it ends. Unblock.
10. The router: no `econet_eth`, `airoha` or `ppe` message in `dmesg`, the same
    `uptime`, the fibre and the phone as before. `ps | grep cortex-block`: one
    shell while a schedule waits, none without one.
