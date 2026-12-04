/* Original measurement code; evaluated inside either app. No application code is copied. */
() => {
  const styleKeys = ['color', 'backgroundColor', 'fontFamily', 'fontSize', 'fontWeight', 'lineHeight',
    'letterSpacing', 'fontVariantNumeric', 'fontFeatureSettings', 'padding', 'margin', 'gap',
    'borderRadius', 'borderTopWidth', 'borderTopColor', 'borderRightWidth', 'borderRightColor',
    'borderBottomWidth', 'borderBottomColor', 'borderLeftWidth', 'borderLeftColor', 'boxShadow',
    'outline', 'outlineOffset', 'transitionProperty', 'transitionDuration', 'transitionTimingFunction',
    'animationName', 'animationDuration', 'zIndex', 'overflowX', 'overflowY', 'stroke', 'strokeWidth',
    'fill', 'opacity', 'cursor', 'display', 'position'];
  const rect = e => {
    const r = e.getBoundingClientRect();
    return Object.fromEntries(['x','y','width','height','top','right','bottom','left'].map(k => [k, +r[k].toFixed(2)]));
  };
  const visible = e => {
    const s = getComputedStyle(e), r = e.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
  };
  const describe = e => {
    if (!e) return null;
    const s = getComputedStyle(e);
    return {tag:e.tagName, cls:typeof e.className === 'string' ? e.className : '',
      role:e.getAttribute('role'), text:(e.innerText || e.textContent || '').trim().slice(0,240),
      label:e.getAttribute('aria-label'), title:e.getAttribute('title'), box:rect(e),
      icon:e.getAttribute('data-icon'),testid:e.getAttribute('data-testid'),
      style:Object.fromEntries(styleKeys.map(k => [k,s[k]])),
      tabIndex:e.tabIndex, ariaExpanded:e.getAttribute('aria-expanded'),
      ariaSelected:e.getAttribute('aria-selected'), ariaSort:e.getAttribute('aria-sort'),
      disabled:!!e.disabled, checked:!!e.checked};
  };
  const query = (s,n=100) => [...document.querySelectorAll(s)].filter(visible).slice(0,n).map(describe);
  const all = [...document.querySelectorAll('body *')].filter(visible);
  const textRoles = new Map();
  for (const e of all) {
    const own = [...e.childNodes].filter(n=>n.nodeType===3).map(n=>n.textContent.trim()).join('');
    if (!own) continue;
    const s = getComputedStyle(e);
    const key = ['fontFamily','fontSize','fontWeight','lineHeight','letterSpacing','color','fontVariantNumeric'].map(k=>s[k]).join('|');
    if (!textRoles.has(key)) textRoles.set(key,{count:0, sample:describe(e)});
    textRoles.get(key).count++;
  }
  const surfaces = new Map();
  for (const e of all) {
    const r=e.getBoundingClientRect(), s=getComputedStyle(e);
    if(r.bottom<0 || r.y>innerHeight || r.right<0 || r.x>innerWidth) continue;
    if (s.backgroundColor !== 'rgba(0, 0, 0, 0)') {
      const key = s.backgroundColor + '|' + s.borderRadius + '|' + s.boxShadow;
      if(!surfaces.has(key)) surfaces.set(key,{count:0,sample:describe(e)});
      surfaces.get(key).count++;
    }
  }
  const at = (x,y,maxW,maxH) => {
    let e=document.elementFromPoint(x,y), best=null;
    while(e && e!==document.body) {
      const r=e.getBoundingClientRect();
      if(r.width>0 && r.height>0 && r.width<=maxW && r.height<=maxH) best=e;
      e=e.parentElement;
    }
    return describe(best);
  };
  const customNames=new Set();
  for(const sheet of document.styleSheets) {
    try {
      const walk = rules => { for(const rule of rules) {
        if(rule.style) for(const name of rule.style) if(name.startsWith('--')) customNames.add(name);
        if(rule.cssRules) walk(rule.cssRules);
      }};
      walk(sheet.cssRules);
    } catch (_) { /* Cross-origin styles remain represented by computed element values. */ }
  }
  const theme=document.querySelector('thead th, main, #maincontent') || document.body;
  const rootStyle=getComputedStyle(document.documentElement), themeStyle=getComputedStyle(theme);
  const tokens={};
  for(const name of customNames) {
    const value=themeStyle.getPropertyValue(name).trim() || rootStyle.getPropertyValue(name).trim();
    if(value && !value.includes('url(') && !value.includes('data:')) tokens[name]=value;
  }
  const tables=[...document.querySelectorAll('table')].filter(visible).map(t=>({
    table:describe(t), headers:[...t.querySelectorAll('thead th')].filter(visible).map(describe),
    rows:[...t.querySelectorAll('tbody tr')].filter(visible).slice(0,3).map(r=>({row:describe(r),cells:[...r.children].filter(visible).map(describe)})),
    rowCount:t.querySelectorAll('tbody tr').length
  }));
  const panels=all.filter(e=>{
    const r=e.getBoundingClientRect(),s=getComputedStyle(e);
    return (r.right>=innerWidth-2 && r.height>innerHeight*.6 && r.width<=650 && r.width>300 &&
      (s.boxShadow!=='none' || e.matches('aside.u-pnl,section[class*=inner__]')) &&
      s.backgroundColor!=='rgba(0, 0, 0, 0)');
  }).map(describe);
  const settings = document.querySelector('body.u-k-set .u-set');
  const select = (s, key) => [...settings.querySelectorAll(s)].filter(visible).map(e => key ? describe(e)[key] : describe(e));
  const sharedSettings = settings ? {
    header: describe(document.getElementById('u-header')),
    rail: describe(document.getElementById('u-rail')),
    sidebar: describe(document.getElementById('u-side')),
    dark: document.documentElement.dataset.darkmode === 'true',
    sections: select('.u-sbox-h'),
    editor: select('.u-editor', 'box'),
    editorActions: select('.u-ebar button', 'box'),
    formLabels: select('.u-flabel').filter(label => label.text),
    formControls: [...settings.querySelectorAll('.u-form .cbi-input-text, .u-form .cbi-input-select')]
      .filter(visible).map(e => ({...describe(e), fieldWidth: rect(e.closest('.u-fctl') || e).width})),
    slot: select('.u-slot .u-sinfo'),
    slotDetails: select('.u-slot .u-kv'),
    slotActions: select('.u-slot .u-sact button', 'box')
  } : null;
  return {
    viewport:{width:innerWidth,height:innerHeight,dpr:devicePixelRatio,touch:navigator.maxTouchPoints},
    url:location.pathname+location.search+location.hash, title:document.title,
    overflow:document.documentElement.scrollWidth-innerWidth,
    body:describe(document.body),
    landmarks:{header:at(Math.min(innerWidth-80,700),25,3000,80),
      rail:innerWidth>600?at(25,450,80,2000):at(25,70,1000,60),
      side:at(150,Math.min(600,innerHeight-20),400,2000),
      content:at(Math.min(innerWidth-20,900),Math.min(600,innerHeight-20),2000,2000)},
    textRoles:[...textRoles.values()],surfaces:[...surfaces.values()],tokens,tables,panels,sharedSettings,
    buttons:query('button,[role=button]',200),inputs:query('input,select,textarea,[role=combobox]',150),
    tabs:query('[role=tab],.u-cap>button,.tabs>li,section[class*=inner__] button[class*=tab__]',60),
    nav:query('nav a,#u-rail a,[class*=mainnav] a',50),
    icons:query('svg',80),
    dialogs:query('[role=dialog],.modal,[class*=tooltip],[role=tooltip],.u-chart-tip,.u-cx-tip',30),
    rows:query('tbody tr',3),cells:query('tbody tr:first-child td',30),
    headings:query('h1,h2,h3,h4,strong',150),
    focus:describe(document.activeElement),
    // Compare corresponding labels even when the apps use different HTML elements.
    inspection: all.filter(e => {
      const own = [...e.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join('').trim();
      return e.matches('.u-wiz-steps,.u-wiz-dot,.u-wiz-bar,.u-wiz-head,.u-card,.u-frow-icon,.u-ferr,.u-ebar-msg,.u-frow,.u-sbox-h,.u-cp-grid,.u-cp-legend,[role=progressbar]') ||
        (/^\/setup\//.test(location.pathname) && own && own.length < 100 && e.matches('span,label,h1,h2,h3')) ||
        /^(Server Name|Country\/Region|Country|Time zone|Channel Plan|Channels|Channel AI|Radio Band|Radios|Default WiFi Speeds|2\.4 GHz|5 GHz|6 GHz|1|20|40|80|160|320|Enabled|Excluded|In Use|Left out|Not available|DFS|20\s*MHz|40\s*MHz|Next|Continue|Back|Advanced Setup|Phone Hardware Status|SIP Accounts|Run setup again|.*cannot be empty\.)$/i.test(own);
    }).map(describe),
    bodyText:document.body.innerText
  };
}
