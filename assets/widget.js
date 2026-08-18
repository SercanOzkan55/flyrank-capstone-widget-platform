/*!
 * FlyRank Embeddable Widget Loader
 * Served as a versioned bundle: /widget.v1.js  (immutable, cached for a year)
 * One <script> tag bootstraps: config fetch -> render -> submit.
 */
(function () {
  'use strict';

  var HONEYPOT_FIELD = 'website_url';

  function currentScript() {
    if (document.currentScript) return document.currentScript;
    var all = document.getElementsByTagName('script');
    for (var i = all.length - 1; i >= 0; i--) {
      if (all[i].src && all[i].src.indexOf('widget.v') !== -1) return all[i];
    }
    return null;
  }

  var script = currentScript();
  if (!script) return;

  var src;
  try {
    src = new URL(script.src, window.location.href);
  } catch (err) {
    return;
  }

  var widgetId = src.searchParams.get('id');
  if (!widgetId) {
    console.error('[flyrank-widget] missing ?id= in script src');
    return;
  }

  var apiBase = src.origin;

  function el(tag, props, styles) {
    var node = document.createElement(tag);
    Object.keys(props || {}).forEach(function (key) {
      node[key] = props[key];
    });
    Object.keys(styles || {}).forEach(function (key) {
      node.style[key] = styles[key];
    });
    return node;
  }

  function palette(theme) {
    return theme === 'dark'
      ? { bg: '#16181d', fg: '#f4f5f7', border: '#2c3038', accent: '#6ea8fe', muted: '#9aa1ac' }
      : { bg: '#ffffff', fg: '#16181d', border: '#dfe3e8', accent: '#1a56db', muted: '#6b7280' };
  }

  function mount(config) {
    var colors = palette(config.display.theme);
    var floating = config.display.position !== 'inline';

    var host = el('div', { id: 'flyrank-widget-' + config.id }, {
      boxSizing: 'border-box',
      fontFamily: 'system-ui, -apple-system, Segoe UI, sans-serif',
      background: colors.bg,
      color: colors.fg,
      border: '1px solid ' + colors.border,
      borderRadius: '12px',
      padding: '20px',
      maxWidth: '380px',
      boxShadow: '0 8px 30px rgba(0,0,0,0.10)'
    });

    if (floating) {
      host.style.position = 'fixed';
      host.style.bottom = '24px';
      host.style.zIndex = '2147483000';
      host.style[config.display.position === 'bottom-left' ? 'left' : 'right'] = '24px';
    }

    var title = el('div', { textContent: config.title }, {
      fontSize: '17px',
      fontWeight: '600',
      marginBottom: '6px'
    });
    host.appendChild(title);

    if (config.description) {
      host.appendChild(el('div', { textContent: config.description }, {
        fontSize: '13px',
        color: colors.muted,
        marginBottom: '14px'
      }));
    }

    var form = el('form', {}, {});
    var inputs = {};

    config.fields.forEach(function (field) {
      var label = el('label', { textContent: field.label + (field.required ? ' *' : '') }, {
        display: 'block',
        fontSize: '12px',
        fontWeight: '500',
        color: colors.muted,
        margin: '10px 0 4px'
      });

      var input = el(field.type === 'textarea' ? 'textarea' : 'input', {
        name: field.name,
        maxLength: field.maxLength,
        required: false
      }, {
        width: '100%',
        boxSizing: 'border-box',
        padding: '9px 11px',
        fontSize: '14px',
        color: colors.fg,
        background: 'transparent',
        border: '1px solid ' + colors.border,
        borderRadius: '8px',
        outline: 'none'
      });

      if (field.type !== 'textarea') {
        input.type = field.type === 'email' ? 'email' : field.type === 'tel' ? 'tel' : 'text';
      } else {
        input.rows = 3;
      }

      inputs[field.name] = input;
      form.appendChild(label);
      form.appendChild(input);
    });

    // Honeypot: off-screen, not display:none, never focusable by a human.
    var honeypot = el('input', {
      name: HONEYPOT_FIELD,
      tabIndex: -1,
      autocomplete: 'off',
      type: 'text'
    }, {
      position: 'absolute',
      left: '-9999px',
      opacity: '0',
      height: '0',
      width: '0'
    });
    honeypot.setAttribute('aria-hidden', 'true');
    form.appendChild(honeypot);

    var button = el('button', { type: 'submit', textContent: config.buttonText }, {
      marginTop: '16px',
      width: '100%',
      padding: '10px 14px',
      fontSize: '14px',
      fontWeight: '600',
      color: '#fff',
      background: colors.accent,
      border: 'none',
      borderRadius: '8px',
      cursor: 'pointer'
    });
    form.appendChild(button);

    var status = el('div', {}, {
      marginTop: '12px',
      fontSize: '13px',
      minHeight: '18px'
    });
    form.appendChild(status);

    form.addEventListener('submit', function (event) {
      event.preventDefault();
      button.disabled = true;
      status.style.color = colors.muted;
      status.textContent = 'Sending...';

      var data = {};
      Object.keys(inputs).forEach(function (name) {
        data[name] = inputs[name].value;
      });

      var body = { widgetId: config.id, data: data, render_token: config.renderToken };
      body[HONEYPOT_FIELD] = honeypot.value;

      fetch(apiBase + '/public/submissions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      })
        .then(function (res) {
          return res.json().then(function (payload) {
            return { status: res.status, payload: payload };
          });
        })
        .then(function (result) {
          if (result.status >= 200 && result.status < 300) {
            status.style.color = colors.accent;
            status.textContent = result.payload.message || config.successMessage;
            form.reset();
          } else if (result.status === 429) {
            status.style.color = '#c2410c';
            status.textContent = 'Too many attempts. Please try again shortly.';
          } else {
            status.style.color = '#b91c1c';
            var details = (result.payload.error && result.payload.error.details) || [];
            status.textContent = details.length
              ? details.map(function (d) { return d.field + ': ' + d.message; }).join(', ')
              : (result.payload.error && result.payload.error.message) || 'Submission failed.';
          }
        })
        .catch(function () {
          status.style.color = '#b91c1c';
          status.textContent = 'Network error. Please try again.';
        })
        .then(function () {
          button.disabled = false;
        });
    });

    host.appendChild(form);

    var anchor = document.querySelector('[data-flyrank-widget="' + config.id + '"]');
    if (anchor && !floating) anchor.appendChild(host);
    else if (script.parentNode && !floating) script.parentNode.insertBefore(host, script);
    else document.body.appendChild(host);
  }

  fetch(apiBase + '/public/widgets/' + encodeURIComponent(widgetId) + '/config')
    .then(function (res) {
      if (!res.ok) throw new Error('config request failed with ' + res.status);
      return res.json();
    })
    .then(function (payload) {
      var config = payload.data;
      var delay = (config.display && config.display.delaySeconds) || 0;
      if (delay > 0) setTimeout(function () { mount(config); }, delay * 1000);
      else mount(config);
    })
    .catch(function (err) {
      console.error('[flyrank-widget]', err.message);
    });
})();
