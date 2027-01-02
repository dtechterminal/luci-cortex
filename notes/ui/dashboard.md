# The dashboard next to UniFi Network 11.2

Looked at on 2027-01-02, by eye and by measuring boxes, type and colours. Nothing
of UniFi's code, icons, fonts or pictures is in ours, and nothing of the console
that was looked at. Biggest visible difference first; built in this order.

| # | UniFi | Ours before | Ours now | Why not the same |
|---|---|---|---|---|
| 1 | One plot for everything: traffic on the right axis (Mbps), number of devices as columns of small blocks on the left one, latency and loss as dashed lines. Units stand once, on top of the axis | Traffic with a filled area, latency in a strip of its own, no loss, no devices | The same plot and axes | The columns are WiFi devices: collectd counts those. Nothing counts wired devices over time |
| 2 | Internet / WiFi / Flows | Internet / WiFi | All three. Flows: columns of allowed and blocked connections, with both totals | The recorder keeps what fits in its memory, so a week is rarely full; the chart says since when |
| 3 | Choice of all connections or one | List of all devices of the kernel with a counter | All connections or one; for WiFi all radios or one band | |
| 4 | Menu: both directions, download or upload; check boxes for latency, loss, devices | Menu: average or peak; chips | The same menu and check boxes. The peak is in the hover box | WiFi: no box for repeated frames and no Airtime. The router keeps no history of either |
| 5 | 1h, 1D, 1W, 1M, with "Now" at the end | The same, without "Now" | The same. Where a range begins before the data, the chart says "Data since ..." | Latency of 1W and 1M needs the history on a USB drive |
| 6 | Height of the plot: three tenths of the window | Always 430 px | The same | |
| 7 | One thin bar per connection: green, yellow, red, grey, a box with time and figures on hover, an arrow to the details | One cell per hour with a key below | The same bars without a key. The connection in use has the latency probes' points (1 or 5 minutes), others the hourly check | UniFi probes each connection all the time; we do not add that load |
| 8 | Left column 280 px, gaps of 8 px, 13 px type, rows of 28 px | 300 px, 10 px | The same | |
| 9 | One tab per Internet connection, each with its address, DNS, traffic | Only the one in use | The same. The DNS row is new | Data of the month is counted for all connections together, and says so. Latency to three services: only of the connection in use |
| 10 | The column folds away with a small handle | No | The same; kept in the browser | |
| 11 | Top APs, Clients, Apps: pictures of 40 px, the share as a ring, as many as fit | Six clients, seven apps, every ring full | The same; the ring is the share of all traffic. On a phone the row moves with a finger | One access point only, so its radios stand there. Apps have their own icons (Simple Icons, CC0; some of Bootstrap Icons, MIT), or a tile with the first letter where there is no free one. Their ring is the share of connections, not of data: hardware NAT leaves no bytes per connection |
| 12 | Repeated frames: access points on a scale of six parts | Clients on seven parts | Six parts | Ours counts clients, since each one connected |
| 13 | Association, Authentication, DHCP, DNS | The same four; DNS always empty, association always 100 % | Authentication and DHCP of the devices that are connected now | Failed tries to join, and DNS answers per device, are not counted. Two figures that say nothing are gone |
| 14 | "AP Density": how loud access points hear each other | The same words for the clients' signal | The same ruler, called "WiFi Signal", with the clients on it | Density needs a second access point |
| 15 | Critical Traffic Prioritization: pictures of apps | Kinds of traffic, with a sentence below | Kinds of traffic; the sentence is the hover text | Smart Queues know kinds, not apps |
| 16 | WiFi Doctor | No | A button to Channel AI, where it is installed: our look at the radio | UniFi's tests each client; ours does not |
| 17 | Shown from the start: Top lists, radio overview, density | Also devices, rings, channels | UniFi's, and Phone Calls where there is a phone. The others are in Dashboard Widgets | |
| 18 | Dashboard Widgets: groups with a small drawing | A plain list | Groups with a small drawing | |
| 19 | "Devices: Up to date" | No | No | There are no devices to update |
| 20 | Notice: IPv6 found, "Enable" | No | No | Ours asks for IPv6 by itself |

Widths: from about 1000 px of room for the chart the check boxes have words,
below that only their colours. On a phone the column comes first, then the
chart; the page never moves sideways, only the row of pictures does.

On the phone test a finger was dragged over each part (tests/pages/dash.mjs).

## What it costs a router

Only while the page is open; nothing new runs without it, and nothing is written.

Counted on a made-up home with two Internet connections and three WiFi
networks: the day's chart reads 7 files with rrdtool (before: 2), every two
minutes. That is two for each connection and one for each WiFi network, for the
number of devices. With one connection it is 5. The other questions are as many as
before, and one more for the provider of the second connection.

Flows: two questions to the recorder when the view is opened, every two minutes
after that. It goes through the connections in its memory once, as for the Flows
page, and needs 3.2 KB for the answer's columns while it counts.

Not measured on a router: the seconds of processor time of these reads.

Top Apps: the recorder (cortex-flowd) counts the connections of each application
by the hour, for 24 hours, in its memory: 24 x 142 numbers, 14 KB. No single
connection is kept for it, and it goes on while only blocked connections are
recorded; then the kernel tells it about new connections, and not about their ends.

The charts' data is written to the flash once before a planned restart and once
before an update, 400 KB at most, and never in between.

## The first day, and a router that passes its line on

Made after an owner looked at it on a bridge with the radios off, half an hour
after an update. tests/pages/dash.mjs opens that page ("first half hour").

- A line that is passed on to another router is a connection like the others: a
  tab, a bar, and the traffic of the fibre port, which counts what the hardware
  forwards too. Its provider and latency are not known here, so it is "Fibre".
- With less than a quarter of a day of data the chart starts with 1h.
- What is off or not there takes one line (WiFi), or no room at all (Phone Calls).
- The router behind this one is no client.
