# Prints, as JSON, what tools/asn/gen-asn-names.py short() makes of each
# organisation name below: tests/wan/isp.uc expects the router's fallback
# (cortex.isp short_name()) to give the same.
#   python3 -I isp-names.py path/to/gen-asn-names.py
import importlib.util
import json
import sys

ORGS = [
    'HATHWAY CABLE AND DATACOM LIMITED', 'Reliance Jio Infocomm Limited', 'Bharti Airtel Ltd AS for GPRS Service',
    'Example Broadband Pvt. Ltd.', 'Example (India) Private Limited', 'K Net Services', 'Five Network Solutions',
    'IAXN Telecom Pvt Ltd', 'Musarubra Germany GmbH', 'Example Group AG', 'EXAMPLE NETWORKS INC', 'Example Telecom S.A.',
    'ACT', 'Example-Net Online Services', 'Autonomous System Number', 'Example IP Over Cable Internet', 'Example',
    'Example Fibernet Private Limited', 'EXAMPLE TELEMEDIA SERVICES LTD', 'X Y Z Communications',
]

spec = importlib.util.spec_from_file_location('gen', sys.argv[1])
gen = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gen)
print(json.dumps({o: gen.short(o) for o in ORGS}))
