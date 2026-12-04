"""Read-only Chromium walks for the deployed LuCI and self-hosted setup wizards."""
import re


def reference_setup(page, shot):
    name = page.locator('input[type=text]:visible').first
    name.wait_for()
    name.focus()
    shot('input-focus')
    original = name.input_value()
    name.fill('')
    name.press('Tab')
    shot('name-empty')
    name.fill(original or 'Test Server')
    next_button = page.get_by_role('button', name='Next', exact=True)
    terms = page.locator('input[type=checkbox]')
    terms.focus()
    terms.press('Space')
    assert terms.is_checked()
    next_button.hover()
    shot('next-hover')
    next_button.click()
    advanced = page.get_by_role('button', name='Advanced Setup')
    advanced.wait_for()
    shot('password')
    email = page.locator('input[type=text]:visible').first
    email.focus()
    email.press('Tab')
    page.get_by_text(re.compile('email cannot be empty', re.I)).wait_for()
    shot('validation-error')
    advanced.press('Enter')
    skip = page.get_by_role('button', name='Skip', exact=True)
    skip.wait_for()
    shot('account-prompt')
    skip.press('Enter')
    page.wait_for_url('**/advanced-access')
    page.locator('input[type=password]:visible').first.wait_for()
    shot('advanced-access')


def cortex_setup(page, export):
    """Explore draft controls and discard each step with Keep. Never submit credentials."""
    def shot(state):
        # The computed fill and the screenshot must describe the same settled control.
        page.wait_for_timeout(250)
        export(state)

    current = page.locator('.u-wiz-steps [aria-current=step]')
    current.wait_for(state='attached')
    steps = page.locator('.u-wiz-steps li > button')
    labels = [s.strip().split('\n')[0].lower() for s in steps.all_text_contents()]
    main = page.locator('.u-wiz-main')
    switches = main.locator('input[role=switch]')
    keep = main.get_by_role('button', name=re.compile('^Keep (the default|as it is)$'))

    def switch(label, state, checked=None):
        row = main.locator('.u-frow').filter(has=page.locator('.u-flabel', has_text=re.compile('^'+re.escape(label)+'$')))
        control = row.locator('input[role=switch]')
        if control.count() and control.is_visible():
            original = control.is_checked()
            control.set_checked(not original if checked is None else checked)
            shot(state)
            return control
        return None

    def card(value):
        radio = main.locator(f'.u-card input[value="{value}"]')
        if radio.count() and radio.locator('..').is_visible():
            radio.locator('..').scroll_into_view_if_needed()
            if radio.is_enabled():
                radio.locator('..').click()
                assert radio.is_checked()
            shot('card-'+value)

    for i, label in enumerate(labels):
        if not steps.nth(i).get_attribute('aria-current'):
            raise LookupError('Wizard did not reach '+label)
        state = label.replace(' ', '-')
        if i:
            shot(state)
        if state == 'review':
            if i and steps.first.is_visible():
                steps.first.hover()
                shot('rail-hover')
                steps.first.focus()
                shot('rail-focus')
                steps.first.click()
                steps.nth(i).click()
                assert steps.nth(i).get_attribute('aria-current') == 'step'
                shot('rail-return')
            return
        if state == 'welcome':
            first = main.locator('select:visible,input[type=text]:visible').first
            first.focus()
            shot('input-focus')
            main.get_by_role('button', name='Continue').hover()
            shot('next-hover')
        if state == 'name':
            name = main.locator('input[type=text]')
            name.fill('')
            main.get_by_role('button', name='Continue').click()
            main.locator('.u-ebar-msg.u-bad').wait_for()
            shot('validation-error')
        if state == 'internet':
            card('port')
            port = main.locator('.u-card:has(input[value="port"])')
            port.hover()
            shot('card-hover')
            port.locator('input').focus()
            shot('card-focus')
            for value in ('dhcp','pppoe','static'):
                card(value)
            switch('VLAN','switch-vlan')
            card('gw')
            switch('Addresses','switch-addresses')
            card('fibre')
            card('none')
        if state == 'wifi':
            on = switch('WiFi','switch-wifi-on',True)
            if on:
                on.hover()
                shot('switch-hover')
                on.focus()
                shot('switch-focus')
            for value in ('one','split'):
                card(value)
            switch('Channel AI','switch-channel-ai')
            if on:
                on.uncheck()
                shot('switch-wifi-off')
        if state == 'security':
            card('on')
            card('off')
        if state in ('local-network','performance','phone','updates','security'):
            # Iterate in DOM order, including children exposed by their parent.
            restore = []
            for control in switches.all():
                if control.is_visible() and control.is_enabled():
                    row = control.locator('xpath=ancestor::*[contains(concat(" ",@class," "), " u-frow ")][1]')
                    title = row.locator('.u-flabel').inner_text()
                    checked = control.is_checked()
                    control.set_checked(not checked)
                    shot('switch-'+re.sub('[^a-z0-9]+','-',title.lower()).strip('-'))
                    if title in ('Flow offloading', 'Check for updates'):
                        control.check()
                    restore.append((control,checked))
            for control, checked in reversed(restore):
                if control.is_visible():
                    control.set_checked(checked)
        if not keep.is_visible():
            raise LookupError('Step requires credentials and cannot be advanced read-only')
        keep.click()
