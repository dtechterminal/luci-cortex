# Router test: the histories of 24 hours, and mDNS between networks

About 30 minutes on one router (first the H660GM-A), with an image that has
both. Steps 1 to 5 only read. Step 6 changes one setting and takes it back.
What a PC can not prove: what the WiFi and switch drivers count, what the work
once a minute costs, and mDNS through a real bridge and hardware NAT.

Needed: a phone on 5 GHz and one on 2.4 GHz, a computer on a cable, and for
step 6 a second network (guest WiFi) and something that announces itself (a
Chromecast, an AirPrint printer, a Mac). `R=root@<router>`.

Read what follows at the start, and again at the end: it must not get worse.

```sh
ssh $R 'uptime; free; dmesg | tail -3'
```

## 1. Nothing is broken (3 min, the router up for 5 minutes at least)

```sh
ssh $R 'logread | grep -iE "ucode|cortex-(clientid|chanai|flowd)" | grep -iE "error|exception|fail"
ubus call cortex-clientid status; ubus call cortex.chanai status | head -40'
```

No errors. `air.clients` is the number of WiFi devices, and not 0. Write
`cpu_ms` and `rss_kb` down for step 2.

## 2. What the work costs (10 min, run steps 3 to 5 meanwhile)

```sh
ssh $R 'for i in 1 2; do date; for p in [c]ortex-clientid [c]ortex-chanai; do
	for n in $(pgrep -f "$p"); do echo $p $n $(cut -d" " -f14,15 /proc/$n/stat) $(grep VmRSS /proc/$n/status); done; done
	ubus call cortex-clientid status | grep -A12 cpu_ms; [ $i = 2 ] || sleep 600; done'
```

- `cpu_ms`: `air` and `links`, second less first, divided by 10, is what one
  minute takes. Up to 50 ms for both together is good; above 200 ms, tell.
- The two numbers of `/proc/<pid>/stat` are hundredths of a second. Both
  programs together: less than 1 % of the 600 s, so less than 600.
- `VmRSS` of cortex-clientid: less than 1 MB more than with the image before.

## 3. What the WiFi drivers say (5 min, on each WiFi driver)

```sh
ssh $R 'for d in $(ls /sys/class/net | grep -- -ap); do echo "== $d"
	ubus call iwinfo assoclist "{\"device\":\"$d\"}" | grep -E "packets|retries|\"signal\""
	ubus call iwinfo survey "{\"device\":\"$d\"}" | grep -E "mhz|_time"; done'
```

- Run a speed test on the phone, then again: `packets` and `retries` (of `tx`)
  both went up. Retries that stay at 0 in a full run: the driver does not count them.
- `active_time` and `busy_time` of the channel in use: both are there and go on.
  Without busy time there is no airtime.

Then what we made of it:

```sh
ssh $R 'for d in $(ls /sys/class/net | grep -- -ap0); do ubus call cortex-clientid radio "{\"ap\":\"$d\"}" | tr -d "\n\t " | tail -c 300; echo; done
ubus call cortex.chanai day "{\"radio\":\"radio0\"}" | tr -d "\n\t " | tail -c 200'
```

The last numbers are no `null`, except retries without traffic. In the browser:
Radios > a radio: the charts end at now, the airtime goes up with the speed test.

## 4. Damaged packets (4 min)

```sh
ssh $R 'cd /sys/class/net; for d in lan*; do echo $d $(cat $d/statistics/rx_packets $d/statistics/rx_errors $d/statistics/rx_crc_errors $d/carrier_down_count); done
ubus call cortex-clientid links'
```

- `total` of each port is the larger of `rx_errors` and `rx_crc_errors`.
- Pull the cable of the computer and put it back: after a minute `downs` is one
  more, `up` is now, and the panel says "Connected Since".
- Only with a cable known to be bad: `rx_crc_errors` goes up during a copy. With
  good cables it stays as it is, and this point stays open. Do not harm one.

## 5. Applications and policies (3 min)

- Insights > Activity: the running hour of Applications by the Hour is not empty.
- `time ssh $R /usr/libexec/cortex-policyhits | head -c 300`: names with numbers,
  in less than 2 seconds. Policy Table > View Hits shows the same.

## 6. mDNS between two networks (5 min, changes a setting)

1. Phone on the guest WiFi: it does not see the Chromecast or printer at home.
2. Settings > Networks > Gateway mDNS Proxy: Custom, tick LAN and Guest, apply.
   `ssh $R 'pgrep -f [m]dns-repeater; nft list chain inet fw4 input_guest | grep 5353'`
   shows one program and one rule.
3. The phone sees it within a minute. Playing or printing needs a policy from
   Guest to LAN besides: that it does not work yet is right.
4. Off, apply: the program and the rule are gone, and the phone finds nothing
   new.

## Report

The model, the numbers of step 2, for each WiFi driver yes or no to retries and
busy time, and what was left open. No addresses, names or pictures of the home.
