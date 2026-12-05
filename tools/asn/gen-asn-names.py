#!/usr/bin/env python3
"""Build the ASN -> ISP name table for the Cortex dashboard's ISP row.

Input: the per-country AS list from APNIC Labs' measurement pages, saved as HTML
(https://stats.labs.apnic.net/ipv6/IN). Every AS in it becomes one line
"<asn>\t<name>" of the output, sorted by AS number. The name is the registry
description shortened to the brand ("Hathway IP Over Cable Internet" ->
"Hathway"), or a hand-written name from OVERRIDES where the description does
not say who the ISP is ("National Internet Backbone" is BSNL).

usage: gen-asn-names.py apnic-IN.html > asn-names.tsv
"""
import re
import sys

OVERRIDES = {
    9829: 'BSNL', 45609: 'Airtel', 24560: 'Airtel', 9498: 'Airtel',
    55836: 'Jio', 64049: 'Jio',
    24309: 'ACT Fibernet', 55577: 'ACT Fibernet', 18209: 'ACT Fibernet', 131269: 'ACT Fibernet',
    17488: 'Hathway', 134674: 'Tata Play Fiber', 38266: 'Vi', 45271: 'Vi', 55410: 'Vi',
    17465: 'Asianet', 17665: 'ONEOTT', 23860: 'Alliance Broadband', 24186: 'RailTel',
    17754: 'Excell Media', 17917: 'Connect Broadband', 55352: 'Fivenet', 45916: 'GTPL',
    135872: 'GTPL KCBPL', 138754: 'Kerala Vision', 133661: 'Netplus', 133982: 'Excitel',
    133287: 'AP FiberNet', 141549: 'KFON', 9583: 'Sify', 4755: 'Tata Communications',
    17762: 'Tata Teleservices', 45820: 'Tata Teleservices', 4758: 'NIC', 18101: 'Reliance',
    45117: "Ishan's Network", 55824: 'NKN', 16509: 'Amazon', 45184: 'DEN',
}

# words at the end of a description that say what the business is, not who
TAIL = set('''and & of the for a an as in cable cables datacom data broadband internet infocomm
infocom communication communications telecom telecommunication telecommunications telecoms
network networks net services service solutions solution technologies technology tech systems
system online digital fiber fibre fibernet isp india indian holdings holding group enterprises
enterprise ventures venture infotech infra infrastructure wireless mobile provider providers
ip over gprs telemedia web limited ltd pvt private inc llc corp corporation co company plc pte
pty opc llp autonomous number com'''.split())

def short(desc):
    words = re.sub(r'[.,()]', ' ', desc).split()
    w = list(words)
    while len(w) > 1 and w[-1].lower() in TAIL:
        w.pop()
    # "Bharti Airtel Ltd AS for GPRS Service": cut at the first legal-form word
    for i, x in enumerate(w):
        if i and x.lower() in ('limited', 'ltd', 'pvt', 'private', 'llp', 'opc'):
            w = w[:i]
            break
    while len(w) > 1 and w[-1].lower() in TAIL:
        w.pop()
    # a lone acronym stays as written (IAXN); a lone short word takes the
    # next one back ("K" -> "K Net", "Five" -> "Five Network")
    if len(w) == 1 and not (w[0].isupper() and 2 <= len(w[0]) <= 5) and len(w[0]) <= 4 and len(words) > 1:
        w = words[:2]
    if len(w) == 1 and len(w[0]) <= 5:
        return w[0]
    return ' '.join(x[0] + x[1:].lower() if x.isupper() and len(x) > 2 else x for x in w)

def main(path):
    s = open(path, encoding='utf-8').read()
    rows = re.findall(r'AS(\d+)\?c=[A-Z]{2}[^>]*>AS\d+</a>","((?:[^"\\]|\\.)*)"', s)
    names = {}
    for asn, label in rows:
        asn = int(asn)
        handle, _, desc = label.partition(' - ')
        # "AS Number for Interdomain Routing" says nothing: use the handle
        if not desc or re.match(r'(?i)(as\b|autonomous)', desc):
            desc = re.sub(r'(-AS|-IN|-AP|-NET)+$', '', re.sub(r'^AS-', '', handle)).replace('-', ' ').title()
        name = OVERRIDES.get(asn) or short(desc.strip()) or handle
        name = re.sub(r'\s+', ' ', name).strip()
        if name:  # no name in the registry: the router falls back to Cloudflare's
            names.setdefault(asn, name)
    if len(names) < 100:
        sys.exit(f'only {len(names)} AS rows found; is this the APNIC country page?')
    for asn in sorted(names):
        print(f'{asn}\t{names[asn]}')

if __name__ == '__main__':
    main(sys.argv[1])
