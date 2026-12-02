import contextlib
import io
import json
from pathlib import Path
import tempfile
import unittest

from verify import CHECKLIST, capture_checks, compare_extension, verify


def sample(height, colour, *, font=13, line=20, weight='400', width=345):
    return {
        'box': {'height': height, 'width': width},
        'style': {'fontFamily': '"Cortex Sans", "Google Sans", sans-serif', 'fontSize': f'{font}px',
                  'lineHeight': f'{line}px', 'fontWeight': weight, 'color': colour},
    }


def measurement(size, mode):
    tokens = CHECKLIST['extensions']['tokens'][mode].copy()
    primary, secondary = tokens['--u-t1'], tokens['--u-t2']
    return {
        'overflow': 0,
        'tokens': tokens,
        'sharedSettings': {
            'header': {'box': {'height': 50}},
            'rail': {'box': {'width': 51, 'height': 45}},
            'sidebar': {'box': {'width': 220}},
            'dark': mode == 'dark',
            'sections': [sample(32, primary)],
            'editor': [{'height': 220}],
            'formLabels': [sample(40, secondary)],
            'formControls': [sample(32, secondary, font=13 if size == 'desktop' else 16, line=18) | {'fieldWidth': 345}],
            'editorActions': [{'height': 32}],
            'slot': [sample(56, primary)],
            'slotDetails': [sample(32, secondary)],
            'slotActions': [{'height': 32}],
        },
        'tables': [{
            'table': {'cls': 'u-stbl'},
            'headers': [sample(32, primary, weight='600')],
            'rows': [{'row': sample(42, secondary), 'cells': [sample(42, secondary)]}],
        }],
    }


def capture(page, state, size, mode, path):
    width, height, dpr, touch = CHECKLIST['viewports'][size]
    full = state.endswith('full')
    return {
        'page': page, 'state': state, 'size': size, 'mode': mode, 'side': 'cortex',
        'status': 'captured', 'engine': 'Chromium', 'measurement': str(path), 'full': full,
        'viewport': {'width': width, 'height': height, 'dpr': dpr, 'touch': touch},
        'pixels': [width * dpr, (height + 40 * full) * dpr],
    }


class ExtensionChecks(unittest.TestCase):
    def test_shared_metrics_regressions_are_detected(self):
        data = measurement('desktop', 'light')
        data['tokens']['--u-page'] = '#f0f0f0'
        data['sharedSettings']['rail']['box']['width'] = 40
        data['sharedSettings']['formControls'][0]['style']['fontFamily'] = 'serif'
        data['sharedSettings']['formControls'][0]['fieldWidth'] = 300
        data['sharedSettings']['editorActions'][0]['height'] = 20
        data['tables'][0]['headers'][0]['box']['height'] = 40
        checks = compare_extension(data, 'desktop', 'light', ['editorActions'])
        self.assertEqual({c['check'] for c in checks if c['status'] == 'FAIL'}, {
            'token.color.--u-page', 'frame.rail.width', 'form.control.0.fontFamily',
            'form.control.0.fieldWidth', 'editorActions.0.height', 'table.0.header.0.height',
        })

    def test_extension_requires_measurement_and_state_components(self):
        [check] = compare_extension({}, 'phone', 'dark', ['editor'])
        self.assertEqual(check['status'], 'MISSING')
        data = measurement('phone', 'dark')
        data['sharedSettings']['editor'] = []
        checks = compare_extension(data, 'phone', 'dark', ['editor'])
        self.assertEqual({c['check'] for c in checks if c['status'] == 'FAIL'}, {'content.editor.present'})

    def test_raster_requires_expected_export_kind(self):
        item = capture('phone', 'base', 'phone', 'dark', Path('measurement.json'))
        item.update(full=True, pixels=[824, 1910])
        checks = capture_checks('cortex', item, 'phone', 'base')
        self.assertEqual({c['check'] for c in checks if c['status'] == 'FAIL'}, {
            'capture.cortex.full-page', 'capture.cortex.raster',
        })
        self.assertTrue(all(c['status'] == 'PASS' for c in capture_checks('cortex', item, 'phone', 'account-full')))

    def test_phone_and_firmware_pass_without_vendor_capture(self):
        with tempfile.TemporaryDirectory() as temp:
            out = Path(temp)
            manifest = {}
            for page, states in CHECKLIST['extensions']['states'].items():
                for state in states:
                    for size in CHECKLIST['viewports']:
                        for mode in CHECKLIST['modes']:
                            key = f'{page}-{state}-{size}-{mode}'
                            path = out / f'{key}.json'
                            path.write_text(json.dumps(measurement(size, mode)))
                            manifest[key] = capture(page, state, size, mode, path)
            manifest['supplement'] = dict(page='phone', state='navigation', size='desktop', mode='light',
                                          side='unifi', status='no-equivalent')
            (out / 'manifest.json').write_text(json.dumps(manifest))
            with contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(verify(out), 1)
            summary = json.loads((out / 'summary.json').read_text())
            self.assertTrue(summary['phone']['pass'])
            self.assertEqual(summary['phone']['states'], {'PASS': 12})
            self.assertEqual(summary['system']['states']['PASS'], 4)
            self.assertFalse(summary['system']['pass'])

            Path(manifest['phone-base-desktop-light']['measurement']).unlink()
            with contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(verify(out), 1)
            summary = json.loads((out / 'summary.json').read_text())
            self.assertFalse(summary['phone']['pass'])
            self.assertEqual(summary['phone']['states'], {'PASS': 11, 'MISSING': 1})


if __name__ == '__main__':
    unittest.main()
