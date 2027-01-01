#!/usr/bin/env python3
"""Convert a DB-IP Lite country CSV to compact binary files for ucode lookup.

Input: dbip-country-lite-YYYY-MM.csv  (CC-BY-4.0, https://db-ip.com/db/lite.php)
       Each line: start_ip,end_ip,country_code

Output: geoip-v4.bin and geoip-v6.bin in the new compact format:

  Header:
    uint32 BE   = number of range entries (N)
    uint8       = number of unique country codes (C)
    C * 2 bytes = sorted country code table (ASCII)

  Starts block (offset 5 + C*2):
    N * addr_size bytes = sorted start addresses (BE)
      v4: addr_size = 4
      v6: addr_size = 4 (first 32 bits only, /32 aggregation)

  Country index block (offset 5 + C*2 + N*addr_size):
    N * 1 byte = index into country table (0-based)

Lookup: binary-search the starts block for the largest start <= query,
read the country index at the same position, map through the table.
IPv6 addresses are looked up by their first 4 bytes only.

IP Geolocation by DB-IP (https://db-ip.com)
Licensed under CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/)

Usage: python3 geoip-convert.py dbip-country-lite-2027-01.csv outdir/
"""
import csv, ipaddress, struct, sys, os


def write_bin(path, entries, addr_size, countries):
    """Write the binary file in the new format.

    entries: list of (start_bytes, country_code) tuples, sorted by start_bytes.
    addr_size: number of bytes per start address (4 for both v4 and v6/32).
    countries: sorted list of unique 2-letter country codes.
    """
    cc_index = {cc: i for i, cc in enumerate(countries)}
    n = len(entries)
    c = len(countries)

    with open(path, 'wb') as f:
        # Header
        f.write(struct.pack('>I', n))
        f.write(struct.pack('B', c))
        for cc in countries:
            f.write(cc.encode('ascii'))

        # Starts block
        for start_bytes, _cc in entries:
            assert len(start_bytes) == addr_size
            f.write(start_bytes)

        # Country index block
        for _start_bytes, cc in entries:
            f.write(struct.pack('B', cc_index[cc]))


def main():
    if len(sys.argv) < 3:
        print(__doc__.strip(), file=sys.stderr)
        sys.exit(1)

    csv_path, out_dir = sys.argv[1], sys.argv[2]
    os.makedirs(out_dir, exist_ok=True)

    v4_raw = []   # (4-byte start, country_code)
    v6_raw = []   # (16-byte start, country_code)
    all_countries = set()

    with open(csv_path, newline='') as f:
        for row in csv.reader(f):
            if len(row) < 3:
                continue
            start_str, _end_str, cc = row[0], row[1], row[2].upper()
            if len(cc) != 2 or not cc.isalpha():
                continue
            try:
                start = ipaddress.ip_address(start_str)
            except ValueError:
                continue

            all_countries.add(cc)
            if isinstance(start, ipaddress.IPv4Address):
                v4_raw.append((start.packed, cc))
            else:
                v6_raw.append((start.packed, cc))

    countries = sorted(all_countries)
    assert len(countries) <= 255, f'Too many country codes: {len(countries)}'

    # --- IPv4: sort by start address, keep as-is ---
    v4_raw.sort(key=lambda e: e[0])
    v4_entries = v4_raw

    # --- IPv6: truncate to /32 (first 4 bytes), one entry per prefix ---
    # When a /32 prefix spans multiple countries, keep the first (lowest
    # start address). The binary search finds the largest start <= query,
    # so the first entry in a /32 block is the right pick for any address
    # in that prefix that falls before the next prefix.
    v6_raw.sort(key=lambda e: e[0])
    v6_entries = []
    seen_prefix = set()
    for start, cc in v6_raw:
        prefix = start[:4]
        if prefix in seen_prefix:
            continue
        seen_prefix.add(prefix)
        v6_entries.append((prefix, cc))

    # --- Write files ---
    v4_path = os.path.join(out_dir, 'geoip-v4.bin')
    v6_path = os.path.join(out_dir, 'geoip-v6.bin')

    write_bin(v4_path, v4_entries, 4, countries)
    write_bin(v6_path, v6_entries, 4, countries)

    v4_size = os.path.getsize(v4_path)
    v6_size = os.path.getsize(v6_path)

    print(f'countries: {len(countries)}')
    print(f'v4: {len(v4_entries)} ranges, {v4_size} bytes ({v4_size/1e6:.2f} MB)')
    print(f'v6: {len(v6_entries)} ranges, {v6_size} bytes ({v6_size/1e3:.1f} KB)')


if __name__ == '__main__':
    main()
